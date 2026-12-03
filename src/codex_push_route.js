import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [zcodeSessionId, ...args] = process.argv.slice(2);
const checkOnly = args.includes('--check');
const destination = args.includes('--to=acceptance') ? 'acceptance' : 'controller';
const targetFlags = args.filter(arg => arg.startsWith('--expect-thread='));
const expectedThreadId = targetFlags[0]?.slice('--expect-thread='.length);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const unknownFlags = args.filter(arg => arg.startsWith('--') && !['--check', '--to=acceptance', ...targetFlags].includes(arg));
if (!/^sess_[0-9a-f-]{36}$/i.test(zcodeSessionId ?? '') || unknownFlags.length || targetFlags.length > 1 || (targetFlags.length && !uuid.test(expectedThreadId))) {
  throw new Error('Usage: codex_push_route.js <exact ZCode sess_ UUID> [--to=acceptance] [--expect-thread=<UUID>] [--check] [message]; message may also come from stdin');
}

const configPath = fileURLToPath(new URL('../push-routes.local.json', import.meta.url));
const config = JSON.parse(await readFile(configPath, 'utf8'));
const route = config.routes?.[zcodeSessionId];
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 || !route || !/^[0-9a-f]{64}$/i.test(route.token ?? '') || !uuid.test(route.targetThreadId ?? '') || (destination === 'acceptance' && !uuid.test(config.acceptanceThreadId ?? ''))) {
  throw new Error('Requested session or destination route is unavailable');
}
const targetThreadId = destination === 'acceptance' ? config.acceptanceThreadId : route.targetThreadId;
if (expectedThreadId && targetThreadId.toLowerCase() !== expectedThreadId.toLowerCase()) {
  throw new Error('Direct route points to a different Codex conversation');
}
const routeRequest = { token: route.token, zcodeSessionId, destination, expectedThreadId };
async function directRequest(path, options) {
  try {
    return await fetch(`http://127.0.0.1:${config.port}${path}`, { ...options, redirect: 'error' });
  } catch {
    throw new Error('Direct receiver request failed; no queue fallback was used. Verify the destination before retrying.');
  }
}
if (checkOnly) {
  const response = await directRequest(expectedThreadId ? '/route/check' : '/health', {
    signal: AbortSignal.timeout(expectedThreadId ? 12_000 : 5000),
    ...(expectedThreadId ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(routeRequest) } : {}),
  });
  const health = response.ok ? await response.json().catch(() => null) : null;
  const routeReady = expectedThreadId ? health?.routeReady === true : health?.running === true;
  process.stdout.write(`${JSON.stringify({ sessionId: zcodeSessionId, destination, routeReady, httpStatus: response.status, exactTargetChecked: Boolean(expectedThreadId) && routeReady, tokenLength: route.token.length })}\n`);
  if (!routeReady) process.exitCode = 1;
} else {
  let message = args.filter(arg => !arg.startsWith('--')).join(' ');
  if (!message) {
    for await (const chunk of process.stdin) {
      message += chunk;
      if (message.length > 10_000) throw new Error('Message is too large');
    }
    message = message.trimEnd();
  }
  if (!message.trim() || message.length > 10_000) throw new Error('Message must contain 1–10000 characters');
  const response = await directRequest('/deliver', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...routeRequest, message }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  let delivered = false;
  if (response.ok) {
    try { delivered = JSON.parse(body)?.delivered === true; } catch { /* invalid receiver response */ }
  }
  if (!delivered) {
    throw new Error(`Direct delivery was not confirmed (HTTP ${response.status}); no queue fallback was used. Verify the destination before retrying.`);
  }
  process.stdout.write(`${response.status} ${body}\n`);
}
