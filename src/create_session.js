import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ZCodeBridge } from './bridge.js';
import { withZcodePage } from './cdp.js';
import { expression, snapshotExpression } from './zcode.js';

const { values } = parseArgs({
  options: {
    workspace: { type: 'string' },
    provider: { type: 'string' },
    model: { type: 'string' },
    thought: { type: 'string' },
    mode: { type: 'string' },
    title: { type: 'string' },
    'prompt-file': { type: 'string' },
  },
  strict: true,
});

function output(phase, details) {
  process.stdout.write(`${JSON.stringify({ phase, ...details })}\n`);
}

try {
  const workspacePath = values.workspace;
  const providerId = values.provider;
  const modelId = values.model;
  const reasoningLevel = values.thought ?? 'high';
  const mode = values.mode ?? 'yolo';
  const title = values.title;
  const promptFile = values['prompt-file'];
  if (!workspacePath || !path.isAbsolute(workspacePath) || !providerId || !modelId || !title || !promptFile) {
    throw new Error('Usage: create_session.js --workspace <absolute ZCode project path> --provider <provider ID> --model <model ID> --thought low|high|max --mode build|guarded|plan|yolo --title <title> --prompt-file <UTF-8 file>');
  }
  if (!['low', 'high', 'max'].includes(reasoningLevel) || !['build', 'guarded', 'plan', 'yolo'].includes(mode)) {
    throw new Error('Invalid thought or mode');
  }
  if (!(await stat(workspacePath)).isDirectory()) throw new Error('Workspace path is not a directory');
  const prompt = (await readFile(promptFile, 'utf8')).trim();
  if (!prompt) throw new Error('Prompt file is empty');

  const bridge = new ZCodeBridge();
  const sessions = await bridge.sessions(workspacePath);
  if (sessions.length) {
    const snapshot = await withZcodePage(page => page.evaluate(snapshotExpression(sessions[0].sessionId, 0, workspacePath)));
    const selected = snapshot?.configOptions?.find(option => option.id === 'model')?.options?.find(option => option.modelProviderId === providerId && option.value === `${providerId}/${modelId}`);
    if (!selected) throw new Error(`Model ${providerId}/${modelId} is not in this workspace's current model picker`);
    if (!selected.modelThoughtLevels?.includes(reasoningLevel)) throw new Error(`Thought level ${reasoningLevel} is not offered for ${providerId}/${modelId}`);
  }

  const args = { workspacePath, mode, modelSelection: { providerId, modelId, options: { reasoningLevel } }, v4Create: true };
  const created = await withZcodePage(page => page.evaluate(expression(`return await svc.zcodeTaskService.createTask(${JSON.stringify(args)});`)));
  const sessionId = created?.taskId;
  if (!/^sess_[0-9a-f-]{36}$/i.test(sessionId ?? '') || created.workspacePath !== workspacePath) {
    throw new Error('ZCode createTask did not return a session in the requested workspace');
  }
  output('created', { sessionId, workspacePath, model: `${providerId}/${modelId}`, thought: reasoningLevel, mode });

  const commandId = randomUUID();
  const ack = await bridge.send(sessionId, prompt, commandId, workspacePath);
  output('first_prompt', { sessionId, commandId, status: ack.status, delivery: ack.delivery });

  const renamed = await withZcodePage(page => page.evaluate(expression(`return await svc.zcodeTaskService.renameTask(${JSON.stringify({ taskId: sessionId, workspacePath, title })});`)));
  output('ready', { sessionId, title: renamed?.title, workspacePath });

  const verified = await withZcodePage(page => page.evaluate(expression(`
    const target = { workspacePath: ${JSON.stringify(workspacePath)}, sessionId: ${JSON.stringify(sessionId)} };
    const native = await svc.zcodeAgentService.readSession(target);
    const task = await svc.zcodeTaskService.getTaskSnapshot({ taskId: target.sessionId, workspacePath: target.workspacePath, messageLimit: 0 });
    return {
      sessionId: native.session?.sessionId,
      workspacePath: native.session?.workspace?.workspacePath,
      nativeMode: native.session?.mode,
      permissionMode: native.settings?.permission?.mode,
      configMode: task.configOptions?.find(option => option.id === 'mode')?.currentValue
    };
  `)));
  output('verified', verified);
  if (mode === 'yolo' && (verified.sessionId !== sessionId || verified.workspacePath !== workspacePath || verified.nativeMode !== 'yolo' || verified.permissionMode !== 'yolo' || verified.configMode !== 'yolo')) {
    throw new Error(`Full access was not verified for new session ${sessionId}`);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
