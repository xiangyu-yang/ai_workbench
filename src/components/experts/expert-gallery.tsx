'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { BookOpen, MessageSquare, Plug, Search, Sparkles, Wand2 } from 'lucide-react';
import { ExpertAvatar } from '@/components/brand';
import { Badge, Button, EmptyState, Input } from '@/components/ui';
import { cn, relativeTime } from '@/lib/utils';

type ExpertCard = {
  id: string;
  name: string;
  description: string;
  icon: string;
  accent: string;
  category: string;
  visibility: string;
  usageCount: number;
  updatedAt: string;
  skillCount: number;
  kbCount: number;
  connectorCount: number;
  source: { platform: string } | null;
};

/**
 * 专家画廊：用户只做一件事 —— 召唤。
 * 专家的人格、模型、技能绑定、工具策略由 AI 中台的能力作者配置并发布，这里不提供编辑。
 */
export function ExpertGallery({ experts }: { experts: ExpertCard[] }) {
  const router = useRouter();
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState('全部');

  const categories = ['全部', ...Array.from(new Set(experts.map((item) => item.category)))];
  const filtered = experts.filter((expert) => {
    const matchCategory = category === '全部' || expert.category === category;
    const matchQuery =
      !query ||
      expert.name.toLowerCase().includes(query.toLowerCase()) ||
      expert.description.toLowerCase().includes(query.toLowerCase());
    return matchCategory && matchQuery;
  });

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto max-w-[1240px] px-6 py-8 lg:px-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-faint">
              <Sparkles size={12} className="text-accent-2" />
              Experts
            </div>
            <h1 className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-ink">专家</h1>
            <p className="mt-1.5 max-w-xl text-[12.5px] leading-relaxed text-muted">
              每位专家都是一位「数字同事」：带着自己的技能、知识和企业连接来帮你完成任务。找到合适的，直接召唤。
            </p>
          </div>
        </div>

        <div className="mt-7 flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-surface-2/50 p-1">
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setCategory(item)}
                className={cn('h-7 rounded-lg px-2.5 text-[11.5px] transition', category === item ? 'bg-surface-3 text-ink' : 'text-muted hover:text-ink')}
              >
                {item}
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-full max-w-[240px]">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索专家" className="h-9 pl-8" />
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState className="mt-8" icon={<Sparkles size={18} />} title="还没有匹配的专家" description="换个分类或关键词试试。新的专家由 AI 中台发布后会出现在这里。" />
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((expert) => (
              <div
                key={expert.id}
                role="button"
                tabIndex={0}
                onClick={() => router.push(`/experts/${expert.id}`)}
                onKeyDown={(event) => event.key === 'Enter' && router.push(`/experts/${expert.id}`)}
                className="group relative cursor-pointer overflow-hidden rounded-2xl border border-line bg-surface p-4 transition-all hover:-translate-y-0.5 hover:border-line-strong"
              >
                <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-20 blur-3xl transition group-hover:opacity-35" style={{ background: expert.accent }} />
                <div className="flex items-start gap-3">
                  <ExpertAvatar icon={expert.icon} accent={expert.accent} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-[14px] font-semibold text-ink">{expert.name}</h3>
                      {expert.source?.platform ? (
                        <Badge variant="outline" className="shrink-0 scale-90">
                          {expert.source.platform}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-faint">
                      <span>{expert.category}</span>
                      <span className="h-2.5 w-px bg-line" />
                      <span>{expert.usageCount} 次召唤</span>
                    </p>
                  </div>
                </div>
                <p className="mt-3 line-clamp-2 min-h-[34px] text-[11.8px] leading-relaxed text-muted">{expert.description || '暂无描述'}</p>
                <div className="mt-3.5 flex items-center gap-3 border-t border-line/70 pt-3 text-[10.5px] text-faint">
                  <span className="inline-flex items-center gap-1">
                    <Wand2 size={11} /> {expert.skillCount} 技能
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <BookOpen size={11} /> {expert.kbCount} 知识库
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Plug size={11} /> {expert.connectorCount} 连接
                  </span>
                  <span className="ml-auto">{relativeTime(expert.updatedAt)}</span>
                </div>
                <div className="mt-3">
                  <Button
                    size="sm"
                    variant="primary"
                    className="w-full"
                    onClick={(event) => {
                      event.stopPropagation();
                      router.push(`/chat?expert=${expert.id}`);
                    }}
                  >
                    <Sparkles size={12} /> 召唤 {expert.name}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
