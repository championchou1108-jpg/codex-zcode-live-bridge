import { randomUUID } from 'node:crypto';
import path from 'node:path';

export function normalizeWorkspacePath(workspacePath) {
  if (!workspacePath) return workspacePath;
  const windows = /^[a-z]:[\\/]|^[\\/]{2}[^\\/]/i.test(workspacePath);
  const parser = windows ? path.win32 : path;
  const normalized = parser.normalize(workspacePath);
  const { root } = parser.parse(normalized);
  return root + normalized.slice(root.length).replace(windows ? /[\\/]+$/ : /\/+$/, '');
}

const prelude = `
function findWorkspace() {
  const roots = [];
  const seenRoots = new Set();
  for (const element of document.querySelectorAll('*')) {
    for (const key of Object.keys(element)) {
      if ((key.startsWith('__reactFiber$') || key.startsWith('__reactContainer$')) && element[key] && !seenRoots.has(element[key])) {
        seenRoots.add(element[key]);
        roots.push(element[key]);
      }
    }
  }
  let bag;
  const visited = new Set();
  function search(value, depth) {
    if (bag || !value || typeof value !== 'object' || depth > 6 || visited.has(value)) return;
    visited.add(value);
    if (Object.prototype.hasOwnProperty.call(value, 'workspaceScopedServices') && value.activeWorkspacePath) { bag = value; return; }
    let keys;
    try { keys = Object.keys(value); } catch { return; }
    if (keys.length > 200) return;
    for (const key of keys) {
      let child;
      try { child = value[key]; } catch { continue; }
      search(child, depth + 1);
      if (bag) return;
    }
  }
  function walk(fiber) {
    for (let node = fiber; node && !bag; node = node.sibling) {
      search(node.memoizedProps, 0);
      search(node.pendingProps, 0);
      if (node.child) walk(node.child);
    }
  }
  for (const root of roots) { walk(root); if (bag) break; }
  if (!bag?.activeWorkspacePath) throw new Error('No active ZCode workspace; open the intended workspace in ZCode Desktop');
  return bag;
}
function workspaceContext() {
  const bag = findWorkspace();
  const svc = bag.workspaceScopedServices;
  if (!svc?.zcodeAgentService || !svc?.zcodeSessionService || !svc?.zcodeTaskService) {
    throw new Error('ZCode desktop chat services changed or are unavailable');
  }
  const workspace = { workspacePath: bag.activeWorkspacePath };
  if (bag.workspaceIdentity) workspace.workspaceIdentity = bag.workspaceIdentity;
  if (bag.workspaceRemoteSessionId) workspace.remoteSessionId = bag.workspaceRemoteSessionId;
  return { svc, workspace };
}
function clientId() {
  const id = localStorage.getItem('zcode-v4-client-id:v1');
  if (!id) throw new Error('ZCode desktop V4 client ID unavailable');
  return id;
}
`;

export function expression(body) {
  return `${prelude}\n(async () => { const { svc, workspace } = workspaceContext(); ${body} })()`;
}

export function workspaceExpression() {
  return expression('return { workspace, clientId: clientId() };');
}

export function sessionsExpression(workspacePath) {
  return expression(`
    const target = ${JSON.stringify(normalizeWorkspacePath(workspacePath) ?? null)};
    const args = { ...(target ? { workspacePath: target } : workspace), includeArchived: false, limit: 100 };
    return await svc.zcodeSessionService.listSessions(args);
  `);
}

export function snapshotExpression(sessionId, messageLimit = 40, workspacePath) {
  return expression(`
    const target = ${JSON.stringify(normalizeWorkspacePath(workspacePath) ?? null)};
    return await svc.zcodeTaskService.getTaskSnapshot({
      taskId: ${JSON.stringify(sessionId)}, ...(target ? { workspacePath: target } : workspace), messageLimit: ${messageLimit}
    });
  `);
}

