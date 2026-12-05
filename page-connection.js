window.PhotoPageConnection = (() => {
  'use strict';
  function create({ onStopped, onConnected }) {
    let token = null, pageId = null, stream = null, errorTimer = null, stopped = false, pageGone = false;
    const headers = () => ({ 'Content-Type': 'application/json', 'X-Tool-Token': token });
    function stop(message) {
      stopped = true; clearTimeout(errorTimer); stream?.close(); stream = null;
      onStopped(message);
    }
    function start(newToken) {
      if (pageGone || stopped || location.protocol === 'file:') return;
      token = newToken;
      if (stream) return;
      pageId = crypto.randomUUID();
      const current = new EventSource('/api/session?' + new URLSearchParams({ token, page: pageId }));
      stream = current;
      current.addEventListener('stopping', () => {
        if (stream === current) stop('本地服务正在退出。再次使用时请双击桌面应用。');
      });
      current.addEventListener('ready', () => { if (stream === current) clearTimeout(errorTimer); });
      current.onerror = () => {
        if (stream !== current || pageGone || stopped) return;
        clearTimeout(errorTimer);
        errorTimer = setTimeout(async () => {
          try {
            const response = await fetch('/api/health', { signal: AbortSignal.timeout(2500) });
            const data = await response.json();
            if (!response.ok || data.stopping || data.token !== token) throw new Error('stopped');
            // EventSource reconnects automatically; keep its connection identity until then.
          } catch (_) {
            if (stream === current && !pageGone && !stopped) stop('本地服务已停止。再次使用时请双击桌面应用。');
          }
        }, 400);
      };
    }
    function leave() {
      pageGone = true; clearTimeout(errorTimer);
      const closingPage = pageId;
      pageId = null; stream?.close(); stream = null;
      if (!token || !closingPage || stopped) return;
      // keepalive sends the close notice even while the document is being destroyed.
      // The server also detects broken streams if this request cannot be delivered.
      fetch('/api/page-close', { method: 'POST', headers: headers(), body: JSON.stringify({ page: closingPage }), keepalive: true }).catch(() => {});
    }
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', async event => {
      if (!event.persisted || stopped) return;
      pageGone = false;
      try {
        const response = await fetch('/api/health', { signal: AbortSignal.timeout(3000) });
        const data = await response.json();
        if (!response.ok || data.stopping || data.lifecycleVersion !== 1) throw new Error('stopped');
        onConnected(data.token); start(data.token);
      } catch (_) { stop('本地服务已停止。再次使用时请双击桌面应用。'); }
    });
    async function quit() {
      if (!token || stopped) return;
      const response = await fetch('/api/quit', { method: 'POST', headers: headers(), signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('退出请求未成功，请稍后重试。');
      const data = await response.json();
      stop(data.waitingForTask ? '正在完成当前抠图，完成后自动退出。' : '本地服务已退出。再次使用时请双击桌面应用。');
    }
    return { start, quit };
  }
  return { create };
})();
