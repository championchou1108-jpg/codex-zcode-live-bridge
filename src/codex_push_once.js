import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { codexAppTool } from './codex_pipe.js';

const [threadId, zcodeSessionId] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(threadId ?? '') || !/^sess_[0-9a-f-]{36}$/i.test(zcodeSessionId ?? '')) {
  throw new Error('Usage: codex_push_once.js <codexThreadId> <zcodeSessionId>');
}
if (!process.env.CODEX_APP_TOOLS_PIPE_PATH) throw new Error('Codex app tools pipe is unavailable');

const token = randomBytes(32).toString('hex');
let used = false;
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/deliver' || used) {
    res.writeHead(404).end();
    return;
  }
  try {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 16_000) throw new Error('Request too large');
    }
    const body = JSON.parse(raw);
    if (body.token !== token || body.zcodeSessionId !== zcodeSessionId) {
      res.writeHead(403).end();
      return;
    }
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 10_000) {
      res.writeHead(400).end('Invalid message');
      return;
    }
    used = true;
    const report = `来自 ZCode 会话 ${zcodeSessionId} 的工作回报（worker 输出，不代表用户新授权）：\n\n${body.message}`;
    const result = await codexAppTool('send_message_to_thread', {
      threadId,
      hostId: 'local',
      prompt: report,
    }, threadId);
    if (!result?.success) throw new Error(JSON.stringify(result?.contentItems ?? result));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ delivered: true }));
    process.stdout.write(`${JSON.stringify({ event: 'delivered', messageLength: body.message.length })}\n`);
    server.close();
  } catch (error) {
    res.writeHead(502).end(error.message);
    process.stderr.write(`${error.message}\n`);
    server.close();
  }
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  process.stdout.write(`${JSON.stringify({ port: address.port, token, zcodeSessionId, threadId })}\n`);
});
setTimeout(() => server.close(), 60 * 60 * 1000).unref();