export function sessionMessagesExpression(sessionId, limit, workspacePath) {
  return expression(`
    const target = ${JSON.stringify(normalizeWorkspacePath(workspacePath) ?? null)};
    return await svc.zcodeAgentService.readSessionMessages({
      sessionId: ${JSON.stringify(sessionId)}, ...(target ? { workspacePath: target } : workspace),
      limit: ${limit}, direction: 'backward'
    });
  `);
}

export function sendExpression(sessionId, message, commandId = randomUUID(), workspacePath, requestedDelivery) {
  const envelope = {
    commandId,
    sessionId,
    type: 'sendText',
    payload: { text: message, ...(requestedDelivery ? { requestedDelivery } : {}) },
    issuedAt: Date.now(),
  };
  return {
    commandId,
    code: expression(`
      const envelope = ${JSON.stringify(envelope)};
      const target = ${JSON.stringify(normalizeWorkspacePath(workspacePath) ?? null)};
      envelope.clientId = clientId();
      return await svc.zcodeAgentService.sendConversationCommandV4({
        workspacePath: target || workspace.workspacePath,
        ...(!target && workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
        envelope
      });
    `),
  };
}

export function publicSnapshot(snapshot) {
  return {
    sessionId: snapshot?.meta?.taskId,
    title: snapshot?.meta?.title,
    status: snapshot?.meta?.status,
    mode: snapshot?.meta?.mode,
    pendingPermissions: snapshot?.runtime?.pendingPermissions?.length ?? 0,
    messages: (snapshot?.messages ?? []).map(m => ({
      id: m.id,
      role: m.role,
      turnIndex: m.turnIndex,
      content: m.content || (m.parts ?? []).filter(p => p.type === 'content').map(p => p.content).join(''),
      timestamp: m.timestamp,
    })),
  };
}

export function publicSessionMessages(session, rawMessages, messageLimit) {
  if (!Array.isArray(rawMessages)) throw new Error('ZCode native messages have an unexpected shape');
  const messages = rawMessages.flatMap(({ info, parts = [] }) => {
    if (!info || info.sessionId !== session.sessionId || !['user', 'assistant'].includes(info.role) ||
        info.synthetic || info.visibility === 'model-only' || info.semantics?.uiVisibility === 'hidden') return [];
    const content = parts.filter(p => p.type === 'text' && !p.synthetic && p.visibility !== 'model-only')
      .map(p => p.text ?? '').join('');
    if (!content) return [];
    return [{ id: info.messageId, role: info.role, turnIndex: info.turnIndex ?? null, content, timestamp: info.time?.created }];
  });
  return { ...session, readSource: 'native_messages', pendingPermissions: null, messages: messageLimit === 0 ? [] : messages.slice(-messageLimit) };
}

export function matchingReply(snapshot, message, baselineTurn) {
  const messages = snapshot.messages ?? [];
  if (snapshot.meta?.status === 'error') return { state: 'error' };
  const sent = messages.find(m => m.role === 'user' && m.turnIndex > baselineTurn && m.content?.trim() === message.trim());
  if (!sent) return { state: 'waiting_for_message' };
  const answer = messages.find(m => m.role === 'assistant' && m.turnIndex === sent.turnIndex);
  if (snapshot.runtime?.pendingPermissions?.length) return { state: 'needs_attention', turnIndex: sent.turnIndex };
  if ((snapshot.meta?.status === 'running' || snapshot.meta?.status === 'paused') && !answer) {
    return { state: 'running', turnIndex: sent.turnIndex };
  }
  const reply = answer?.content || (answer?.parts ?? []).filter(p => p.type === 'content').map(p => p.content).join('');
  if (reply?.trim() && snapshot.meta?.status !== 'running' && snapshot.meta?.status !== 'paused') {
    return { state: 'completed', turnIndex: sent.turnIndex, reply };
  }
  return { state: snapshot.runtime?.pendingPermissions?.length ? 'needs_attention' : 'running', turnIndex: sent.turnIndex };
}
