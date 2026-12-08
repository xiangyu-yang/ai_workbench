import { and, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import {
  approvals,
  experts,
  messages,
  threads,
  type Approval,
  type MessagePart,
  type MessageStatus,
  type SkillPart,
  type ReasoningPart,
  type TextPart,
  type ToolPart,
} from '@/server/db/schema';
import { audit } from '@/server/audit';
import { createArtifact } from '@/server/artifacts';
import { costOf, resolveModel, streamChat } from '@/server/llm/gateway';
import { isOllamaProvider, ollamaNumCtx } from '@/server/llm/ollama';
import { buildKnowledgeBlock, searchKnowledge } from '@/server/rag/retrieve';
import { createRun, finishRun, recordUsage } from '@/server/usage';
import type { LlmMessage, LlmToolCall, ResolvedModel } from '@/server/llm/types';
import type { Emit, RuntimeEvent } from './events';
import { buildHistory, lastUserText, textOfParts } from './history';
import { buildSystemPrompt } from './prompt';
import { buildToolset, type AgentMode } from './tools';
import type { RuntimeTool, ToolContext, ToolResult } from './tools/types';
import { validateArgs, truncate } from './validate';
import { dedupeTextParts, needsApproval, riskOf, toAssistantMessage, toolTitle } from './loop/helpers';
import { kbIdsOf, loadExpert } from './loop/experts';
import { applyResultExtras } from './loop/extras';
import { delegateToExpert } from './loop/delegate';
import { buildStockArtifact, emptyReplyText, reportSynthesisPrompt } from './loop/report';
import { createApprovalRequest } from './loop/approval';
import { applyToolResult } from './loop/tool-runner';

export type RunParams = {
  orgId: string;
  userId: string;
  threadId: string;
  messageId: string;
  mode?: AgentMode;
  signal?: AbortSignal;
  emit: Emit;
  resume?: boolean;
  taskId?: string | null;
  depth?: number;
  skillIds?: string[] | null;
  /** 是否输出思考过程（按会话保存的开关） */
  thinking?: boolean;
};

export type RunOutcome = {
  status: MessageStatus;
  content: string;
  inputTokens: number;
  outputTokens: number;
  error?: string;
};

export async function runAgent(params: RunParams): Promise<RunOutcome> {
  const db = await getDb();
  const threadRows = await db
    .select()
    .from(threads)
    .where(and(eq(threads.orgId, params.orgId), eq(threads.id, params.threadId)))
    .limit(1);
  const thread = threadRows[0];
  if (!thread) throw new Error('会话不存在');

  const assistantRows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, params.orgId), eq(messages.id, params.messageId)))
    .limit(1);
  const assistant = assistantRows[0];
  if (!assistant) throw new Error('消息不存在');

  const expert = await loadExpert(params.orgId, thread.expertId);
  const mode: AgentMode = params.mode || (thread.mode as AgentMode) || 'agent';
  const policy = expert?.toolPolicy || (mode === 'task' ? 'never' : 'dangerous');
  const kbIds = await kbIdsOf(params.orgId, expert);

  let resolved: ResolvedModel;
  try {
    resolved = await resolveModel(params.orgId, expert?.providerId, expert?.modelId);
  } catch (err) {
    const message = (err as Error).message;
    await db
      .update(messages)
      .set({ status: 'error', error: message, parts: assistant.parts })
      .where(eq(messages.id, assistant.id));
    await params.emit({ type: 'error', message });
    await params.emit({
      type: 'done',
      messageId: assistant.id,
      status: 'error',
      content: '',
    });
    return { status: 'error', content: '', inputTokens: 0, outputTokens: 0, error: message };
  }

  const runId = await createRun({
    orgId: params.orgId,
    threadId: params.threadId,
    messageId: params.messageId,
    taskId: params.taskId,
    expertId: expert?.id,
    providerId: resolved.provider.id,
    model: resolved.modelId,
  });
  await db.update(messages).set({ runId, status: 'streaming' }).where(eq(messages.id, assistant.id));

  const startedAt = Date.now();
  let parts: MessagePart[] = Array.isArray(assistant.parts) ? [...assistant.parts] : [];
  let baseIn = assistant.inputTokens || 0;
  let baseOut = assistant.outputTokens || 0;
  let runIn = 0;
  let runOut = 0;
  let steps = 0;
  let finished = false;
  const emitQueue: Promise<void>[] = [];

  const send = (event: RuntimeEvent) => {
    const p = Promise.resolve(params.emit(event)).catch((err) => {
      console.error('[cuter] 事件推送失败', err);
    });
    emitQueue.push(p);
  };

  const flush = async () => {
    await Promise.allSettled(emitQueue.splice(0));
  };

  send({
    type: 'meta',
    runId,
    messageId: assistant.id,
    threadId: params.threadId,
    taskId: params.taskId || undefined,
    mode,
    thinking: params.thinking,
  });

  const recentUserRows = await db
    .select({ parts: messages.parts })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, params.orgId),
        eq(messages.threadId, params.threadId),
        eq(messages.role, 'user'),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const skillQuery = recentUserRows[0]
    ? textOfParts(recentUserRows[0].parts || [])
    : thread.title;
  const effectiveSkillIds = params.skillIds !== undefined ? params.skillIds : thread.skillIds;
  const toolset = await buildToolset({
    orgId: params.orgId,
    expert,
    mode,
    kbIds,
    taskId: params.taskId,
    depth: params.depth || 0,
    query: skillQuery,
    skillIds: effectiveSkillIds,
  });
  const existingSkillIds = new Set(
    parts.filter((part): part is SkillPart => part.type === 'skill').map((part) => part.id),
  );
  for (const skill of toolset.skills.filter((item) => item.full || item.selection === 'manual')) {
    if (existingSkillIds.has(skill.id)) continue;
    const part: SkillPart = {
      type: 'skill',
      id: skill.id,
      name: skill.name,
      version: skill.version,
      selection: skill.selection,
      fileCount: skill.fileCount,
      referenceCount: skill.referenceCount,
      scriptCount: skill.scriptCount,
      description: skill.description,
    };
    parts.push(part);
    send({ type: 'skill', part });
  }
  const toolMap = new Map(toolset.tools.map((t) => [t.name, t]));
  // 兼容模型常见的工具名颠倒写法，避免一次无效重试被展示成执行失败。
  const readSkillFile = toolMap.get('skill_read_file');
  if (readSkillFile && !toolMap.has('read_skill_file')) {
    toolMap.set('read_skill_file', readSkillFile);
  }
  const toolCallCounts = new Map<string, number>();
  let loopGuard = false;
  const stockResearch = toolset.skills.some((skill) => skill.name.includes('股票深度分析'));
  const blockedStockTools = new Set(['fetch_url', 'http_request']);
  const allowedSearchUrls = new Set<string>();
  const normalizeUrl = (value: string) => {
    try {
      const url = new URL(value.trim().replace(/[),.;，。；]+$/, ''));
      return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}${url.search}`.toLowerCase();
    } catch {
      return value.trim().toLowerCase();
    }
  };

  let llmMessages: LlmMessage[] = [];
  let systemPrompt = '';

  // 自动召回（仅首轮，减少后续延迟）
  const localHistoryChars = isOllamaProvider(resolved.provider)
    ? Math.max(4_000, Math.floor(ollamaNumCtx() * 0.55))
    : undefined;
  const preHistory = await buildHistory({
    orgId: params.orgId,
    threadId: params.threadId,
    excludeMessageId: params.messageId,
    maxChars: localHistoryChars,
  });
  const userTurns = preHistory.filter((m) => m.role === 'user').length;
  const autoQuery = lastUserText(preHistory);
  let knowledgeBlock = '';
  if (kbIds.length && userTurns <= 1 && autoQuery.trim().length > 4) {
    try {
      const retrieved = await searchKnowledge({
        orgId: params.orgId,
        kbIds,
        query: autoQuery,
        topK: 5,
      });
      if (retrieved.length) {
        knowledgeBlock = buildKnowledgeBlock(retrieved);
        const existingCitations = parts.filter((p) => p.type === 'citation').length;
        if (!existingCitations) {
          for (const [index, item] of retrieved.entries()) {
            const citation = {
              type: 'citation' as const,
              index: index + 1,
              title: item.title,
              source: `片段 ${item.ordinal + 1}`,
              snippet: item.snippet.slice(0, 240),
              score: Math.round(item.score * 100),
            };
            parts.push(citation);
            send({ type: 'citation', citation });
          }
        }
      }
    } catch (err) {
      console.warn('[cuter] 自动召回失败', err);
    }
  }

  const orgNameRows = await db.execute(
    sql`select name from orgs where id = ${params.orgId} limit 1`,
  );
  const orgName =
    (orgNameRows as unknown as { rows?: Array<{ name?: string }> }).rows?.[0]?.name || '组织';

  systemPrompt = buildSystemPrompt({
    orgName,
    expert,
    mode,
    skillInstructions: toolset.instructions,
    knowledge: knowledgeBlock,
    task: params.taskId ? { title: thread.title, goal: thread.title } : null,
    depth: params.depth || 0,
    model: resolved.modelId,
  });

  const toolCtx: ToolContext = {
    orgId: params.orgId,
    userId: params.userId,
    expertId: expert?.id,
    threadId: params.threadId,
    taskId: params.taskId,
    messageId: params.messageId,
    runId,
    scopeId: params.threadId,
    parts,
    mode,
    signal: params.signal,
    emit: (event) => send(event),
    kbIds,
    delegate: async (expertId, goal) => delegateToExpert(params, expertId, goal),
  };

  let lastPersist = 0;
  let saving: Promise<void> = Promise.resolve();

  const persist = async (status?: MessageStatus) => {
    const content = textOfParts(parts);
    await db
      .update(messages)
      .set({
        parts,
        content,
        status: status || 'streaming',
        model: resolved.modelId,
        providerId: resolved.provider.id,
        inputTokens: baseIn + runIn,
        outputTokens: baseOut + runOut,
        error: '',
      })
      .where(eq(messages.id, assistant.id));
  };

  const schedulePersist = (force = false) => {
    const now = Date.now();
    if (!force && now - lastPersist < 1200) return;
    lastPersist = now;
    const snapshot = parts.map((p) => ({ ...p }));
    const content = textOfParts(snapshot);
    saving = saving.then(async () => {
      await db
        .update(messages)
        .set({
          parts: snapshot,
          content,
          inputTokens: baseIn + runIn,
          outputTokens: baseOut + runOut,
          model: resolved.modelId,
          providerId: resolved.provider.id,
        })
        .where(eq(messages.id, assistant.id))
        .catch((err) => console.error('[cuter] 消息持久化失败', err));
    });
  };

  const executeTool = async (call: LlmToolCall, tool: RuntimeTool | undefined): Promise<ToolResult> => {
    if (!tool) {
      if (call.name === 'web_search') {
        return {
          content:
            '当前部署未启用联网搜索。可配置 SEARXNG_URL、TAVILY_API_KEY，或开启 WEB_SEARCH_FALLBACK；不要继续调用 web_search，请基于已有数据和证据完成回答，并标注新闻/催化剂未获取。',
          summary: '联网搜索未配置',
        };
      }
      return { content: `未知工具：${call.name}`, isError: true };
    }
    if (stockResearch && blockedStockTools.has(call.name)) {
      return {
        content:
          '股票研究禁止调用外部 HTTP 接口。请使用 live_market_scan / fetch_fundamentals 的结构化结果；数据缺失时直接说明缺口。',
        summary: '已按股票研究策略阻断外部抓取',
      };
    }
    if (
      stockResearch &&
      call.name === 'read_url' &&
      !allowedSearchUrls.has(normalizeUrl(String((call.args as Record<string, unknown> | undefined)?.url || '')))
    ) {
      return {
        content:
          '股票研究中只能打开 web_search 本轮返回过的新闻/公告 URL；不要猜链接或抓财经页面补财务数字。',
        summary: '只允许读取本轮搜索结果 URL',
      };
    }
    if (call.parseError) return { content: `工具参数解析失败：${call.parseError}`, isError: true };
    const validated = validateArgs(tool.parameters, call.args);
    if (!validated.ok) {
      return { content: `工具参数校验失败：${validated.errors.join('；')}`, isError: true };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    const onAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await tool.execute(validated.value, { ...toolCtx, signal: controller.signal });
      const cap =
        call.name === 'run_skill_script' ? 12_000 : call.name === 'skill_read_file' ? 8_000 : call.name === 'web_search' ? 4_000 : 6_000;
      // 以前这里写死 100k：每个工具调用的完整输出都会写进 messages.parts（单条消息可达数 MB）。
      // 按工具类型收紧；完整结果仍在工具卡片与交付物里可查
      return { ...result, content: truncate(result.content, cap) };
    } catch (err) {
      return {
        content: `工具执行失败：${(err as Error).message || '未知错误'}`,
        isError: true,
        summary: '执行失败',
      };
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
    }
  };

  const finalize = async (
    status: MessageStatus,
    error = '',
  ): Promise<RunOutcome> => {
    finished = true;
    const content = textOfParts(parts);
    await saving.catch(() => undefined);
    await db
      .update(messages)
      .set({
        parts,
        content,
        status,
        model: resolved.modelId,
        providerId: resolved.provider.id,
        inputTokens: baseIn + runIn,
        outputTokens: baseOut + runOut,
        runId,
        error,
      })
      .where(eq(messages.id, assistant.id));
    await db
      .update(threads)
      .set({ lastMessageAt: new Date(), updatedAt: new Date() })
      .where(eq(threads.id, params.threadId));
    if (expert) {
      await db
        .update(experts)
        .set({ usageCount: sql`${experts.usageCount} + 1` })
        .where(eq(experts.id, expert.id))
        .catch(() => undefined);
    }

    const cost = costOf(resolved.model, runIn, runOut);
    send({ type: 'usage', inputTokens: runIn, outputTokens: runOut, costUsd: cost });
    send({ type: 'parts', parts });
    send({ type: 'status', status });
    send({ type: 'done', messageId: assistant.id, status, content });
    await flush();

    await finishRun({
      runId,
      status:
        status === 'completed'
          ? 'ok'
          : status === 'awaiting_approval'
            ? 'awaiting_approval'
            : status === 'cancelled'
              ? 'cancelled'
              : 'error',
      inputTokens: runIn,
      outputTokens: runOut,
      costUsd: cost,
      latencyMs: Date.now() - startedAt,
      steps,
      error,
    });
    if (runIn || runOut) {
      await recordUsage({
        orgId: params.orgId,
        providerId: resolved.provider.id,
        model: resolved.modelId,
        inputTokens: runIn,
        outputTokens: runOut,
        costUsd: cost,
      });
    }
    return {
      status,
      content,
      inputTokens: runIn,
      outputTokens: runOut,
      error: error || undefined,
    };
  };

  // 恢复：先补齐待审批/待执行的工具
  if (params.resume) {
    const pending = parts.filter(
      (p): p is ToolPart => p.type === 'tool' && p.status === 'pending_approval',
    );
    if (pending.length) {
      const dbApprovals = await db
        .select()
        .from(approvals)
        .where(and(eq(approvals.orgId, params.orgId), eq(approvals.messageId, assistant.id)));
      const stillPending = pending.some((p) => {
        if (!p.approvalId) return false;
        const row = dbApprovals.find((a) => a.id === p.approvalId);
        return !row || row.status === 'pending';
      });
      if (stillPending) {
        await finalize('awaiting_approval');
        return {
          status: 'awaiting_approval',
          content: textOfParts(parts),
          inputTokens: runIn,
          outputTokens: runOut,
        };
      }
    }

    llmMessages = preHistory;
    const assistantMsg = toAssistantMessage(parts);
    if (assistantMsg) llmMessages.push(assistantMsg);

    for (const part of parts) {
      if (part.type !== 'tool' || part.status !== 'pending_approval') {
        if (part.type === 'tool' && part.status !== 'pending_approval') {
          llmMessages.push({
            role: 'tool',
            toolCallId: part.id,
            name: part.name,
            content: truncate(part.output || part.summary || '', 8_000),
            isError: part.status === 'error' || part.status === 'denied',
          });
        }
        continue;
      }
      let decision: Approval | undefined;
      if (part.approvalId) {
        decision = (
          await db.select().from(approvals).where(eq(approvals.id, part.approvalId)).limit(1)
        )[0];
      }
      const denied = decision?.status === 'denied' || decision?.status === 'expired';
      if (denied) {
        part.status = 'denied';
        part.output = '用户拒绝执行该操作';
        part.summary = '已拒绝';
        llmMessages.push({
          role: 'tool',
          toolCallId: part.id,
          name: part.name,
          content: '用户拒绝执行该操作，请尊重该决定并总结当前进展。',
          isError: true,
        });
        send({
          type: 'tool_result',
          id: part.id,
          name: part.name,
          status: 'denied',
          summary: '已拒绝',
        });
        continue;
      }
      const tool = toolMap.get(part.name);
      part.status = 'running';
      part.approvalId = undefined;
      send({ type: 'tool_result', id: part.id, name: part.name, status: 'ok', summary: '执行中…' });
      const call: LlmToolCall = {
        id: part.id,
        name: part.name,
        args: (part.args || {}) as Record<string, unknown>,
      };
      const started = Date.now();
      const result = await executeTool(call, tool);
      applyToolResult(part, result, Date.now() - started);
      llmMessages.push({
        role: 'tool',
        toolCallId: part.id,
        name: part.name,
        content: result.content,
        isError: result.isError,
      });
      send({
        type: 'tool_result',
        id: part.id,
        name: part.name,
        status: result.isError ? 'error' : 'ok',
        summary: part.summary,
        output: truncate(result.content, 4000),
        durationMs: part.durationMs,
      });
      if (tool?.dangerous) {
        await audit(
          { orgId: params.orgId, actorId: params.userId },
          'tool.invoke',
          { type: 'tool', id: part.name },
          { threadId: params.threadId, taskId: params.taskId, status: part.status },
        );
      }
      await applyResultExtras(result, parts, send, part.id);
    }
    await persist('streaming');
  } else {
    llmMessages = preHistory;
  }

  llmMessages = [{ role: 'system', content: systemPrompt }, ...llmMessages];
  const originalUserRequest = lastUserText(llmMessages);
  const maxSteps = Math.min(
    Math.max(mode === 'plan' ? 1 : mode === 'ask' ? 8 : expert?.maxSteps || 8, 1),
    24,
  );
  const toolDefs = toolset.tools
    .filter((tool) => !(stockResearch && blockedStockTools.has(tool.name)))
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

  const fitMessages = (messages: LlmMessage[]): LlmMessage[] => {
    // 上下文预算按模型配置的窗口换算（粗略按 1 token ≈ 1 个字符保守估计）：
    // 以前固定 32k 字符——8k 窗口的本地模型必然超限（接口返回 400），128k 的模型又被过度裁剪
    const windowTokens = Number(resolved.model.contextWindow) || 32_768;
    const maxChars = Math.min(Math.max(Math.round(windowTokens), 6_000), 400_000);
    const system = messages[0]?.role === 'system' ? messages[0] : null;
    const rest = system ? messages.slice(1) : messages;
    const lastUserIndex = [...rest].map((message) => message.role).lastIndexOf('user');
    if (lastUserIndex < 0) return messages;
    const sizeOf = (message: LlmMessage) =>
      typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content).length;
    const tail = rest.slice(lastUserIndex).map((message) => {
      if (message.role !== 'tool') return message;
      const cap =
        message.name === 'run_skill_script'
          ? 8_000
          : message.name === 'skill_read_file'
            ? 2_500
            : message.name === 'web_search'
              ? 3_000
              : message.name === 'attachment_read'
                ? 12_000
                : message.name === 'attachment_search'
                  ? 8_000
                  : 2_500;
      return { ...message, content: truncate(message.content, cap) };
    });
    let used = (system ? sizeOf(system) : 0) + tail.reduce((sum, message) => sum + sizeOf(message), 0);
    const head = rest.slice(0, lastUserIndex);
    const keptHead: LlmMessage[] = [];
    for (let i = head.length - 1; i >= 0; i -= 1) {
      const message = head[i];
      const size = sizeOf(message);
      if (used + size > maxChars) break;
      keptHead.unshift(message);
      used += size;
    }
    return [...(system ? [system] : []), ...keptHead, ...tail];
  };
  const callMessages = () => {
    const fitted = fitMessages(llmMessages);
    if (!stockResearch) return fitted;
    return [
      ...fitted,
      {
        role: 'system' as const,
        content:
          '【当前请求锚点】以下是用户最新请求，必须以此为准，不得切换到其他公司或股票；如上下文被压缩，以本条为唯一标的：' +
          originalUserRequest +
          (/港股|美股|HK|US|\.HK|纳斯达克|纽交所/i.test(originalUserRequest)
            ? '\n当前为港股/美股：live_market_scan 不提供结构化财务数据，禁止编造营收、净利、ROE、毛利率、现金流等具体数字，缺失一律写“未获取”。'
            : ''),
      },
    ];
  };

  let cancelled = false;
  let errorMessage = '';
  let lastFinishReason = '';
  let searchBudgetExceeded = false;

  try {
    const stableValue = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map((item) => stableValue(item)).join(',')}]`;
      if (value && typeof value === 'object') {
        const object = value as Record<string, unknown>;
        return `{${Object.keys(object).sort().map((key) => `${key}:${stableValue(object[key])}`).join(',')}}`;
      }
      return JSON.stringify(value ?? null);
    };
    const callSignature = (call: LlmToolCall) => `${call.name}:${stableValue(call.args || {})}`;
    let forceBreak = false;
    let consecutiveToolErrors = 0;
    let memoryToolCalls = 0;
    let memoryToolMisses = 0;
    let webSearchCalls = 0;
    let duplicateSearchCalls = 0;
    let emptyStepRetries = 0;
    let repeatedStepText = false;
    let liveScanSucceeded = parts.some(
      (part) =>
        part.type === 'tool' &&
        part.status === 'ok' &&
        part.name === 'run_skill_script' &&
        String((part.args as Record<string, unknown> | undefined)?.script || '') ===
          'scripts/live_market_scan.py',
    );
    let dailyScanSucceeded = parts.some(
      (part) =>
        part.type === 'tool' &&
        part.status === 'ok' &&
        part.name === 'run_skill_script' &&
        String((part.args as Record<string, unknown> | undefined)?.script || '') ===
          'scripts/daily_trend_scan.py',
    );
    const completedAttachments = new Set(
      parts
        .filter(
          (part): part is ToolPart =>
            part.type === 'tool' &&
            part.name === 'attachment_read' &&
            part.status === 'ok' &&
            /已到文件末尾/.test(part.output || '') &&
            Boolean(String((part.args as Record<string, unknown> | undefined)?.attachment_id || '')),
        )
        .map((part) =>
          String((part.args as Record<string, unknown> | undefined)?.attachment_id || ''),
        ),
    );
    const skillReadPaths = new Set(
      parts
        .filter(
          (part): part is ToolPart =>
            part.type === 'tool' &&
            part.status === 'ok' &&
            (part.name === 'skill_read_file' || part.name === 'read_skill_file'),
        )
        .map((part) => String((part.args as Record<string, unknown> | undefined)?.path || '')),
    );
    const seenStepTexts = new Set<string>();
    const lastRequest = originalUserRequest;
    const multiStockRequest = /(推荐|筛选|选股|几只|多只|多支|\d+\s*只|组合|对比|候选)/.test(lastRequest);

    while (steps < maxSteps) {
      if (params.signal?.aborted) {
        cancelled = true;
        break;
      }
      steps += 1;
      let textPart: TextPart | null = null;
      let reasoningPart: ReasoningPart | null = null;
      let stepText = '';

      const result = await streamChat({
        provider: resolved.provider,
        model: resolved.modelId,
        messages: callMessages(),
        tools: mode === 'plan' ? undefined : toolDefs,
        temperature: expert?.temperature ?? 0.4,
        signal: params.signal,
        thinking: params.thinking,
        onEvent: (event) => {
          if (event.type === 'text') {
            stepText += event.delta;
            if (!textPart) {
              textPart = { type: 'text', text: '' };
              parts.push(textPart);
            }
            textPart.text += event.delta;
            send({ type: 'text', delta: event.delta });
            schedulePersist();
          } else if (event.type === 'reasoning') {
            // 开关关闭时不保存思考内容（不显示，也不占存储）；打开时在片段上记下来，刷新后仍默认展开
            if (!params.thinking) return;
            if (!reasoningPart) {
              reasoningPart = { type: 'reasoning', text: '', open: true };
              parts.push(reasoningPart);
            }
            reasoningPart.text += event.delta;
            send({ type: 'reasoning', delta: event.delta });
            schedulePersist();
          } else if (event.type === 'tool_start') {
            if (!parts.some((p) => p.type === 'tool' && p.id === event.id)) {
              const part: ToolPart = {
                type: 'tool',
                id: event.id,
                name: event.name,
                title: toolTitle(event.name),
                status: 'running',
              };
              parts.push(part);
            }
            send({ type: 'tool_start', id: event.id, name: event.name });
          }
        },
      });
      runIn += result.usage.inputTokens;
      runOut += result.usage.outputTokens;
      lastFinishReason = result.finishReason;

      // 本地思考模型（尤其 qwen3）在工具定义较多、上下文较长时偶发只返回
      // thinking 或空 content。不要把空响应当成正常完成；先用一条短纠正重试，
      // 避免界面直接出现“模型未返回内容”。
      if (!result.text.trim() && !result.toolCalls.length) {
        if (emptyStepRetries < 2) {
          emptyStepRetries += 1;
          llmMessages.push({
            role: 'user',
            content:
              '上一轮没有返回可见内容。请直接输出当前请求的中文分析，不要只输出思考过程；如果已有工具结果，请基于工具结果作答。',
          });
          await persist('streaming');
          continue;
        }
      }

      const normalizedStep = result.text.replace(/\s+/g, '').trim();
      if (normalizedStep.length > 60) {
        const repeated = [...seenStepTexts].some(
          (existing) =>
            existing === normalizedStep ||
            (existing.length > 100 && normalizedStep.includes(existing.slice(0, 100))),
        );
        if (repeated && !repeatedStepText) {
          repeatedStepText = true;
          loopGuard = true;
          forceBreak = true;
          llmMessages.push({
            role: 'user',
            content: '你已经重复了相同的说明。停止重复读取或抓取，直接基于已获取的数据完成分析并给出结论。',
          });
        }
        seenStepTexts.add(normalizedStep);
      }

      if (result.toolCalls.length) {
        llmMessages.push({
          role: 'assistant',
          content: result.text,
          toolCalls: result.toolCalls,
        });

        // 对齐参数与标题
        for (const call of result.toolCalls) {
          const tool = toolMap.get(call.name);
          let part = parts.find((p): p is ToolPart => p.type === 'tool' && p.id === call.id);
          if (!part) {
            part = {
              type: 'tool',
              id: call.id,
              name: call.name,
              title: tool?.title || toolTitle(call.name),
              status: 'running',
              args: call.args,
            };
            parts.push(part);
          }
          part.args = call.args;
          part.title = tool?.title || part.title || toolTitle(call.name);
        }

        const signatureOf = (value: unknown) => JSON.stringify(value || {});
        const findCached = (call: LlmToolCall) =>
          parts.find(
            (p): p is ToolPart =>
              p.type === 'tool' &&
              p.status === 'ok' &&
              p.name === call.name &&
              Boolean(p.output) &&
              p.id !== call.id &&
              signatureOf(p.args) === signatureOf(call.args),
          );

        const requiresApproval = result.toolCalls.filter((call) => {
          if (findCached(call)) return false;
          const tool = toolMap.get(call.name);
          return tool && needsApproval(tool, policy);
        });

        if (requiresApproval.length) {
          for (const call of result.toolCalls) {
            const part = parts.find((p): p is ToolPart => p.type === 'tool' && p.id === call.id);
            if (!part) continue;
            const tool = toolMap.get(call.name);
            const shouldAsk = requiresApproval.some((c) => c.id === call.id);
            if (!shouldAsk) {
              part.status = 'pending_approval';
              continue;
            }
            const risk = riskOf(tool || { name: call.name } as RuntimeTool);
            const approval = await createApprovalRequest({
              orgId: params.orgId,
              threadId: params.threadId,
              messageId: assistant.id,
              taskId: params.taskId,
              runId,
              toolCallId: call.id,
              toolName: call.name,
              toolArgs: (call.args || {}) as Record<string, unknown>,
              risk,
            });
            part.status = 'pending_approval';
            part.approvalId = approval.id;
            send({
              type: 'approval',
              approval: {
                id: approval.id,
                toolName: call.name,
                toolArgs: (call.args || {}) as Record<string, unknown>,
                risk: approval.risk,
                messageId: assistant.id,
                taskId: params.taskId || undefined,
              },
            });
            send({
              type: 'tool_result',
              id: call.id,
              name: call.name,
              status: 'pending_approval',
              summary: '等待人工审批',
              approvalId: approval.id,
            });
          }
          await persist('awaiting_approval');
          const outcome = await finalize('awaiting_approval');
          return outcome;
        }

        for (const call of result.toolCalls) {
          const tool = toolMap.get(call.name);
          const part = parts.find(
            (p): p is ToolPart => p.type === 'tool' && p.id === call.id,
          ) || {
            type: 'tool' as const,
            id: call.id,
            name: call.name,
            status: 'running' as const,
            args: call.args,
          };
          if (!parts.includes(part)) parts.push(part);
          part.args = call.args;
          const isLiveScan =
            call.name === 'run_skill_script' &&
            String((call.args as Record<string, unknown> | undefined)?.script || '') ===
              'scripts/live_market_scan.py';
          const isDailyScan =
            call.name === 'run_skill_script' &&
            String((call.args as Record<string, unknown> | undefined)?.script || '') ===
              'scripts/daily_trend_scan.py';
          const isAttachmentRead = call.name === 'attachment_read';
          const attachmentId = String(
            (call.args as Record<string, unknown> | undefined)?.attachment_id || '',
          );
          if (isAttachmentRead && attachmentId && completedAttachments.has(attachmentId)) {
            part.status = 'ok';
            part.summary = '附件已读完，跳过重复读取';
            part.output = '该附件全文已经读取完毕，请不要再从头读取；立即基于已读内容生成结果。';
            loopGuard = true;
            send({
              type: 'tool_result',
              id: call.id,
              name: call.name,
              status: 'ok',
              summary: '附件已读完，跳过重复读取',
            });
            llmMessages.push({
              role: 'user',
              content: '该附件已读到文件末尾。不要重复读取，请立即基于已读全文生成会议纪要或结论。',
            });
            continue;
          }
          if (call.name === 'web_search') {
            webSearchCalls += 1;
            if (webSearchCalls > 3) {
              part.status = 'ok';
              part.summary = '搜索预算已用完';
              part.output =
                '本轮联网搜索已达到 3 次上限。停止继续搜索，基于已返回的结果直接给出最终回答；如果证据不足，明确说明缺口。';
              loopGuard = true;
              searchBudgetExceeded = true;
              forceBreak = true;
              send({
                type: 'tool_result',
                id: call.id,
                name: call.name,
                status: 'ok',
                summary: '搜索预算已用完',
              });
              llmMessages.push({
                role: 'user',
                content:
                  '停止搜索。你已经获得足够的结果，请立即综合已返回的搜索结果给出最终回答，不要继续调用 web_search。',
              });
              break;
            }
          }
          const isSkillRead = call.name === 'skill_read_file' || call.name === 'read_skill_file';
          const isMemoryCall = ['evidence_search', 'evidence_read', 'history_search'].includes(call.name);
          if (isMemoryCall) {
            memoryToolCalls += 1;
            if (memoryToolCalls > 3) {
              part.status = 'ok';
              part.summary = '检索次数已达上限';
              part.output = '本轮检索次数已达上限，请直接基于已获取的数据完成回答。';
              loopGuard = true;
              forceBreak = true;
              continue;
            }
          }
          const reportAlreadyWritten =
            parts.some((item) => item.type === 'artifact') ||
            parts.some((item) => item.type === 'tool' && item.name === 'workspace_write' && item.status === 'ok');
          if (stockResearch && reportAlreadyWritten && (isSkillRead || isLiveScan)) {
            part.status = 'ok';
            part.summary = '报告已写入交付物，跳过重复取数';
            part.output = '完整报告已写入交付物，不再重复扫描或读取资料。';
            loopGuard = true;
            forceBreak = true;
            continue;
          }
          const skillReadPath = isSkillRead
            ? String((call.args as Record<string, unknown> | undefined)?.path || '')
            : '';
          if (
            stockResearch &&
            isSkillRead &&
            (skillReadPaths.has(skillReadPath) || skillReadPaths.size >= 4)
          ) {
            part.status = 'ok';
            part.summary = '已读取必要参考资料，跳过重复读取';
            part.output = '本轮已读取过该资料；请直接基于已有框架完成报告。';
            loopGuard = true;
            forceBreak = true;
            continue;
          }
          if (stockResearch && !multiStockRequest && liveScanSucceeded && isLiveScan) {
            part.status = 'ok';
            part.summary = '已获取该标的行情，跳过重复扫描';
            part.output = '单标的研究只需要扫描一次行情；请直接基于已有数据完成报告。';
            loopGuard = true;
            forceBreak = true;
            llmMessages.push({
              role: 'user',
              content: '当前是单标的研究，请不要重复调用 live_market_scan，直接完成报告。',
            });
            continue;
          }
          if (stockResearch && !multiStockRequest && dailyScanSucceeded && isDailyScan) {
            part.status = 'ok';
            part.summary = '已获取当日趋势数据，跳过重复扫描';
            part.output = '当日趋势只需扫描一次；请直接基于已有数据完成盘前/盘中简报。';
            loopGuard = true;
            forceBreak = true;
            llmMessages.push({
              role: 'user',
              content: '当前是单只股票的当日趋势分析，请不要重复调用 daily_trend_scan，直接完成简报。',
            });
            continue;
          }
          const signature = callSignature(call);
          const repeatCount = (toolCallCounts.get(signature) || 0) + 1;
          toolCallCounts.set(signature, repeatCount);
          if (repeatCount >= 2) {
            loopGuard = true;
            llmMessages.push({
              role: 'user',
              content: '该工具和相同参数刚刚已经执行过，结果已在上文。禁止重复读取或重复执行，直接基于已有结果继续完成任务。',
            });
          }
          if (repeatCount >= 3) {
            part.status = 'ok';
            part.summary = '重复调用已跳过';
            part.output = '相同工具与参数已执行过，系统已阻止重复调用。';
            forceBreak = true;
            break;
          }
          const cached = findCached(call);
          if (cached) {
            part.status = 'ok';
            part.output = cached.output;
            part.summary = cached.summary || '复用本轮已执行结果';
            part.durationMs = 0;
            llmMessages.push({
              role: 'tool',
              toolCallId: call.id,
              name: call.name,
              content: truncate(cached.output || '', 8_000),
              isError: false,
            });
            send({
              type: 'tool_result',
              id: call.id,
              name: call.name,
              status: 'ok',
              summary: part.summary,
              output: truncate(cached.output || '', 4000),
              durationMs: 0,
            });
            continue;
          }
          part.status = 'running';
          const started = Date.now();
          send({ type: 'tool_result', id: call.id, name: call.name, status: 'ok', summary: '执行中…' });
          const toolResult = await executeTool(call, tool);
          if (
            !toolResult.isError &&
            isAttachmentRead &&
            attachmentId &&
            /已到文件末尾/.test(toolResult.content)
          ) {
            completedAttachments.add(attachmentId);
          }
          if (!toolResult.isError && call.name === 'web_search') {
            for (const match of toolResult.content.matchAll(/URL:\s*(https?:\/\/[^\s\n]+)/gi)) {
              allowedSearchUrls.add(normalizeUrl(match[1]));
            }
          }
          if (
            call.name === 'web_search' &&
            /无新增结果|重复查询/.test(toolResult.summary || '')
          ) {
            // 重复查询不应消耗 3 次有效搜索预算；连续两次没有新结果时直接收口。
            webSearchCalls = Math.max(0, webSearchCalls - 1);
            duplicateSearchCalls += 1;
            if (duplicateSearchCalls >= 2) {
              searchBudgetExceeded = true;
              forceBreak = true;
              llmMessages.push({
                role: 'user',
                content:
                  '连续两次搜索都没有新增 URL。停止搜索，直接基于已有结果生成最终回答，并明确说明搜索结果有限。',
              });
            }
          }
          if (!toolResult.isError && isLiveScan) liveScanSucceeded = true;
          if (!toolResult.isError && isDailyScan) dailyScanSucceeded = true;
          if (!toolResult.isError && isSkillRead) skillReadPaths.add(skillReadPath);
          if (!toolResult.isError && call.name === 'workspace_write') forceBreak = true;
          if (isMemoryCall) {
            const noResult =
              toolResult.isError ||
              /0 条|没有找到|未找到|证据不存在|空结果/.test(toolResult.content);
            if (noResult) {
              memoryToolMisses += 1;
              loopGuard = true;
              llmMessages.push({
                role: 'user',
                content:
                  '本轮记忆检索没有返回可用结果。不要再猜测 evidenceId 或反复检索；如果当前上下文已有行情/财务数据，直接基于已有数据完成报告。',
              });
              if (memoryToolMisses >= 2) forceBreak = true;
            }
          }
          if (toolResult.isError) {
            consecutiveToolErrors += 1;
            if (consecutiveToolErrors >= 2) {
              loopGuard = true;
              llmMessages.push({
                role: 'user',
                content:
                  '连续工具调用失败。停止继续抓取或更换数据源；请基于已经成功获取的数据完成分析，并明确标注缺失的数据和假设。',
              });
            }
            if (consecutiveToolErrors >= 3) forceBreak = true;
          } else {
            consecutiveToolErrors = 0;
          }
          applyToolResult(part, toolResult, Date.now() - started);
          llmMessages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: truncate(toolResult.content, 8_000),
            isError: toolResult.isError,
          });
          send({
            type: 'tool_result',
            id: call.id,
            name: call.name,
            status: toolResult.isError ? 'error' : 'ok',
            summary: part.summary,
            output: truncate(toolResult.content, 4000),
            durationMs: part.durationMs,
          });
          if (tool?.dangerous) {
            await audit(
              { orgId: params.orgId, actorId: params.userId },
              'tool.invoke',
              { type: 'tool', id: call.name },
              {
                threadId: params.threadId,
                taskId: params.taskId,
                status: part.status,
                args: truncate(JSON.stringify(call.args || {}), 1000),
              },
            );
          }
          await applyResultExtras(toolResult, parts, send, call.id);
          schedulePersist(true);
        }
        if (forceBreak) break;
        continue;
      }

      if (result.text && !stepText) {
        const part: TextPart = { type: 'text', text: result.text };
        parts.push(part);
      }
      break;
    }
  } catch (err) {
    if (params.signal?.aborted) {
      cancelled = true;
    } else {
      errorMessage = (err as Error).message || '执行失败';
      send({ type: 'error', message: errorMessage });
      console.error('[cuter] Agent 运行失败', err);
    }
  }

  for (const part of parts) {
    if (part.type === 'tool' && (part.status === 'running' || part.status === 'pending_approval')) {
      part.status = 'error';
      part.summary = part.summary || '未执行完成';
    }
  }

  // 工具轮次用尽仍未产出正文时，强制一次“无工具收口”，避免只留下工具卡片或空回答。
  const equityRun = toolset.skills.some(
    (skill) => skill.name.includes('股票深度分析') || skill.name.includes('每日股价趋势'),
  );
  const progressOnlyForSearch =
    searchBudgetExceeded && textOfParts(parts).trim().length < 1_200;
  if (
    !cancelled &&
    !errorMessage &&
    !equityRun &&
    (steps >= maxSteps || searchBudgetExceeded) &&
    (!textOfParts(parts).trim() || progressOnlyForSearch) &&
    parts.some((p) => p.type === 'tool')
  ) {
    try {
      let finalPart: TextPart | null = null;
      const synthesis = await streamChat({
        provider: resolved.provider,
        model: resolved.modelId,
        messages: [
          ...llmMessages,
          {
            role: 'user',
            content:
              '请基于以上工具返回结果，直接给出最终回答。不要再调用工具；如果信息不足，请明确说明缺口与下一步。',
          },
        ],
        temperature: expert?.temperature ?? 0.4,
        signal: params.signal,
        onEvent: (event) => {
          if (event.type === 'text') {
            if (!finalPart) {
              finalPart = { type: 'text', text: '' };
              parts.push(finalPart);
            }
            finalPart.text += event.delta;
            send({ type: 'text', delta: event.delta });
            schedulePersist();
          }
        },
      });
      runIn += synthesis.usage.inputTokens;
      runOut += synthesis.usage.outputTokens;
      lastFinishReason = synthesis.finishReason;
      if (synthesis.text && !finalPart) {
        parts.push({ type: 'text', text: synthesis.text });
      }
      await persist('streaming');
    } catch (err) {
      if (params.signal?.aborted) cancelled = true;
      else console.warn('[cuter] 最终收口失败', err);
    }
  }

  // 股票报告常见问题：模型读完资料后只输出“开始撰写”就结束，没有正文或交付物。
  // 这里做一次无工具收口，强制生成可读报告，避免界面看起来卡在过渡语。
  const currentText = textOfParts(parts).trim();
  const loadedStockSkill = toolset.skills.some(
    (skill) => skill.full && skill.name.includes('股票深度分析'),
  );
  const loadedDailySkill = toolset.skills.some(
    (skill) => skill.full && skill.name.includes('每日股价趋势'),
  );
  const dailyRequest = /(开盘|早盘|盘中|尾盘|今日|今天|当天|短线|当日|早市)/.test(originalUserRequest);
  const useDailyFinalizer = loadedDailySkill && (dailyRequest || !loadedStockSkill);
  const loadedEquitySkill = loadedStockSkill || loadedDailySkill;
  const loadedResearchSkill = toolset.skills.some(
    (skill) => skill.full && /(深度调研|调研方法论|研究)/.test(skill.name),
  );
  const hasDeliverableSkill = loadedEquitySkill || loadedResearchSkill;
  const wroteArtifact = parts.some(
    (part) => part.type === 'tool' && part.name === 'workspace_write' && part.status === 'ok',
  );
  const hasToolResult = parts.some((part) => part.type === 'tool' && part.status === 'ok');
  const looksLikeProgressOnly =
    currentText.length < 800 ||
    /(开始撰写|现在撰写|正在撰写|接下来|然后生成完整研究报告)[。.!！]?$/.test(currentText);
  if (
    !cancelled &&
    !errorMessage &&
    loadedEquitySkill &&
    hasToolResult &&
    !wroteArtifact &&
    (looksLikeProgressOnly || (loopGuard && currentText.length < 1_200))
  ) {
    try {
      let reportPart: TextPart | null = null;
      if (textOfParts(parts).trim()) {
        const separator = '\n\n';
        parts.push({ type: 'text', text: separator });
        send({ type: 'text', delta: separator });
      }
      const synthesis = await streamChat({
        provider: resolved.provider,
        model: resolved.modelId,
        messages: [
          ...llmMessages,
          {
            role: 'user',
            content: reportSynthesisPrompt(useDailyFinalizer),
          },
        ],
        temperature: expert?.temperature ?? 0.4,
        maxTokens: useDailyFinalizer ? 6144 : 8192,
        signal: params.signal,
        thinking: false, // 报告合成是强制给出最终答案，不需要思考过程
        onEvent: (event) => {
          if (event.type === 'text') {
            if (!reportPart) {
              reportPart = { type: 'text', text: '' };
              parts.push(reportPart);
            }
            reportPart.text += event.delta;
            send({ type: 'text', delta: event.delta });
            schedulePersist();
          }
        },
      });
      runIn += synthesis.usage.inputTokens;
      runOut += synthesis.usage.outputTokens;
      lastFinishReason = synthesis.finishReason;
      if (synthesis.text && !reportPart) {
        parts.push({ type: 'text', text: synthesis.text });
      }
      await persist('streaming');
    } catch (err) {
      if (params.signal?.aborted) cancelled = true;
      else console.warn('[cuter] 股票报告收口失败', err);
    }
  }

  dedupeTextParts(parts);
  // 股票/每日趋势或深度研究技能已跑完、模型给出了正文但没有写文件时，自动落一个可预览的 Markdown 交付物。
  const finalStockText = textOfParts(parts).trim();
  if (
    !cancelled &&
    !errorMessage &&
    hasDeliverableSkill &&
    !wroteArtifact &&
    !parts.some((part) => part.type === 'artifact') &&
    finalStockText.length > 600
  ) {
    try {
      const generated = buildStockArtifact(finalStockText, {
        userRequest: originalUserRequest.trim(),
        daily: useDailyFinalizer,
      });
      const name = generated.name;
      const artifact = await createArtifact({
        orgId: params.orgId,
        scopeId: params.threadId,
        name,
        relativePath: name,
        content: generated.content,
        mime: 'text/markdown',
        taskId: params.taskId,
        threadId: params.threadId,
        messageId: assistant.id,
      });
      parts.push({
        type: 'artifact',
        artifactId: artifact.id,
        name: artifact.name,
        mime: artifact.mime,
        size: artifact.size,
        kind: artifact.kind as 'document' | 'data' | 'code' | 'image' | 'other',
      });
      send({ type: 'artifact', artifact });
      await persist('streaming');
    } catch (err) {
      console.warn('[cuter] 自动保存股票报告失败', err);
    }
  }

  if (cancelled) return finalize('cancelled');
  if (errorMessage) return finalize('error', errorMessage);
  if (!textOfParts(parts).trim() && !parts.some((p) => p.type === 'artifact')) {
    parts.push({
      type: 'text',
      text: emptyReplyText({
        hasReasoning: parts.some((p) => p.type === 'reasoning' && p.text.trim()),
        hasTool: parts.some((p) => p.type === 'tool'),
        lengthLimited: lastFinishReason === 'length',
      }),
    });
  }
  void finished;
  return finalize('completed');
}
