import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssigner } from '../lib/assign.mjs';

const ID = '6971910fa2422a899e66d850';

test('assign: changes only the assignee through the token', async () => {
  const calls = [];
  const a = createAssigner({ client: { callTool: async (n, args) => calls.push([n, args]) }, userId: ID });
  assert.deepEqual(await a.assign('SBCB2BBS-1'), { state: 'assigned', via: 'token' });
  assert.deepEqual(calls, [['update_task', { task: 'SBCB2BBS-1', assignee_id: ID }]]);
});

test('assign: refuses without a user id or with a bad key, reports failures', async () => {
  assert.equal(createAssigner({ client: {}, userId: '' }).enabled, false);
  await assert.rejects(createAssigner({ client: {}, userId: '' }).assign('SBCB2BBS-1'), /BOSS_USER_ID/);
  const a = createAssigner({ client: { callTool: async () => { throw new Error('Tool not permitted'); } }, userId: ID });
  await assert.rejects(a.assign('bad key'), /không hợp lệ/);
  await assert.rejects(a.assign('SBCB2BBS-3'), /Tool not permitted/); // token only: no other way to try
});
