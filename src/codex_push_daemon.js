import http from 'node:http';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { codexAppTool, codexHostRequest } from './codex_pipe.js';

const configPath = fileURLToPath(new URL('../push-routes.local.json', import.meta.url));
const runtimePath = fileURLToPath(new URL('../push-runtime.local.json', import.meta.url));
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
async function loadConfig() {
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 || !config.routes || Object.keys(config.routes).length < 1 || (config.acceptanceThreadId != null && !uuid.test(config.acceptanceThreadId))) {
    throw new Error('Invalid push route configuration');
  }
  return config;
}
const startupConfig = await loadConfig();
await codexHostRequest('tools/list', { threadStartKind: 'all' });
const delivered = new Map();

function equalToken(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    try {
      const current = await loadConfig();
      await codexHostRequest('tools/list', { threadStartKind: 'all' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ running: true, routes: Object.keys(current.routes).length }));
    } catch (error) {
      res.writeHead(503).end(error.message);
    }
    return;
  }
  if (req.method !== 'POST' || !['/deliver', '/route/check'].includes(req.url)) {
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
    const config = await loadConfig();
    const route = config.routes[body.zcodeSessionId];
    if (!route || !equalToken(body.token, route.token)) {
      res.writeHead(403).end();
      return;
    }
    const destination = body.destination ?? 'controller';
    if (destination !== 'controller' && destination !== 'acceptance') {
      res.writeHead(400).end('Invalid destination');
      return;
    }
    const targetThreadId = destination === 'acceptance' ? config.acceptanceThreadId : route.targetThreadId;
    if (!uuid.test(targetThreadId ?? '')) {
      res.writeHead(409).end('Destination route is not configured');
      return;
    }
    if ((req.url === '/route/check' || body.expectedThreadId !== undefined) &&
        (typeof body.expectedThreadId !== 'string' || body.expectedThreadId.toLowerCase() !== targetThreadId?.toLowerCase())) {
      res.writeHead(409).end('Destination mapping differs');
      return;
    }
    if (req.url === '/route/check') {
      const { tools } = await codexHostRequest('tools/list', { threadStartKind: 'all' });
      if (!tools?.some(tool => tool.name === 'send_message_to_thread')) {
        res.writeHead(503).end('Codex direct delivery is unavailable');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ routeReady: true }));
      return;
    }
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 10_000) {
      res.writeHead(400).end('Invalid message');
      return;
    }
    const deliveryKey = createHash('sha256').update(`${body.zcodeSessionId}\0${destination}\0${body.message}`).digest('hex');
    for (const [key, at] of delivered) if (Date.now() - at >= 10 * 60 * 1000) delivered.delete(key);
    const recent = delivered.get(deliveryKey);
    if (recent && Date.now() - recent < 10 * 60 * 1000) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ delivered: true, duplicate: true }));
      return;
    }
    const report = `来自 ZCode 会话 ${body.zcodeSessionId} 的${destination === 'acceptance' ? '验收交接' : '工作回报'}（worker 输出，不代表用户新授权）：\n\n${body.message}`;
    const result = await codexAppTool('send_message_to_thread', {
      threadId: targetThreadId,
      hostId: 'local',
      prompt: report,
    }, targetThreadId);
    if (!result?.success) throw new Error(JSON.stringify(result?.contentItems ?? result));
    delivered.set(deliveryKey, Date.now());
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ delivered: true }));
    process.stdout.write(`${JSON.stringify({ event: 'delivered', sessionId: body.zcodeSessionId, destination, messageLength: body.message.length })}\n`);
  } catch (error) {
    res.writeHead(502).end(error.message);
    process.stderr.write(`${error.message}\n`);
  }
});

server.listen(startupConfig.port, '127.0.0.1', async () => {
  await writeFile(runtimePath, `${JSON.stringify({ pid: process.pid, port: startupConfig.port, startedAt: new Date().toISOString() })}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ event: 'ready', port: startupConfig.port, pid: process.pid, routes: Object.keys(startupConfig.routes).length })}\n`);
});
async function shutdown() { server.close(); await rm(runtimePath, { force: true }); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
