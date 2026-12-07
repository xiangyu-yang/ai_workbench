'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Download, MessageSquare, Sparkles, Trash2, Upload } from 'lucide-react';
import { Badge, Button, Modal } from '@/components/ui';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';

export type SkillProfileDetail = {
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
  updatedAt: string | null;
  experts: Array<{ id: string; name: string; icon: string }>;
};

/** 技能详情（用户视角）：是什么、谁来维护、谁在用、怎么用。不展示文件与脚本。 */
export function SkillProfileView({ skill: initial }: { skill: SkillProfileDetail }) {
  const router = useRouter();
  const { toast } = useToast();
  const [skill, setSkill] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const fromPlatform = Boolean(skill.source?.platform);

  const toggleInstall = async () => {
    setBusy(true);
    try {
      const response = await fetch(`/api/skills/${skill.id}/install`, { method: skill.installed ? 'DELETE' : 'POST' });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error || '操作失败');
      setSkill((prev) => ({ ...prev, installed: !prev.installed, available: !prev.installed || prev.isOwner }));
      toast(skill.installed ? '已卸载' : '已安装，可以在对话中使用');
      router.refresh();
    } catch (err) {
      toast((err as Error).message, { variant: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const response = await fetch(`/api/skills/${skill.id}`, { method: 'DELETE' });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error || '删除失败');
      toast('技能已删除');
      router.push('/skills');
      router.refresh();
    } catch (err) {
      toast((err as Error).message, { variant: 'error' });
      setBusy(false);
    }
  };

  const originLine = fromPlatform
    ? `由 ${skill.source!.platform} 发布${skill.source!.publishedAt ? ` · ${new Date(skill.source!.publishedAt).toLocaleDateString('zh-CN')}` : ''}`
    : skill.isOwner
      ? '我上传的技能包'
      : skill.preinstalled
        ? '组织预装'
        : '组织内共享';

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto max-w-[880px] px-6 py-8 lg:px-10">
        <Link href="/skills" className="inline-flex items-center gap-1.5 text-[11.5px] text-muted transition hover:text-ink">
          <ArrowLeft size={13} /> 技能市场
        </Link>

        <div className="mt-5 flex flex-wrap items-start gap-4">
          <span className={cn('flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border', fromPlatform ? 'border-violet/25 bg-violet/10 text-violet' : 'border-accent/25 bg-accent/10 text-accent-2')}>
            <Sparkles size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-ink">{skill.name}</h1>
              {fromPlatform ? <Badge variant="outline">来自 {skill.source!.platform}</Badge> : skill.isOwner ? <Badge variant="outline">我上传的</Badge> : null}
              {skill.preinstalled ? <Badge variant="success">预装</Badge> : null}
            </div>
            <p className="mt-1 text-[11.5px] text-faint">
              v{skill.version} · {skill.category} · {originLine}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {skill.isOwner ? (
              <>
                <a href={`/api/skills/${skill.id}/export`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[12px] text-muted transition hover:border-line-strong hover:text-ink">
                  <Download size={13} /> 导出
                </a>
                <Button variant="ghost" onClick={() => setDeleteOpen(true)} aria-label="删除">
                  <Trash2 size={13} />
                </Button>
              </>
            ) : null}
            {!skill.preinstalled ? (
              <Button variant={skill.installed ? 'secondary' : 'primary'} loading={busy} onClick={toggleInstall}>
                {skill.installed ? (
                  <>
                    <Check size={14} /> 已安装 · 点击卸载
                  </>
                ) : (
                  <>
                    <Download size={14} /> 安装
                  </>
                )}
              </Button>
            ) : null}
            <Link href={`/chat?skill=${skill.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-medium text-white transition hover:bg-accent-2">
              <MessageSquare size={13} /> 在对话中使用
            </Link>
          </div>
        </div>

        <section className="mt-8 rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">这个技能做什么</h2>
          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{skill.description || '暂无描述'}</p>
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">怎么使用</h2>
          <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-muted">
            <li>· 在对话框底部「选择技能」里选中它，Cuter 会按技能方法论来完成你的任务。</li>
            <li>· 召唤绑定了这个技能的专家，专家会自动加载它，无需手动选择。</li>
            {!skill.installed && !skill.preinstalled && !skill.isOwner ? <li className="text-amber-2">· 还未安装：安装后才会出现在你的对话选择器中。</li> : null}
          </ul>
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">使用它的专家（{skill.experts.length}）</h2>
          {skill.experts.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-muted">暂无专家绑定这个技能。</p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {skill.experts.map((expert) => (
                <Link key={expert.id} href={`/experts/${expert.id}`} className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2/40 px-3 py-1.5 text-[12px] text-ink transition hover:border-line-strong">
                  <Sparkles size={12} className="text-accent-2" /> {expert.name}
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="mt-4 rounded-2xl border border-line bg-surface p-5 text-[12px] leading-relaxed text-muted">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-faint">维护说明</h2>
          {fromPlatform ? (
            <p className="mt-2 inline-flex items-start gap-2">
              <Upload size={13} className="mt-0.5 shrink-0" />
              这个技能由能力作者在 {skill.source!.platform} 中维护并发布，工作台内不可修改。需要调整请联系统一维护方。
            </p>
          ) : (
            <p className="mt-2">这个技能由你上传。如需更新，请删除后重新上传新的技能包。</p>
          )}
        </section>
      </div>

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="删除这个技能？"
        description="删除后在技能市场不可见，已安装的用户将无法再使用。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              取消
            </Button>
            <Button variant="danger" loading={busy} onClick={remove}>
              删除
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] text-muted">
          即将删除「{skill.name}」。此操作不可撤销；如果你只是想暂时不用，直接卸载即可。
        </p>
      </Modal>
    </div>
  );
}
