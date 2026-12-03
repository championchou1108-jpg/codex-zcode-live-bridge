import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { dispatch } from '../src/dispatch.js';

const request = {
  workspace: path.resolve('example-workspace'), session: 'sess_11111111-1111-4111-8111-111111111111',
  controller: '22222222-2222-4222-8222-222222222222', message: 'Test receipt',
};

test('the worker never receives a task when the fixed return route cannot be verified', async () => {
  const bridge = { sessions: async () => [{ sessionId: request.session }], send: async () => assert.fail('Worker was contacted') };
  await assert.rejects(dispatch(request, {
    bridge, verifyReturn: async () => { throw new Error('unavailable'); },
  }), /unavailable/);
});

test('a session missing from the explicit workspace never reaches the send or route checks', async () => {
  await assert.rejects(dispatch(request, {
    bridge: { sessions: async workspace => { assert.equal(workspace, request.workspace); return []; }, send: async () => assert.fail('Worker was contacted') },
    verifyReturn: async () => assert.fail('No route should be checked for an unknown worker'),
  }), /not listed/);
});

test('a busy worker accepting into its queue is surfaced once and is not reported as delivered', async () => {
  const reports = [];
  let sendCalls = 0;
  const result = await dispatch(request, {
    bridge: {
      sessions: async () => [{ sessionId: request.session }],
      send: async (_session, text, _command, _workspace, requested) => {
        sendCalls++;
        assert.match(text, new RegExp(`--expect-thread=${request.controller}`));
        assert.equal(requested, 'guide');
        return { status: 'accepted', delivery: 'queue' };
      },
      wait: async () => assert.fail('Queued input cannot be read as an immediate reply'),
    },
    verifyReturn: async () => {}, report: row => reports.push(row),
  });
  assert.equal(sendCalls, 1);
  assert.equal(result, 2);
  assert.equal(reports.at(-1).state, 'queued');
  assert.equal(reports[0].commandId, reports.at(-1).commandId);
});

test('inline reading gives the same initiating chat a result without a return route', async () => {
  let sent;
  const result = await dispatch({ ...request, reply: 'inline', controller: undefined }, {
    bridge: {
      sessions: async () => [{ sessionId: request.session }],
      send: async (_id, message) => { sent = message; return { status: 'accepted', delivery: 'startNow', baselineTurn: 7 }; },
      wait: async (session, message, baseline, _timeout, workspace) => {
        assert.deepEqual([session, message, baseline, workspace], [request.session, sent, 7, request.workspace]);
        return { state: 'completed' };
      },
    },
    verifyReturn: async () => assert.fail('Inline replies must not use an external route'), report: () => {},
  });
  assert.equal(result, 0);
});

test('a scoped receiver check and the worker instruction use the same client', async () => {
  const returnClient = path.resolve('isolated-relay', 'src', 'codex_push_route.js');
  let checked;
  const result = await dispatch({ ...request, returnClient }, {
    verifyReturn: async (session, controller, client) => { checked = { session, controller, client }; },
    bridge: {
      sessions: async () => [{ sessionId: request.session }],
      send: async (_session, text) => {
        assert.deepEqual(checked, { session: request.session, controller: request.controller, client: returnClient });
        assert.ok(text.includes(`"${returnClient}"`));
        return { status: 'accepted', delivery: 'startNow', baselineTurn: 1 };
      },
    },
    report: () => {},
  });
  assert.equal(result, 0);
});
