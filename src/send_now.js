import { randomUUID } from 'node:crypto';
import { ZCodeBridge } from './bridge.js';

const [sessionId, workspacePath, suppliedCommandId] = process.argv.slice(2);
if (!/^sess_[0-9a-f-]{36}$/i.test(sessionId ?? '') || !workspacePath) {
  throw new Error('Usage: send_now.js <exact ZCode sess_ UUID> <workspacePath> [stable command UUID]; message text comes from stdin');
}

let message = '';
for await (const chunk of process.stdin) message += chunk;
if (!message.trim()) throw new Error('Message is empty');

const commandId = suppliedCommandId ?? randomUUID();
const result = await new ZCodeBridge().send(sessionId, message.trimEnd(), commandId, workspacePath, 'startNow');
process.stdout.write(`${JSON.stringify({
  sessionId: result.sessionId,
  commandId: result.commandId,
  requestedDelivery: result.requestedDelivery,
  delivery: result.delivery,
  status: result.status,
  baselineTurn: result.baselineTurn,
})}\n`);
if (result.delivery !== 'startNow') process.exitCode = 2;
