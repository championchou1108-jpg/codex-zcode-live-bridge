import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { ZCodeBridge } from './bridge.js';

const run = promisify(execFile);
const defaultRouteClient = fileURLToPath(new URL('./codex_push_route.js', import.meta.url));
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

async function checkDirect(session, controller, routeClient) {
  try {
    const { stdout } = await run(process.execPath, [routeClient, session, '--check', `--expect-thread=${controller}`], { windowsHide: true });
    const result = JSON.parse(stdout);
    if (result.routeReady === true && result.exactTargetChecked === true) return;
  } catch { /* The calling chat reports the blocker without exposing local routing data. */ }
  throw new Error('Exact direct return route was not verified. No task was sent. Check the receiver and target mapping.');
}

export async function dispatch({ workspace, session, controller, reply = 'push', returnClient, commandId = randomUUID(), message, waitMs = 20_000 }, {
  bridge = new ZCodeBridge(), verifyReturn = checkDirect, report = row => console.log(JSON.stringify(row)),
} = {}) {
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || typeof session !== 'string' || !session.startsWith('sess_') || !uuid.test(session.slice(5)) || !uuid.test(commandId)) {
    throw new Error('Use an absolute --workspace, an exact --session and an optional UUID --command-id.');
  }
  if (!['push', 'inline'].includes(reply) || (reply === 'push' ? !uuid.test(controller ?? '') : controller !== undefined || returnClient !== undefined)) {
    throw new Error('--reply push requires the exact --controller UUID. --reply inline returns only to the initiating Codex chat.');
  }
  if (returnClient !== undefined && (typeof returnClient !== 'string' || !path.isAbsolute(returnClient) || path.basename(returnClient) !== 'codex_push_route.js')) {
    throw new Error('--return-client must be the absolute path of a trusted codex_push_route.js.');
  }
  const routeClient = path.normalize(returnClient ?? defaultRouteClient);
  if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 25_000 || !message?.trim()) throw new Error('Specify a nonempty prompt and a wait in 0–25000 ms.');

  workspace = path.normalize(workspace);
  const sessions = await bridge.sessions(workspace);
  if (!sessions.some(item => item.sessionId === session)) throw new Error('The requested session is not listed in this workspace. No task was sent.');
  if (reply === 'push') await verifyReturn(session, controller, routeClient);

  const returnNote = reply === 'push'
    ? `最终回报使用以下固定直投命令："${process.execPath}" "${routeClient}" ${session} --expect-thread=${controller} "<回报>"。如果未确认送达，在当前 ZCode 对话保留回执并说明；不要改目标或改用 codex queue。`
    : '请把回报留在当前 ZCode 对话。发起派工的 Codex 会在本轮读取回复；本任务不向其他 Codex 对话回传或入队。';
  const prompt = `${message.trimEnd()}\n\n【本次回执方式】${returnNote}`;
  report({ state: 'dispatching', session, commandId, reply });
  // A guide request lets a busy worker keep running. Never interrupt to force delivery.
  const ack = await bridge.send(session, prompt, commandId, workspace, 'guide');
  if (ack.status === 'duplicate' || !ack.delivery || ack.delivery === 'queue') {
    const state = ack.status === 'duplicate' ? 'duplicate' : ack.delivery === 'queue' ? 'queued' : 'uncertain';
    report({ state, session, commandId, delivery: ack.delivery, retry: 'inspect_existing_session' });
    return 2;
  }
  report({ state: 'admitted', session, commandId, delivery: ack.delivery, reply, baselineTurn: ack.baselineTurn });
  if (reply === 'push') return 0;

  const result = await bridge.wait(session, prompt, ack.baselineTurn, waitMs, workspace);
  report(result);
  return result.state === 'completed' ? 0 : 2;
}

async function main() {
  const { values: args } = parseArgs({ options: {
    workspace: { type: 'string' }, session: { type: 'string' }, controller: { type: 'string' },
    reply: { type: 'string' }, 'return-client': { type: 'string' }, 'command-id': { type: 'string' }, 'prompt-file': { type: 'string' }, 'wait-ms': { type: 'string' },
  } });
  if (!args['prompt-file']) throw new Error('Use --prompt-file <UTF-8 file>.');
  const message = (await readFile(args['prompt-file'], 'utf8')).replace(/^\uFEFF/, '');
  process.exitCode = await dispatch({
    workspace: args.workspace, session: args.session, controller: args.controller,
    reply: args.reply, returnClient: args['return-client'], commandId: args['command-id'], message,
    waitMs: args['wait-ms'] === undefined ? undefined : Number(args['wait-ms']),
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
