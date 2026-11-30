import { ZCodeBridge } from './bridge.js';
import { withZcodePage } from './cdp.js';
import { snapshotExpression } from './zcode.js';

const bridge = new ZCodeBridge();
const [action, sessionId, extra, timeout, workspacePath, delivery] = process.argv.slice(2);

async function stdinText() {
  let value = '';
  for await (const chunk of process.stdin) value += chunk;
  return value.trimEnd();
}

try {
  let result;
  switch (action) {
    case 'status': result = await bridge.status(); break;
    case 'sessions': result = await bridge.sessions(sessionId); break;
    case 'models': {
      const workspace = sessionId;
      if (!workspace) throw new Error('models requires an exact workspace path');
      const sessions = await bridge.sessions(workspace);
      if (!sessions.length) throw new Error('No reference session in this workspace to inspect model options');
      const snapshot = await withZcodePage(page => page.evaluate(snapshotExpression(sessions[0].sessionId, 0, workspace)));
      result = (snapshot?.configOptions?.find(option => option.id === 'model')?.options ?? []).map(option => ({ providerId: option.modelProviderId, providerName: option.modelProviderName, modelId: option.value?.slice(`${option.modelProviderId}/`.length), thoughtLevels: option.modelThoughtLevels }));
      break;
    }
    case 'read': result = await bridge.read(sessionId, extra ? Number(extra) : 40, timeout); break;
    case 'send': result = await bridge.send(sessionId, await stdinText(), extra || undefined, timeout, workspacePath); break;
    case 'wait': result = await bridge.wait(sessionId, await stdinText(), Number(extra), timeout ? Number(timeout) : 20_000, workspacePath); break;
    default: throw new Error('Usage: cli.js status|sessions [workspacePath]|models <workspacePath>|read <sessionId> [limit] [workspacePath]|send <sessionId> [commandId] [workspacePath] [guide|startNow|queue]|wait <sessionId> <baselineTurn> [timeoutMs] [workspacePath]; send and wait read the exact message from stdin');
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
