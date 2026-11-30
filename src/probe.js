import { ZCodeBridge } from './bridge.js';

const bridge = new ZCodeBridge();
try {
  const status = await bridge.status();
  const sessions = await bridge.sessions();
  process.stdout.write(`${JSON.stringify({ status, sessions }, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
