'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, BookOpen, Plug, Sparkles, Wand2 } from 'lucide-react';
import { ExpertAvatar } from '@/components/brand';
import { Badge, Button } from '@/components/ui';
import { cn } from '@/lib/utils';

export type ExpertProfile = {
  id: string;
  name: string;
  description: string;
  icon: string;
  accent: string;
  category: string;
  defaultMode: string;
  version: number;
  usageCount: number;
  source: { platform: string; publishedAt: string } | null;
  isOwner: boolean;
  skills: Array<{ id: string; name: string; icon: string; description: string; version: number }>;
  connectors: Array<{ id: string; name: string; status: string; enabled: boolean; ready: boolean }>;
  knowledgeBaseCount: number;
};

const MODE_LABEL: Record<string, string> = { ask: '问答', plan: '规划', agent: '执行' };

/** 专家档案（用户视角）：是谁、擅长什么、带了哪些能力；核心动作是「召唤」。配置细节由 AI 中台维护。 */
export function ExpertProfileView({ expert }: { expert: ExpertProfile }) {
  const router = useRouter();
  const pendingConnectors = expert.connectors.filter((connector) => !connector.ready);
  const fromPlatform = Boolean(expert.source?.platform);

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto max-w-[880px] px-6 py-8 lg:px-10">
        <Link href="/experts" className="inline-flex items-center gap-1.5 text-[11.5px] text-muted transition hover:text-ink">
          <ArrowLeft size={13} /> 专家
        </Link>

        <div className="mt-5 flex flex-wrap items-center gap-5">
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full opacity-20 blur-3xl" style={{ background: expert.accent }} />
          <ExpertAvatar icon={expert.icon} accent={expert.accent} size={72} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-ink">{expert.name}</h1>
              {fromPlatform ? <Badge variant="outline">来自 {expert.source!.platform}</Badge> : null}
              <Badge variant="outline">{expert.category}</Badge>
            </div>
            <p className="mt-1 text-[11.5px] text-faint">
              默认模式：{MODE_LABEL[expert.defaultMode] || expert.defaultMode} · 已被召唤 {expert.usageCount} 次
              {expert.source?.publishedAt ? ` · ${new Date(expert.source.publishedAt).toLocaleDateString('zh-CN')}发布` : ''}
            </p>
          </div>
          <Button variant="primary" size="sm" className="h-9 px-4" onClick={() => router.push(`/chat?expert=${expert.id}`)}>
            <Sparkles size={14} /> 召唤
          </Button>
        </div>

        <section className="mt-8 rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">这位专家擅长</h2>
          <p className="mt-2 whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink">{expert.description || '暂无介绍。'}</p>
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <h2 className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">
            <Wand2 size={12} /> 技能（{expert.skills.length}）
          </h2>
          <p className="mt-1 text-[11.5px] text-faint">召唤这位专家时，以下技能会自动加载，无需单独安装。</p>
          <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
            {expert.skills.length === 0 ? <p className="text-[12.5px] text-muted">未绑定技能。</p> : null}
            {expert.skills.map((skill) => (
              <Link key={skill.id} href={`/skills/${skill.id}`} className="flex items-start gap-2.5 rounded-xl border border-line bg-surface-2/40 p-3 transition hover:border-line-strong">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent-2">
                  <Wand2 size={13} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px] font-medium text-ink">{skill.name}</span>
                  <span className="block truncate text-[10.5px] text-faint">{skill.description || `v${skill.version}`}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <h2 className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">
            <Plug size={12} /> 连接器（{expert.connectors.length}）
          </h2>
          <div className="mt-3 flex flex-col gap-2">
            {expert.connectors.length === 0 ? <p className="text-[12.5px] text-muted">未绑定连接器。</p> : null}
            {expert.connectors.map((connector) => (
              <div key={connector.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface-2/40 px-3 py-2.5">
                <Plug size={13} className="text-muted" />
                <span className="text-[12.5px] text-ink">{connector.name}</span>
                <span className="ml-auto">
                  {connector.ready ? (
                    <Badge variant="success">已连接</Badge>
                  ) : (
                    <Link href="/connectors" className="text-[11.5px] text-amber-2 underline-offset-2 hover:underline">
                      待连接 →
                    </Link>
                  )}
                </span>
              </div>
            ))}
          </div>
          {pendingConnectors.length > 0 ? (
            <p className="mt-3 text-[11.5px] text-amber-2">有 {pendingConnectors.length} 个连接器还未填写你的凭据，相关能力在连接前不可用。</p>
          ) : null}
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <h2 className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">
            <BookOpen size={12} /> 知识库（{expert.knowledgeBaseCount}）
          </h2>
          <p className="mt-2 text-[12.5px] leading-relaxed text-muted">{expert.knowledgeBaseCount > 0 ? '这位专家可以检索组织知识库回答问题。' : '这位专家不使用知识库。'}</p>
        </section>

        <section className={cn('mt-4 rounded-2xl border border-line bg-surface p-5 text-[12px] leading-relaxed text-muted')}>
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">维护说明</h2>
          {fromPlatform ? (
            <p className="mt-2">这位专家由能力作者在 {expert.source!.platform} 中配置并发布，工作台内不可修改。需要调整请联系统一维护方。</p>
          ) : expert.isOwner ? (
            <p className="mt-2">这是组织内的专家。</p>
          ) : (
            <p className="mt-2">这是组织内的专家，由管理员维护。</p>
          )}
        </section>
      </div>
    </div>
  );
}
