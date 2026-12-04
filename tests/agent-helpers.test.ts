import { describe, expect, it } from 'vitest';
import {
  dedupeTextParts,
  needsApproval,
  riskOf,
  toAssistantMessage,
  toolTitle,
} from '@/server/agent/loop/helpers';
import type { RuntimeTool } from '@/server/agent/tools/types';
import type { MessagePart, ToolPart } from '@/server/db/schema';
import { buildSkillPackageTools, normalizeScriptArgs } from '@/server/agent/tools/skill-package';
import { filterRelevantSkillPackages } from '@/server/agent/tools';
import { parseBingHtmlResults, parseDuckDuckGoResults, takeNewSearchResults } from '@/server/agent/tools/builtin';
import { buildStockArtifact, emptyReplyText } from '@/server/agent/loop/report';
import { applyToolResult } from '@/server/agent/loop/tool-runner';

const tool = (name: string, extra: Partial<RuntimeTool> = {}): RuntimeTool => ({
  name,
  description: '',
  parameters: { type: 'object', properties: {} },
  readonly: true,
  execute: async () => ({ content: '' }),
  ...extra,
});

describe('agent loop helpers', () => {
  it('normalizes tool titles', () => {
    expect(toolTitle('mcp_2_search_issues')).toBe('search issues');
    expect(toolTitle('skill_1_2_lookup')).toBe('lookup');
  });

  it('applies approval policy', () => {
    expect(needsApproval(tool('read'), 'never')).toBe(false);
    expect(needsApproval(tool('read', { dangerous: true }), 'dangerous')).toBe(true);
    expect(needsApproval(tool('read', { dangerous: true }), 'never')).toBe(false);
    expect(needsApproval(tool('read'), 'always')).toBe(false);
    expect(needsApproval(tool('write', { readonly: false }), 'always')).toBe(true);
    expect(needsApproval(tool('write', { alwaysApprove: true }), 'never')).toBe(true);
  });

  it('describes risky tools', () => {
    expect(riskOf(tool('workspace_write'))).toContain('写入工作区');
    expect(riskOf(tool('http_request'))).toContain('HTTP');
    expect(riskOf(tool('run_skill_script'))).toContain('技能脚本');
  });

  it('drops duplicate long paragraphs and duplicate text parts', () => {
    const duplicate =
      '这是第一段足够长的内容，用来测试去重逻辑，不能被误删。'.repeat(3);
    const parts: MessagePart[] = [
      { type: 'text', text: `${duplicate}\n\n${duplicate}` },
      { type: 'text', text: duplicate },
    ];
    dedupeTextParts(parts);
    expect(parts).toHaveLength(1);
    expect(parts[0].type).toBe('text');
    expect(parts[0].type === 'text' ? parts[0].text.split('\n\n') : []).toHaveLength(1);
  });

  it('normalizes bare symbols and drops unsupported market flags', () => {
    expect(normalizeScriptArgs('scripts/daily_trend_scan.py', ['02513.HK'])).toEqual([
      '--symbol',
      '02513.HK',
    ]);
    expect(
      normalizeScriptArgs('scripts/live_market_scan.py', ['--symbol', '02513', '--market', 'hk']),
    ).toEqual(['--symbol', '02513']);
    expect(normalizeScriptArgs('scripts/daily_trend_scan.py', ['--symbol', '02513'])).toEqual([
      '--symbol',
      '02513',
    ]);
  });

  it('auto-resolves a common mistaken skill reference path', async () => {
    const tools = buildSkillPackageTools(
      [
        {
          id: 'sk_daily',
          name: '每日股价趋势分析',
          version: 1,
          body: '',
          references: ['references/intraday-playbook.md'],
          scripts: [],
          assets: [],
          frontmatter: {},
          files: [
            {
              path: 'references/intraday-playbook.md',
              kind: 'reference',
              mime: 'text/markdown',
              size: 2,
              encoding: 'utf8',
              content: '# 日内手册',
            },
          ],
        },
      ],
      { allowScripts: false },
    );
    const read = tools.find((tool) => tool.name === 'skill_read_file');
    const result = await read?.execute(
      { skill: '每日股价趋势分析', path: 'references/volume-price-playbook.md' },
      {} as never,
    );
    expect(result?.isError).not.toBe(true);
    expect(result?.content).toContain('intraday-playbook');
  });

  it('parses DuckDuckGo HTML results and unwraps redirects', () => {
    const html = `
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnews">智谱 &amp; 新闻</a>
      <a class="result__snippet">摘要 &lt;一&gt;</a>
    `;
    const results = parseDuckDuckGoResults(html, 3);
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe('智谱 & 新闻');
    expect(results[0].url).toBe('https://example.com/news');
    expect(results[0].content).toContain('摘要');
  });

  it('parses Bing HTML results', () => {
    const html = `<li class="b_algo"><h2><a href="https://example.com/a">智谱新闻</a></h2><p>公司公告摘要</p></li>`;
    const results = parseBingHtmlResults(html, 3);
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe('智谱新闻');
    expect(results[0].url).toBe('https://example.com/a');
    expect(results[0].content).toContain('公司公告');
  });

  it('does not load equity skills for non-equity research questions', () => {
    const packages = [
      { id: 'stock', name: '股票深度分析与预测' },
      { id: 'meeting', name: '会议纪要与行动项' },
    ] as never;
    expect(filterRelevantSkillPackages(packages, '深入研究 AGI 的发展进程', false)).toEqual([
      packages[1],
    ]);
    expect(filterRelevantSkillPackages(packages, '分析小米集团-W 今天的走势', false)).toHaveLength(2);
    expect(filterRelevantSkillPackages(packages, '深入研究 AGI', true)).toHaveLength(2);
  });

  it('filters duplicate URLs across searches', () => {
    const seen = new Set<string>();
    const first = takeNewSearchResults(
      [
        { title: 'A', url: 'https://example.com/a', content: '' },
        { title: 'B', url: 'https://example.com/b', content: '' },
      ],
      seen,
    );
    const second = takeNewSearchResults(
      [
        { title: 'A2', url: 'https://example.com/a', content: '' },
        { title: 'C', url: 'https://example.com/c', content: '' },
      ],
      seen,
    );
    expect(first).toHaveLength(2);
    expect(second.map((item) => item.title)).toEqual(['C']);
  });

  it('builds an assistant message with tool calls', () => {
    const message = toAssistantMessage([
      { type: 'text', text: '调用工具' },
      {
        type: 'tool',
        id: 'call_1',
        name: 'lookup',
        title: 'lookup',
        status: 'ok',
        args: { q: 'x' },
      },
    ]);
    expect(message?.role).toBe('assistant');
    if (message?.role !== 'assistant') throw new Error('expected assistant message');
    expect(message.content).toBe('调用工具');
    expect(message.toolCalls?.[0]?.name).toBe('lookup');
    expect(toAssistantMessage([])).toBeNull();
  });
});

