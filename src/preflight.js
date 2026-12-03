import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ZCodeBridge } from './bridge.js';

const idPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const routeFile = fileURLToPath(new URL('../push-routes.local.json', import.meta.url));
const isId = value => typeof value === 'string' && idPattern.test(value);
const sameId = (first, second) => isId(first) && first.toLowerCase() === second.toLowerCase();
const isSession = value => typeof value === 'string' && value.startsWith('sess_') && isId(value.slice(5));
const isPort = value => Number.isInteger(value) && value > 0 && value <= 65535;

async function checkDesktop(options) {
  const bridge = new ZCodeBridge();
  try {
    await bridge.status();
    if (!options.session) return { status: 'connected', target: 'not_checked' };
    const sessions = await bridge.sessions(options.workspace);
    return { status: 'connected', target: sessions.some(s => s.sessionId === options.session) ? 'found' : 'missing' };
  } catch (error) {
    const message = String(error.message);
    const status = message.includes('debugging endpoint unavailable') ? 'debug_endpoint_unreachable'
      : message.includes('Expected one ZCode Desktop renderer') ? 'renderer_not_unique'
      : message.includes('Invalid ZCODE_CDP_PORT') ? 'invalid_port' : 'host_unavailable';
    return { status, target: 'not_checked' };
  }
}

async function checkRoutes(options) {
  let config;
  try {
    config = JSON.parse((await readFile(options.routes ?? routeFile, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  const routes = config?.routes;
  const routeCount = routes && typeof routes === 'object' && !Array.isArray(routes) ? Object.keys(routes).length : 0;
  const route = options.session && routeCount ? routes[options.session] : undefined;
  return {
    status: isPort(config?.port) && routeCount && (config?.acceptanceThreadId == null || isId(config.acceptanceThreadId)) ? 'configured' : 'invalid',
    port: isPort(config?.port) ? config.port : undefined,
    routeCount,
    workerRegistered: options.session ? Boolean(route) : null,
    workerTokenFormat: options.session ? typeof route?.token === 'string' && /^[\da-f]{64}$/i.test(route.token) : null,
    controllerMatches: options.controller ? sameId(route?.targetThreadId, options.controller) : null,
    acceptanceConfigured: isId(config?.acceptanceThreadId),
    acceptanceMatches: options.acceptance ? sameId(config?.acceptanceThreadId, options.acceptance) : null,
  };
}

async function checkReceiver(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { status: response.status === 503 ? 'unhealthy' : 'unexpected_http', httpStatus: response.status };
    const result = await response.json().catch(() => null);
    if (result?.running !== true || !Number.isInteger(result.routes)) return { status: 'invalid_health_response' };
    return { status: 'healthy', routeCount: result.routes };
  } catch (error) {
    return { status: error.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
}

async function main() {
  const { values: options } = parseArgs({ options: {
    workspace: { type: 'string' }, session: { type: 'string' }, controller: { type: 'string' },
    acceptance: { type: 'string' }, routes: { type: 'string' },
  } });
  if ((options.session || options.workspace || options.controller || options.acceptance) &&
      (!options.workspace || !isSession(options.session) || !isId(options.controller) ||
      (options.acceptance !== undefined && !isId(options.acceptance)))) {
    throw new Error('Use --workspace <project path> --session <sess_UUID> --controller <UUID> [--acceptance <UUID>]');
  }
  const routes = await checkRoutes(options);
  const port = routes.port ?? Number(process.env.CODEX_ZCODE_PUSH_PORT ?? 9239);
  if (!isPort(port)) throw new Error('Invalid reverse receiver port');
  const [desktop, receiver] = await Promise.all([checkDesktop(options), checkReceiver(port)]);
  const infrastructureReady = desktop.status === 'connected' && routes.status === 'configured' &&
    receiver.status === 'healthy' && receiver.routeCount === routes.routeCount;
  const readyForSmokeTest = Boolean(options.session && infrastructureReady && desktop.target === 'found' &&
    routes.workerRegistered && routes.workerTokenFormat && routes.controllerMatches && routes.acceptanceMatches !== false);
  const result = { desktop, routes, receiver: { port, ...receiver }, infrastructureReady, readyForSmokeTest };
  console.log(JSON.stringify(result, null, 2));
  if (!(options.session ? readyForSmokeTest : infrastructureReady)) process.exitCode = 2;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
