import net from 'node:net';
import { randomUUID } from 'node:crypto';

const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export async function codexHostRequest(method, params) {
  const pipePath = process.env.CODEX_APP_TOOLS_PIPE_PATH;
  if (!pipePath) throw new Error('Codex app tools pipe is unavailable in this process');
  const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 'utf8');
  if (payload.length > MAX_FRAME_BYTES) throw new Error('Codex request is too large');
  const frame = Buffer.allocUnsafe(payload.length + 4);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath);
    let received = Buffer.alloc(0);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Codex app tools pipe timed out')); }, 10_000);
    const finish = (error, value) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    socket.once('error', error => finish(error));
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 4) return;
      const size = received.readUInt32LE(0);
      if (size > MAX_FRAME_BYTES) return finish(new Error('Codex response is too large'));
      if (received.length < size + 4) return;
      try {
        const response = JSON.parse(received.subarray(4, size + 4).toString('utf8'));
        if (response.error) finish(new Error(`Codex host ${response.error.code}: ${response.error.message}`));
        else finish(null, response.result);
      } catch (error) { finish(error); }
    });
    socket.once('connect', () => socket.write(frame));
  });
}

export async function codexAppTool(name, args, sourceThreadId, hostId = 'local') {
  const { tools } = await codexHostRequest('tools/list', { threadStartKind: 'all' });
  const tool = tools.find(item => item.name === name);
  if (!tool) throw new Error(`Codex app tool ${name} is unavailable`);
  return codexHostRequest('tools/call', {
    arguments: args,
    callerSource: 'codex',
    callId: `zcode-bridge-${randomUUID()}`,
    hostId,
    namespace: tool.namespace,
    threadId: sourceThreadId,
    tool: name,
    turnId: `zcode-bridge-${randomUUID()}`,
  });
}
