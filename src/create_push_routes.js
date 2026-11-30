import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const path = fileURLToPath(new URL('../push-routes.local.json', import.meta.url));
const [threadId, acceptanceThreadId, ...sessionIds] = process.argv.slice(2);
const port = Number(process.env.CODEX_ZCODE_PUSH_PORT ?? 9239);
if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f-]{36}$/i.test(threadId ?? '') || !/^[0-9a-f-]{36}$/i.test(acceptanceThreadId ?? '') || sessionIds.length < 1 || sessionIds.some(id => !/^sess_[0-9a-f-]{36}$/i.test(id)) || new Set(sessionIds).size !== sessionIds.length) {
  throw new Error('Usage: create_push_routes.js <Codex controller UUID> <Codex acceptance UUID> <one or more ZCode sess_ UUIDs>');
}
const routes = Object.fromEntries(sessionIds.map(sessionId => [sessionId, {
  token: randomBytes(32).toString('hex'),
  targetThreadId: threadId,
}]));
await writeFile(path, `${JSON.stringify({ port, acceptanceThreadId, routes }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
process.stdout.write(`${JSON.stringify({ configPath: path, routeCount: sessionIds.length, root })}\n`);
