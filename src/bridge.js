import { randomUUID } from 'node:crypto';
import { withZcodePage } from './cdp.js';
import {
  matchingReply,
  normalizeWorkspacePath,
  publicSessionMessages,
  publicSnapshot,
  sendExpression,
  sessionMessagesExpression,
  sessionsExpression,
  snapshotExpression,
  workspaceExpression,
} from './zcode.js';

export class ZCodeBridge {
  constructor(withPage = withZcodePage) { this.withPage = withPage; }

  async status() {
    return this.withPage(async page => ({ connected: true, ...(await page.evaluate(workspaceExpression())) }));
  }

  async sessions(workspacePath) {
    return this.withPage(async page => {
      const sessions = await page.evaluate(sessionsExpression(workspacePath));
      if (!Array.isArray(sessions)) throw new Error('ZCode session list has an unexpected shape');
      return sessions.map(({ sessionId, title, status, mode, updatedAt }) => ({ sessionId, title, status, mode, updatedAt }));
    });
  }

  async read(sessionId, messageLimit = 40, workspacePath) {
    if (!Number.isSafeInteger(messageLimit) || messageLimit < 0) throw new Error('messageLimit must be a nonnegative integer');
    return this.withPage(async page => {
      const session = await this.requireSession(page, sessionId, workspacePath);
      try {
        return publicSnapshot(await page.evaluate(snapshotExpression(sessionId, messageLimit, workspacePath)));
      } catch (error) {
        if (!String(error.message).includes('UNIQUE constraint failed: tasks.host_id, tasks.task_id')) throw error;
        // Snapshot loading may synchronize the task index. Read the transcript directly on this collision.
        if (messageLimit === 0) return publicSessionMessages(session, [], 0);
        const limit = Math.min(100, Math.max(20, messageLimit * 5));
        const raw = await page.evaluate(sessionMessagesExpression(sessionId, limit, workspacePath));
        return publicSessionMessages(session, raw, messageLimit);
      }
    });
  }

  async send(sessionId, message, commandId = randomUUID(), workspacePath, requestedDelivery) {
    if (!sessionId || !message?.trim()) throw new Error('Exact sessionId and non-empty message are required');
    if (!/^[0-9a-f-]{36}$/i.test(commandId)) throw new Error('commandId must be a UUID');
    if (requestedDelivery && !['guide', 'startNow', 'queue'].includes(requestedDelivery)) throw new Error('requestedDelivery must be guide, startNow, or queue');
    return this.withPage(async page => {
      await this.requireSession(page, sessionId, workspacePath);
      const before = publicSnapshot(await page.evaluate(snapshotExpression(sessionId, 100, workspacePath)));
      const baselineTurn = Math.max(-1, ...before.messages.map(m => Number(m.turnIndex)).filter(Number.isFinite));
      const { code } = sendExpression(sessionId, message, commandId, workspacePath, requestedDelivery);
      const ack = await page.evaluate(code);
      if (ack?.status !== 'accepted' && ack?.status !== 'duplicate') {
        throw new Error(`ZCode rejected message: ${ack?.status ?? 'unknown'} ${ack?.reasonCode ?? ''} ${ack?.message ?? ''}`.trim());
      }
      return { sessionId, commandId, requestedDelivery: requestedDelivery ?? null, delivery: ack.result?.delivery ?? null, status: ack.status, baselineTurn, message };
    });
  }

  async wait(sessionId, message, baselineTurn, timeoutMs = 20_000, workspacePath) {
    if (!Number.isInteger(baselineTurn) || baselineTurn < -1) throw new Error('Invalid baselineTurn');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 25_000) throw new Error('timeoutMs must be 0–25000');
    return this.withPage(async page => {
      await this.requireSession(page, sessionId, workspacePath);
      const deadline = Date.now() + timeoutMs;
      do {
        const snapshot = await page.evaluate(snapshotExpression(sessionId, 100, workspacePath));
        const result = matchingReply(snapshot, message, baselineTurn);
        if (result.state === 'completed' || result.state === 'needs_attention' || result.state === 'error') {
          return { sessionId, ...result };
        }
        if (Date.now() >= deadline) return { sessionId, ...result };
        await new Promise(resolve => setTimeout(resolve, 1000));
      } while (true);
    });
  }

  async requireSession(page, sessionId, workspacePath) {
    workspacePath = normalizeWorkspacePath(workspacePath);
    const sessions = await page.evaluate(sessionsExpression(workspacePath));
    const session = Array.isArray(sessions) ? sessions.find(item => item.sessionId === sessionId) : undefined;
    if (session) {
      const { title, status, mode, updatedAt } = session;
      return { sessionId, title, status, mode, updatedAt };
    }
    // A newly created V4 session is readable before its first prompt but is not yet indexed.
    if (workspacePath) {
      const draft = await page.evaluate(snapshotExpression(sessionId, 0, workspacePath));
      if (draft?.meta?.taskId === sessionId && normalizeWorkspacePath(draft.meta.workspacePath) === workspacePath) {
        const { title, status, mode, updatedAt } = draft.meta;
        return { sessionId, title, status, mode, updatedAt };
      }
    }
    throw new Error(workspacePath
      ? `Session ${sessionId} is not in ZCode workspace ${workspacePath}.`
      : `Session ${sessionId} is not in the active ZCode workspace. Open its workspace in ZCode and call zcode_sessions again.`);
  }
}
