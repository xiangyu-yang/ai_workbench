'use client';

// 根布局自身出错时使用（必须自带 html / body）。这种情况极少，通常是样式或主题脚本的问题。
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="zh-CN">
      <body style={{ fontFamily: 'system-ui, sans-serif', background: '#0b0d12', color: '#e5e7eb', margin: 0 }}>
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
          <h1 style={{ fontSize: 20, margin: 0 }}>应用启动时出了点问题</h1>
          <p style={{ maxWidth: 460, fontSize: 12.5, lineHeight: 1.7, color: '#8b93a4' }}>根布局渲染失败。你的数据没有丢失，刷新页面一般即可恢复。</p>
          <p style={{ maxWidth: 460, wordBreak: 'break-all', fontSize: 11, color: '#5c6478' }}>{error.message || '未知错误'}</p>
          <button
            type="button"
            onClick={() => reset()}
            style={{ marginTop: 8, padding: '8px 16px', borderRadius: 8, border: '1px solid #2a2f3d', background: '#1a1f2e', color: '#e5e7eb', cursor: 'pointer' }}
          >
            重试
          </button>
        </div>
      </body>
    </html>
  );
}
