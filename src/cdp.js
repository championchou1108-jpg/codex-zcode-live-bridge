const defaultPort = Number(process.env.ZCODE_CDP_PORT || 9227);

export class CdpPage {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', event => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      clearTimeout(pending.timer);
      if (data.error) pending.reject(new Error(`CDP ${data.error.code}: ${data.error.message}`));
      else pending.resolve(data.result);
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('ZCode debugging connection closed'));
      }
      this.pending.clear();
    });
  }

  call(method, params, timeoutMs = 30_000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, timeoutMs = 30_000) {
    const result = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
    }, timeoutMs);
    if (result.exceptionDetails) {
      const error = result.result?.description || result.exceptionDetails.text || 'ZCode renderer evaluation failed';
      throw new Error(error);
    }
    return result.result?.value;
  }

  close() { this.socket.close(); }
}

async function connectSocket(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ZCode CDP connection timed out')), 10_000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ZCode CDP WebSocket failed')); }, { once: true });
  });
  return new CdpPage(socket);
}

export async function withZcodePage(callback, port = defaultPort) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ZCODE_CDP_PORT');
  let targets;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    targets = await response.json();
  } catch (error) {
    throw new Error(`ZCode Desktop debugging endpoint unavailable on 127.0.0.1:${port}: ${error.message}`);
  }
  const candidates = targets.filter(t => t.type === 'page' && t.webSocketDebuggerUrl && !t.url?.startsWith('devtools://'));
  const usable = [];
  for (const target of candidates) {
    const page = await connectSocket(target.webSocketDebuggerUrl);
    try {
      const probe = await page.evaluate('({ hasZCode: Boolean(window.zcode), url: location.href })');
      if (probe?.hasZCode) usable.push({ target, page });
      else page.close();
    } catch {
      page.close();
    }
  }
  if (usable.length !== 1) {
    for (const { page } of usable) page.close();
    throw new Error(`Expected one ZCode Desktop renderer, found ${usable.length}. Close extra ZCode windows or set a unique target before sending.`);
  }
  try { return await callback(usable[0].page); }
  finally { usable[0].page.close(); }
}