describe('report helpers', () => {
  it('builds a daily artifact title and content', () => {
    const result = buildStockArtifact('## 1. 数据状态\n\n内容', {
      userRequest: '小米集团-w 今天走势分析与预测',
      daily: true,
      date: new Date('2026-11-27T00:00:00Z'),
    });
    expect(result.heading).toBe('小米集团-w 每日股价趋势');
    expect(result.name).toContain('2026-11-27.md');
    expect(result.content.startsWith('# ')).toBe(true);
  });

  it('extracts the symbol from an opening request instead of using 马上', () => {
    const result = buildStockArtifact('## 1. 数据状态\n\n内容', {
      userRequest: '马上开盘了，你基于最近的行情帮我提前分析一下智谱02513这只港股未来可能的走势。',
      daily: true,
      date: new Date('2026-11-27T00:00:00Z'),
    });
    expect(result.heading).toContain('智谱');
    expect(result.heading).not.toContain('马上');
  });

  it('uses the first heading for a deep report', () => {
    const result = buildStockArtifact('前言\n\n# 深度研究\n\n正文', {
      userRequest: '分析某公司',
      daily: false,
      date: new Date('2026-11-27T00:00:00Z'),
    });
    expect(result.heading).toBe('深度研究');
    expect(result.content.startsWith('前言')).toBe(false);
  });

  it('applies tool results consistently', () => {
    const part = {
      type: 'tool' as const,
      id: 'call',
      name: 'lookup',
      title: 'lookup',
      status: 'running' as const,
    } as ToolPart;
    applyToolResult(part, { content: 'ok', summary: '完成' }, 12);
    expect(part.status).toBe('ok');
    expect(part.output).toBe('ok');
    expect(part.summary).toBe('完成');
    expect(part.durationMs).toBe(12);
  });

  it('builds stable empty-reply diagnostics', () => {
    expect(emptyReplyText({ hasReasoning: true, hasTool: true, lengthLimited: true })).toContain(
      '思考过程',
    );
    expect(emptyReplyText({ hasReasoning: false, hasTool: true, lengthLimited: false })).toContain(
      '工具已执行',
    );
  });
});
