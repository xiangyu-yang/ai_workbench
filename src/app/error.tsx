'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui';

/**
 * 路由级错误边界（Next App Router 约定）：某个页面渲染抛错时只影响这一页，
 * 显示可重试的提示，而不是落到框架默认错误页。
 */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[cuter] 页面渲染出错', error);
  }, [error]);

  return (
    <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">这个页面出了点问题</h1>
      <p className="max-w-md text-[12.5px] leading-relaxed text-muted">
        页面在渲染时发生了错误。已保存的数据不受影响，重试或刷新一般就能恢复；如果反复出现，请把下面的错误信息反馈给管理员。
      </p>
      <p className="max-w-md break-all rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-[11px] text-faint">
        {error.message || '未知错误'}
      </p>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => reset()}>
          重试
        </Button>
        <Button variant="ghost" onClick={() => window.location.assign('/chat')}>
          回到对话
        </Button>
      </div>
    </div>
  );
}
