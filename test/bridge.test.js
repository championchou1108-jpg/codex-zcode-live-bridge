import test from 'node:test';
import assert from 'node:assert/strict';
import { ZCodeBridge } from '../src/bridge.js';
import { matchingReply, sendExpression, sessionMessagesExpression, sessionsExpression, snapshotExpression } from '../src/zcode.js';

test('refuses a session outside the active workspace before sending', async () => {
  let calls = 0;
  const page = { evaluate: async () => { calls++; return [{ sessionId: 'sess_other' }]; } };
  const bridge = new ZCodeBridge(async fn => fn(page));
  await assert.rejects(bridge.send('sess_target', 'hello'), /not in the active ZCode workspace/);
  assert.equal(calls, 1);
});

test('uses a stable command ID and reports the native ack', async () => {
  const evaluated = [];
  const page = { evaluate: async code => {
    evaluated.push(code);
    if (evaluated.length === 1) return [{ sessionId: 'sess_target' }];
    if (evaluated.length === 2) return { meta: { taskId: 'sess_target' }, messages: [{ role: 'user', turnIndex: 3, content: 'older' }] };
    return { status: 'accepted', result: { delivery: 'startNow' } };
  } };
  const bridge = new ZCodeBridge(async fn => fn(page));
  const id = '11111111-1111-4111-8111-111111111111';
  const result = await bridge.send('sess_target', 'Please review this', id);
  assert.deepEqual(result, { sessionId: 'sess_target', commandId: id, requestedDelivery: null, delivery: 'startNow', status: 'accepted', baselineTurn: 3, message: 'Please review this' });
  assert.match(evaluated[2], /sendConversationCommandV4/);
  assert.match(evaluated[2], /Please review this/);
  assert.match(evaluated[2], /11111111-1111-4111-8111-111111111111/);
});

test('tracks the matching reply and surfaces pending approval', () => {
  const messages = [{ role: 'user', turnIndex: 4, content: 'review' }, { role: 'assistant', turnIndex: 4, content: 'done' }];
  assert.deepEqual(matchingReply({ meta: { status: 'idle' }, messages }, 'review', 3), { state: 'completed', turnIndex: 4, reply: 'done' });
  assert.deepEqual(matchingReply({ meta: { status: 'running' }, runtime: { pendingPermissions: [{}] }, messages }, 'review', 3), { state: 'needs_attention', turnIndex: 4 });
  assert.deepEqual(matchingReply({ meta: { status: 'completed' }, messages: [messages[0], { ...messages[1], content: '' }] }, 'review', 3), { state: 'running', turnIndex: 4 });
});

test('encodes message content as data inside the renderer expression', () => {
  const { code } = sendExpression('sess_target', '`; throw new Error("injected") //', '11111111-1111-4111-8111-111111111111');
  assert.match(code, /\\"injected\\"/);
  assert.match(code, /sendText/);
});

test('targets an explicit workspace without carrying the displayed workspace identity', () => {
  const path = 'F:\\example\\project';
  const sessions = sessionsExpression(path);
  const snapshot = snapshotExpression('sess_target', 1, path);
  const { code: send } = sendExpression('sess_target', 'handoff', '11111111-1111-4111-8111-111111111111', path);
  for (const code of [sessions, snapshot, send]) assert.match(code, /example/);
  assert.match(send, /!target && workspace\.workspaceIdentity/);
});

test('puts a one-shot busy delivery override in the V4 payload', () => {
  const { code } = sendExpression('sess_target', 'steer this turn', '11111111-1111-4111-8111-111111111111', undefined, 'guide');
  assert.match(code, /requestedDelivery/);
  assert.match(code, /guide/);
});

test('explicit Windows path aliases resolve to the same Host workspace key', () => {
  const alias = 'F:/example/team/../project/';
  const registered = 'F:\\example\\project';
  assert.equal(sessionsExpression(alias), sessionsExpression(registered));
  assert.equal(snapshotExpression('sess_target', 3, alias), snapshotExpression('sess_target', 3, registered));
  assert.equal(sessionMessagesExpression('sess_target', 20, alias), sessionMessagesExpression('sess_target', 20, registered));
});

test('index collision reads native transcript text without replaying or mutating the task', async () => {
  const sessionId = 'sess_target';
  const workspace = 'F:/example/project';
  const calls = [];
  const page = { evaluate: async code => {
    calls.push(code);
    if (code === sessionsExpression(workspace)) return [{ sessionId, title: 'Worker', status: 'running', mode: 'build' }];
    if (code === snapshotExpression(sessionId, 2, workspace)) throw new Error('Uncaught (in promise) Error: UNIQUE constraint failed: tasks.host_id, tasks.task_id');
    if (code === sessionMessagesExpression(sessionId, 20, workspace)) return [
      { info: { sessionId, role: 'user', synthetic: true }, parts: [{ type: 'text', text: 'hidden reminder' }] },
      { info: { sessionId: 'another_worker', role: 'assistant' }, parts: [{ type: 'text', text: 'wrong target' }] },
      { info: { sessionId, role: 'user', messageId: 'prompt' }, parts: [{ type: 'text', text: 'Check current state' }] },
      { info: { sessionId, role: 'assistant', messageId: 'reply' }, parts: [{ type: 'reasoning', text: 'internal' }, { type: 'text', text: 'Still working' }] },
    ];
    assert.fail('Unexpected Host call');
  } };
  const bridge = new ZCodeBridge(async fn => fn(page));
  const result = await bridge.read(sessionId, 2, workspace);
  assert.equal(result.readSource, 'native_messages');
  assert.equal(result.status, 'running');
  assert.equal(result.pendingPermissions, null);
  assert.deepEqual(result.messages.map(m => m.content), ['Check current state', 'Still working']);
  assert.equal(calls.length, 3);
});
