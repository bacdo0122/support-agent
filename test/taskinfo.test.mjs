import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTask, parseCustomer, lastTouches, fromHistory, createTaskInfo } from '../lib/taskinfo.mjs';

const DESC = '<p>Partner: <a href="https://dev.shopify.com/dashboard/129020007/stores?store_type=collaborations&amp;search_term=trafficuk.myshopify.com">link</a></p>'
  + '<p>Crisp: https://app.crisp.chat/website/9f64b5a9-1a02-4190-93b8-8ef56b19f740/inbox/session_c5a0c932-4192-4d22-b461-150ff27ce3e2/</p><p>other: http://foo.myshopify.com</p>';

test('parseTask: shop from the Partner link, Crisp link, logged minutes', () => {
  const t = parseTask({ description: DESC, totalLoggedTime: 120, reopen: 1, createdAt: 'c', updatedAt: 'u' });
  assert.equal(t.shop, 'trafficuk.myshopify.com');
  assert.match(t.partnerUrl, /store_type=collaborations&search_term=trafficuk/);
  assert.match(t.crispUrl, /session_c5a0c932/);
  assert.equal(t.logged, 120);
  assert.equal(t.reopen, 1);
  assert.equal(parseTask({ description: 'shop abc-1.myshopify.com here' }).shop, 'abc-1.myshopify.com');
  assert.equal(parseTask({ description: 'nothing' }).shop, null);
});

test('parseCustomer: plans, CS, earlier tasks without this one', () => {
  const c = parseCustomer({ _id: 'x', name: 'Traffic', country: 'GB', shopifyPlanDisplayName: 'Basic', assignee: { name: 'Seb' },
    apps: [{ appHandle: 'bss-b2b-solution', planName: 'Platinum', installStatus: 'installed', subscriptionStatus: 'active' }, { appHandle: 'bss-b2b-lock', installStatus: 'uninstalled' }] },
  [{ name: 'K-1', status: 'Todo' }, { name: 'K-2', status: 'Resolved' }, { name: 'K-3', status: 'CS Review' }], 'K-1');
  assert.deepEqual(c.apps.map((a) => [a.app, a.installed, a.active]), [['Solution', true, true], ['Lock', false, false]]);
  assert.equal(c.cs, 'Seb');
  assert.deepEqual([c.tasks.total, c.tasks.open], [2, 1]);
});

test('lastTouches and fromHistory', () => {
  const log = [
    '{"ts": "2026-11-19T11:00:00+0700", "tool": "x", "input": {"task_id": "K-1"}}',
    '{"ts": "2026-11-19T12:00:00+0700", "tool": "x", "input": {"task_id": "SBCB2BBS-1"}}',
    '{"ts": "2026-11-19T13:00:00+0700", "tool": "x", "input": {"task_id": "SBCB2BBS-1 SBCB2BBS-2"}}',
  ].join('\n');
  const m = lastTouches(log, ['SBCB2BBS-1', 'SBCB2BBS-2', 'SBCB2BBS-3']);
  assert.equal(new Date(m.get('SBCB2BBS-1')).toISOString(), '2026-11-19T06:00:00.000Z');
  assert.ok(m.has('SBCB2BBS-2') && !m.has('SBCB2BBS-3'));
  const { touch, since } = fromHistory([
    { at: '2026-11-18T01:00:00Z', key: 'A', kind: 'boss', text: 'Vào pool của bạn · Todo · High · hạn x' },
    { at: '2026-11-18T05:00:00Z', key: 'A', kind: 'boss', text: 'Status Todo → In Progress' },
    { at: '2026-11-18T06:00:00Z', key: 'A', kind: 'office', mark: 'comment', text: 'Comment: đã đăng comment' },
    { at: '2026-11-18T07:00:00Z', key: 'B', kind: 'boss', status: 'Todo', text: 'Status CS Review → Todo, vào pool' },
  ]);
  assert.deepEqual(since.get('A').status, 'In Progress');
  assert.equal(new Date(since.get('A').at).toISOString(), '2026-11-18T05:00:00.000Z');
  assert.equal(since.get('B').status, 'Todo');
  assert.equal(new Date(touch.get('A')).toISOString(), '2026-11-18T06:00:00.000Z');
});

test('createTaskInfo: reads each task once, each shop once, again when BOSS says it changed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'info-'));
  await writeFile(join(dir, 'actions.jsonl'), '{"ts": "2026-11-19T10:00:00+0700", "input": "SBCB2BBS-1"}\n');
  const calls = [];
  const client = {
    async callTool(name, args) {
      calls.push(name);
      if (name === 'read_task') return { description: DESC, totalLoggedTime: 30, updatedAt: 'u1' };
      if (name === 'read_customer') return { _id: 'c1', name: 'Traffic', apps: [] };
      if (name === 'read_customer_tasks') return { items: [{ name: 'SBCB2BBS-9', status: 'Resolved', title: 'old' }] };
      throw new Error(name);
    },
  };
  let view = null;
  const info = createTaskInfo({ client, path: join(dir, 'taskinfo.json'), actionsFile: join(dir, 'actions.jsonl'), onChange: (v) => (view = v) });
  info.want([{ key: 'SBCB2BBS-1', updatedAt: 'u1' }]);
  await info.refresh();
  for (let i = 0; i < 50 && !view; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(view['SBCB2BBS-1'].shop, 'trafficuk.myshopify.com');
  assert.equal(view['SBCB2BBS-1'].customer.tasks.total, 1);
  assert.equal(view['SBCB2BBS-1'].touched, '2026-11-19T03:00:00.000Z');
  const n = calls.length;
  await info.refresh();
  assert.equal(calls.length, n, 'nothing changed: no new call');
  info.want([{ key: 'SBCB2BBS-1', updatedAt: 'u2' }]);
  await new Promise((r) => setTimeout(r, 20));
  await info.refresh();
  assert.ok(calls.filter((c) => c === 'read_task').length >= 2, 'changed on BOSS: read again');
  assert.equal(calls.filter((c) => c === 'read_customer').length, 1, 'shop kept 6 h');
});
