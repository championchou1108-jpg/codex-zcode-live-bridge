import readline from 'node:readline';
import path from 'node:path';
import { ZCodeBridge } from './bridge.js';

const bridge = new ZCodeBridge();
const workspacePath = { type: 'string', description: 'Absolute path of the target ZCode project. Set it explicitly to dispatch to that project, regardless of the active draft or tab.' };
const tools = [
  { name: 'zcode_status', description: 'Read the active ZCode Desktop workspace through its existing renderer. Sends no message.', inputSchema: { type: 'object', properties: {} } },
  { name: 'zcode_sessions', description: 'List exact native ZCode conversation IDs in the specified workspace, or in the active workspace if omitted. Sends no message.', inputSchema: { type: 'object', properties: { workspacePath } } },
  { name: 'zcode_read', description: 'Read the specified existing ZCode Desktop conversation and its recent visible messages.', inputSchema: { type: 'object', properties: { workspacePath, sessionId: { type: 'string' }, messageLimit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['sessionId'] } },
  { name: 'zcode_send', description: 'Send a message into an exact existing ZCode Desktop conversation. For a busy conversation, guide can queue; inspect actual delivery. startNow interrupts the current turn and starts a new one. Never guess a session ID.', inputSchema: { type: 'object', properties: { workspacePath, sessionId: { type: 'string' }, message: { type: 'string' }, commandId: { type: 'string', description: 'Optional stable UUID to reuse if an uncertain request is retried.' }, requestedDelivery: { type: 'string', enum: ['guide', 'startNow', 'queue'] } }, required: ['sessionId', 'message'] } },
  { name: 'zcode_wait', description: 'Wait up to 25 seconds for a reply to a previous zcode_send. Pass the same workspacePath, sessionId, message, and baselineTurn; repeat as needed. A needs_attention result means the human should use ZCode Desktop.', inputSchema: { type: 'object', properties: { workspacePath, sessionId: { type: 'string' }, message: { type: 'string' }, baselineTurn: { type: 'integer' }, timeoutMs: { type: 'integer', minimum: 0, maximum: 25000 } }, required: ['sessionId', 'message', 'baselineTurn'] } },
];

async function invoke(name, args) {
  const target = args.workspacePath;
  if (target !== undefined && (typeof target !== 'string' || !path.isAbsolute(target))) {
    throw new Error('workspacePath must be an absolute project path');
  }
  const workspace = target === undefined ? undefined : path.normalize(target);
  switch (name) {
    case 'zcode_status': return bridge.status();
    case 'zcode_sessions': return bridge.sessions(workspace);
    case 'zcode_read': return bridge.read(args.sessionId, args.messageLimit ?? 40, workspace);
    case 'zcode_send': return bridge.send(args.sessionId, args.message, args.commandId, workspace, args.requestedDelivery);
    case 'zcode_wait': return bridge.wait(args.sessionId, args.message, args.baselineTurn, args.timeoutMs ?? 20000, workspace);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

function write(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (!request || request.id === undefined) continue;
  const id = request.id;
  try {
    let result;
    switch (request.method) {
      case 'initialize':
        result = { protocolVersion: request.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'codex-zcode-live-mcp', version: '0.1.0' } };
        break;
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools }; break;
      case 'tools/call': {
        const value = await invoke(request.params?.name, request.params?.arguments ?? {});
        result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
        break;
      }
      default: throw new Error(`Unsupported MCP method: ${request.method}`);
    }
    write({ jsonrpc: '2.0', id, result });
  } catch (error) {
    if (request.method === 'tools/call') {
      write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: error.message }], isError: true } });
    } else {
      write({ jsonrpc: '2.0', id, error: { code: -32601, message: error.message } });
    }
  }
}
