'use client';

import * as React from 'react';
import { ChevronDown, ChevronRight, KeyRound, Plug, RefreshCw, Unplug } from 'lucide-react';
import { Badge, Button, ErrorBox, Field, Input, Modal } from '@/components/ui';
import { ConnectorManager } from './connector-manager';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';

export type ConnectorProfileField = {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder: string;
  filled: boolean;
};

export type ConnectorProfile = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  status: string;
  lastError: string;
  toolCount: number;
  userFields: ConnectorProfileField[];
  source: { platform: string } | null;
  connected: boolean;
};

type AdminRow = Parameters<typeof ConnectorManager>[0]['connectors'][number];

/**
 * 连接器（用户视角）：只做「连接」—— 填写发布方要求的凭据（如个人令牌），其余配置由 AI 中台维护。
 * 管理员可以在下方「高级管理」里维护本地连接器。
 */
export function ConnectorCenter({
  profiles: initial,
  isAdmin,
  allowStdio,
  adminRows,
}: {
  profiles: ConnectorProfile[];
  isAdmin: boolean;
  allowStdio: boolean;
  adminRows: AdminRow[];
}) {
  const { toast } = useToast();
  const [profiles, setProfiles] = React.useState(initial);
  const [target, setTarget] = React.useState<ConnectorProfile | null>(null);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  const openConnect = (profile: ConnectorProfile) => {
    setTarget(profile);
    setValues({});
    setError('');
  };

  const connect = async () => {
    if (!target) return;
    const missing = target.userFields.filter((field) => field.required && !field.filled && !values[field.key]?.trim());
    if (missing.length) {
      setError(`请填写：${missing.map((field) => field.label).join('、')}`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`/api/connectors/${target.id}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values }),
      });
      const data = (await response.json()) as { error?: string; enabled?: boolean; status?: string; toolCount?: number };
      if (!response.ok) {
        // 凭据已保存但连通失败：保留弹窗让用户修正
        setError(data.error || '连接失败');
        setProfiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, enabled: Boolean(data.enabled), status: data.status || item.status, connected: Boolean(data.enabled), lastError: data.error || '', userFields: item.userFields.map((f) => ({ ...f, filled: values[f.key] ? true : f.filled })) } : item)));
        return;
      }
      setProfiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, enabled: true, status: data.status || 'healthy', toolCount: data.toolCount ?? item.toolCount, connected: true, lastError: '', userFields: item.userFields.map((f) => ({ ...f, filled: values[f.key] ? true : f.filled })) } : item)));
      setTarget(null);
      toast(`已连接「${target.name}」，发现 ${data.toolCount ?? 0} 个工具`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const disconnect = async (profile: ConnectorProfile) => {
    setBusy(profile.id);
    try {
      const response = await fetch(`/api/connectors/${profile.id}/disconnect`, { method: 'POST' });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error || '操作失败');
      setProfiles((prev) => prev.map((item) => (item.id === profile.id ? { ...item, enabled: false, status: 'unknown', connected: false, lastError: '', userFields: item.userFields.map((f) => ({ ...f, filled: false })) } : item)));
      toast(`已断开「${profile.name}」`);
    } catch (err) {
      toast((err as Error).message, { variant: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const statusOf = (profile: ConnectorProfile) => {
    if (profile.connected && profile.status === 'healthy') return { label: '已连接', variant: 'success' as const };
    if (profile.connected && profile.status === 'error') return { label: '连接异常', variant: 'danger' as const };
    if (profile.connected) return { label: '已连接', variant: 'success' as const };
    return { label: '待连接', variant: 'outline' as const };
  };

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto max-w-[1100px] px-6 py-8 lg:px-10">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-faint">
          <Plug size={12} className="text-accent-2" />
          Connectors
        </div>
        <h1 className="mt-2 text-[26px] font-semibold tracking-[-0.025em] text-ink">连接器</h1>
        <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-muted">
          让专家能用到企业系统里的数据与操作。连接时只需要填写你的凭据（如个人令牌），服务地址、协议等由 AI 中台统一维护。
        </p>

        {profiles.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-line p-10 text-center text-[12.5px] text-muted">还没有可用的连接器。能力作者在 AI 中台发布后会出现在这里。</div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {profiles.map((profile) => {
              const status = statusOf(profile);
              return (
                <div key={profile.id} className="rounded-2xl border border-line bg-surface p-4">
                  <div className="flex items-start gap-3">
                    <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border', profile.source?.platform ? 'border-violet/25 bg-violet/10 text-violet' : 'border-accent/25 bg-accent/10 text-accent-2')}>
                      <Plug size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-[13.5px] font-semibold text-ink">{profile.name}</h3>
                        {profile.source?.platform ? (
                          <Badge variant="outline" className="shrink-0 scale-90">
                            {profile.source.platform}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-faint">{profile.toolCount > 0 ? `${profile.toolCount} 个工具` : profile.userFields.length ? `需要填写 ${profile.userFields.length} 项凭据` : '无需凭据'}</p>
                    </div>
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </div>
                  <p className="mt-3 line-clamp-2 min-h-[34px] text-[11.8px] leading-relaxed text-muted">{profile.description || '暂无描述'}</p>
                  {profile.lastError && profile.connected ? <p className="mt-2 line-clamp-2 text-[11px] text-danger">{profile.lastError}</p> : null}
                  <div className="mt-3 flex gap-2">
                    {profile.connected ? (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => openConnect(profile)}>
                          <RefreshCw size={12} /> 重新连接
                        </Button>
                        <Button size="sm" variant="ghost" loading={busy === profile.id} onClick={() => disconnect(profile)}>
                          <Unplug size={12} /> 断开
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="primary" onClick={() => openConnect(profile)}>
                        <KeyRound size={12} /> 连接
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {isAdmin ? (
          <div className="mt-10">
            <button type="button" onClick={() => setAdvancedOpen((v) => !v)} className="inline-flex items-center gap-1.5 text-[12px] text-muted transition hover:text-ink">
              {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} 高级管理（管理员）：本地连接器的传输方式、命令与参数
            </button>
            {advancedOpen ? (
              <div className="mt-4 rounded-2xl border border-line bg-surface-2/30 p-4 [&_h1]:text-[18px]">
                <ConnectorManager isAdmin={isAdmin} allowStdio={allowStdio} connectors={adminRows} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <Modal
        open={Boolean(target)}
        onClose={() => setTarget(null)}
        title={target ? `连接「${target.name}」` : ''}
        description="凭据会加密保存，仅用于该连接器；页面不会回显已填写的值。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              取消
            </Button>
            <Button variant="primary" loading={saving} onClick={connect}>
              连接
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {target?.userFields.length === 0 ? <p className="text-[12.5px] text-muted">该连接器不需要填写凭据，直接点击连接即可。</p> : null}
          {target?.userFields.map((field) => (
            <Field key={field.key} label={field.label} required={field.required} hint={field.filled ? '已填写，留空则保持不变' : undefined}>
              <Input
                type={field.secret ? 'password' : 'text'}
                value={values[field.key] || ''}
                placeholder={field.placeholder || (field.filled ? '••••••••' : '')}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
                autoComplete="off"
              />
            </Field>
          ))}
          {error ? <ErrorBox message={error} /> : null}
        </div>
      </Modal>
    </div>
  );
}
