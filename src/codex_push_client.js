const [portText, token, zcodeSessionId, ...rest] = process.argv.slice(2);
if (rest[0]?.startsWith('--to=') && rest[0] !== '--to=acceptance') throw new Error('Unknown destination');
const destination = rest[0] === '--to=acceptance' ? 'acceptance' : 'controller';
const messageArgs = destination === 'acceptance' ? rest.slice(1) : rest;
const port = Number(portText);
let message = messageArgs.join(' ');
if (!message) {
  for await (const chunk of process.stdin) {
    message += chunk;
    if (message.length > 10_000) throw new Error('Message is too large');
  }
  message = message.trimEnd();
}
if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/i.test(token ?? '') || !/^sess_[0-9a-f-]{36}$/i.test(zcodeSessionId ?? '') || !message.trim() || message.length > 10_000) {
  throw new Error('Invalid one-time push arguments');
}
const response = await fetch(`http://127.0.0.1:${port}/deliver`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token, zcodeSessionId, destination, message }),
  signal: AbortSignal.timeout(15_000),
});
process.stdout.write(`${response.status} ${await response.text()}\n`);
if (!response.ok) process.exitCode = 1;
