'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Check, Download, Search, Sparkles, Upload, Wand2 } from 'lucide-react';
import { Badge, Button, EmptyState, Input, Modal } from '@/components/ui';
import { useToast } from '@/components/toast';
import { cn, relativeTime } from '@/lib/utils';

export type SkillProfile = {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  version: number;
  source: { platform: string; publisher?: string | null; publishedAt: string } | null;
  preinstalled: boolean;
  isOwner: boolean;
  installed: boolean;
  available: boolean;
  fileCount: number;
  installs?: number;
  updatedAt: string | null;
};

type Filter = 'all' | 'installed' | 'platform' | 'mine';

/**
 * 技能市场：用户只做三件事 —— 浏览、安装 / 卸载、上传自己的技能包。
 * SKILL.md、references / scripts / assets 等技术细节不在这里出现（由 AI 中台维护）。
 */
export function SkillMarket({ skills: initial, canUpload }: { skills: SkillProfile[]; canUpload: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [skills, setSkills] = React.useState(initial);
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<Filter>('all');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);

  const origin = (skill: SkillProfile) => (skill.source?.platform ? skill.source.platform : skill.isOwner ? '我上传的' : skill.preinstalled ? '内置' : '组织');

  const toggleInstall = async (skill: SkillProfile) => {
    if (skill.preinstalled) return;
    setBusy(skill.id);
    try {
      const response = await fetch(`/api/skills/${skill.id}/install`, { method: skill.installed ? 'DELETE' : 'POST' });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error || '操作失败');
      setSkills((prev) => prev.map((item) => (item.id === skill.id ? { ...item, installed: !skill.installed, available: !skill.installed || item.isOwner } : item)));
      toast(skill.installed ? `已卸载「${skill.name}」` : `已安装「${skill.name}」，可以在对话中使用`);
    } catch (err) {
      toast((err as Error).message, { variant: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const upload = async () => {
    if (!file) {
      toast('请选择技能包（zip）文件', { variant: 'error' });
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const response = await fetch('/api/skills/upload-package', { method: 'POST', body: form });
      const data = (await response.json()) as { error?: string; skill?: SkillProfile };
      if (!response.ok) throw new Error(data.error || '上传失败');
      setSkills((prev) => [data.skill!, ...prev.filter((item) => item.id !== data.skill!.id)]);
      setUploadOpen(false);
      setFile(null);
      toast(`「${data.skill!.name}」已上传并安装`);
      router.refresh();
    } catch (err) {
      toast((err as Error).message, { variant: 'error' });
    } finally {
      setUploading(false);
    }
  };

  const filtered = skills.filter((skill) => {
    const matchFilter =
      filter === 'all' ||
      (filter === 'installed' && (skill.installed || skill.preinstalled || skill.isOwner)) ||
      (filter === 'platform' && Boolean(skill.source?.platform)) ||
      (filter === 'mine' && skill.isOwner);
    const q = query.trim().toLowerCase();
    const matchQuery = !q || skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q) || skill.category.toLowerCase().includes(q);
    return matchFilter && matchQuery;
  });

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto max-w-[1240px] px-6 py-8 lg:px-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-faint">
              <Wand2 size={12} className="text-accent-2" />
              Skills
            </div>
            <h1 className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-ink">技能市场</h1>
            <p className="mt-1.5 max-w-xl text-[12.5px] leading-relaxed text-muted">
              安装后即可在对话中直接使用，也可以召唤绑定了该技能的专家。组织的能力由 AI 中台统一维护，你也可以上传自己的技能包。
            </p>
          </div>
          {canUpload ? (
            <Button variant="primary" onClick={() => setUploadOpen(true)}>
              <Upload size={14} /> 上传技能包
            </Button>
          ) : null}
        </div>

        <div className="mt-7 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-line bg-surface-2/50 p-1">
            {[
              { id: 'all', label: '全部' },
              { id: 'installed', label: '已安装' },
              { id: 'platform', label: '来自 AI 中台' },
              { id: 'mine', label: '我上传的' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id as Filter)}
                className={cn('h-7 rounded-lg px-2.5 text-[11.5px] transition', filter === item.id ? 'bg-surface-3 text-ink' : 'text-muted hover:text-ink')}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-full max-w-[240px]">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索技能" className="h-9 pl-8" />
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            className="mt-8"
            icon={<Wand2 size={18} />}
            title={query || filter !== 'all' ? '没有匹配的技能' : '还没有可安装的技能'}
            description={query || filter !== 'all' ? '换个关键词或筛选条件试试。' : '能力作者在 AI 中台发布技能后，会出现在这里。'}
          />
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((skill) => {
              const fromPlatform = Boolean(skill.source?.platform);
              return (
                <div
                  key={skill.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => router.push(`/skills/${skill.id}`)}
                  onKeyDown={(event) => event.key === 'Enter' && router.push(`/skills/${skill.id}`)}
                  className="group relative flex cursor-pointer flex-col rounded-2xl border border-line bg-surface p-4 text-left transition-all hover:-translate-y-0.5 hover:border-line-strong"
                >
                  <div className="flex items-start gap-3">
                    <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border', fromPlatform ? 'border-violet/25 bg-violet/10 text-violet' : 'border-accent/25 bg-accent/10 text-accent-2')}>
                      <Sparkles size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-[13.5px] font-semibold text-ink">{skill.name}</h3>
                        {fromPlatform ? (
                          <Badge variant="outline" className="shrink-0 scale-90">
                            AI 中台
                          </Badge>
                        ) : skill.isOwner ? (
                          <Badge variant="outline" className="shrink-0 scale-90">
                            我上传的
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-faint">
                        v{skill.version} · {skill.category}
                        {typeof skill.installs === 'number' ? ` · ${skill.installs} 次安装` : ''}
                      </p>
                    </div>
                  </div>
                  <p className="mt-3 line-clamp-2 min-h-[34px] text-[11.8px] leading-relaxed text-muted">{skill.description || '暂无描述'}</p>
                  <div className="mt-3.5 flex items-center gap-3 border-t border-line/70 pt-3 text-[10.5px] text-faint">
                    <span className="inline-flex items-center gap-1">
                      <Sparkles size={11} /> {origin(skill)}
                    </span>
                    {skill.updatedAt ? <span>{relativeTime(skill.updatedAt)}更新</span> : null}
                    <span className="ml-auto" onClick={(event) => event.stopPropagation()}>
                      {skill.preinstalled ? (
                        <Badge variant="success" className="scale-90">
                          预装 · 可直接使用
                        </Badge>
                      ) : skill.isOwner ? (
                        <Badge variant="success" className="scale-90">
                          已安装
                        </Badge>
                      ) : (
                        <Button size="sm" variant={skill.installed ? 'ghost' : 'secondary'} loading={busy === skill.id} disabled={busy !== null && busy !== skill.id} onClick={() => toggleInstall(skill)}>
                          {skill.installed ? (
                            <>
                              <Check size={13} /> 已安装
                            </>
                          ) : (
                            <>
                              <Download size={13} /> 安装
                            </>
                          )}
                        </Button>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
            {canUpload ? (
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="flex min-h-[186px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line text-faint transition hover:border-accent/30 hover:bg-accent/[0.03] hover:text-accent-2"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-line">
                  <Upload size={18} />
                </span>
                <span className="text-[12px]">上传技能包</span>
                <span className="text-[10.5px] text-faint">标准 zip 包：根目录含 SKILL.md</span>
              </button>
            ) : null}
          </div>
        )}
      </div>

      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="上传技能包"
        description="上传标准技能包（zip，≤10MB）。导入后会自动为你安装，并出现在技能市场「我上传的」里。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setUploadOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={uploading} onClick={upload}>
              上传并安装
            </Button>
          </>
        }
      >
        <input
          ref={fileInput}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(event) => setFile(event.target.files?.[0] || null)}
        />
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-surface-2/30 px-4 py-8 text-left transition hover:border-line-strong"
        >
          <Upload size={18} className="text-faint" />
          <span className="text-[12.5px] text-ink">{file ? file.name : '选择 zip 文件'}</span>
          <span className="text-[10.5px] text-faint">{file ? `${(file.size / 1024).toFixed(1)} KB` : '压缩包根目录需包含 SKILL.md'}</span>
        </button>
      </Modal>
    </div>
  );
}
