import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistory, diffPool, actionsFor } from '../lib/history.mjs';
import { createPoller } from '../lib/poller.mjs';

const t = (key, o = {}) => ({ key, title: key, status: 'Todo', priority: 'Medium', app: 'Solution', due: '2026-11-20', ...o });

test('diffPool: new, status, priority, due, left', () => {
  const prev = new Map([['A', t('A')], ['B', t('B')]]);
  const next = new Map([['A', t('A', { status: 'In Progress', priority: 'High', due: '2026-11-21' })], ['C', t('C')]]);
  const texts = diffPool(prev, next).map((c) => `${c.key} ${c.text}`);
  assert.ok(texts.some((x) => x.startsWith('A Status Todo → In Progress')));
  assert.ok(texts.some((x) => x.startsWith('A Priority Medium → High')));
  assert.ok(texts.some((x) => x.startsWith('A Hạn 2026-11-20 → 2026-11-21')));
  assert.ok(texts.some((x) => x.startsWith('C Vào pool')));
  assert.ok(texts.some((x) => x.startsWith('B Rời pool')));
  assert.equal(diffPool(next, next).length, 0);
  const known = new Map([['C', 'CS Review'], ['B', 'CS Review']]);
  const t2 = diffPool(prev, next, known).map((c) => `${c.key} ${c.text}`);
  assert.ok(t2.some((x) => x.startsWith('C Status CS Review → Todo, vào pool')));
  assert.ok(t2.some((x) => x.startsWith('B Status Todo → CS Review (rời pool')));
});

test('history: office moves written once per change, kept across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hist-'));
  let h = createHistory({ dir });
  const it = { key: 'K-1', state: 'analyzing', office: [{ name: 'Lễ tân', state: 'running', model: 'haiku' }], updatedAt: '2026-11-19T01:00:00.000Z' };
  await h.track([it]);
  await h.track([it]); // nothing changed
  let ev = await h.forKey('K-1');
  assert.deepEqual(ev.map((e) => e.text), ['Bắt đầu phân tích', 'Lễ tân bắt đầu làm (haiku)']);
  assert.equal(ev[0].at, '2026-11-19T01:00:00.000Z', 'first sight is dated when the task last changed');

  h = createHistory({ dir }); // restart: last marks come back from the task's timeline
  await h.track([it]);
  assert.equal((await h.forKey('K-1')).length, 2);
  await h.track([{ ...it, state: 'review', office: [{ name: 'Lễ tân', state: 'done' }], comment: { state: 'posted' }, devhub: { state: 'live', version: 13 } }]);
  ev = await h.forKey('K-1');
  assert.deepEqual(ev.slice(2).map((e) => e.text), ['Chờ bạn duyệt', 'Comment: đã đăng comment', 'DevHub: code DevHub chạy trên store, hết lỗi (version 13)']);
  // one file per task: data/tasks/K-1/timeline.jsonl
  assert.ok((await readFile(join(dir, 'K-1', 'timeline.jsonl'), 'utf8')).split('\n').filter(Boolean).every((l) => JSON.parse(l).key === 'K-1'));
});

test('actionsFor: only writes naming the task', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'act-'));
  const file = join(dir, 'actions.jsonl');
  await writeFile(file, [
    { ts: '2026-11-19T11:17:42+0700', session: 's', tool: 'mcp__claude_ai_BOSS-SBC__add_task_comment', input: { task_name: 'K-1' } },
    { ts: '2026-11-19T11:18:00+0700', session: 's', tool: 'mcp__claude_ai_BOSS-SBC__read_task', input: { task_id: 'K-1' } },
    { ts: '2026-11-19T04:20:00.000Z', session: 'support-agent', tool: 'devhub:save', input: { key: 'K-1', version: 4 } },
    { ts: '2026-11-19T11:19:00+0700', session: 's', tool: 'mcp__boss__update_task', input: { task_id: 'K-2' } },
  ].map((x) => JSON.stringify(x)).join('\n'));
  const ev = await actionsFor(file, 'K-1');
  assert.deepEqual(ev.map((e) => e.text), ['Claude CLI: add_task_comment', 'App: devhub:save']);
  assert.equal(ev[0].at, '2026-11-19T04:17:42.000Z');
});

test('poller: pool = your Todo + In Progress, changes reported', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pool-'));
  let pool = { Todo: [{ name: 'K-1', title: 'a', status: 'Todo', priority: 'High' }], 'In Progress': [{ name: 'K-2', title: 'b', status: 'In Progress', priority: 'Low' }] };
  const calls = [];
  const client = {
    async listAll(name, args) {
      calls.push([name, args]);
      if (name === 'search_tasks' && args.assignee && args.status) return { items: pool[args.status] ?? [], cut: false };
      return { items: [], cut: false };
    },
  };
  const changes = [];
  const p = createPoller({ client, bus: { post() {} }, statePath: join(dir, 'state.json'), assignee: 'me@x', onPoolChange: (c) => changes.push(...c) });
  await p.poll();
  assert.deepEqual(p.boss.pool.map((x) => x.key).sort(), ['K-1', 'K-2']);
  assert.ok(calls.some(([n, a]) => n === 'search_tasks' && a.assignee === 'me@x' && a.status === 'In Progress' && !a.updated_from));
  assert.equal(changes.length, 2);
  pool = { Todo: [], 'In Progress': [{ name: 'K-1', title: 'a', status: 'In Progress', priority: 'High' }, { name: 'K-2', title: 'b', status: 'In Progress', priority: 'Low' }] };
  await p.poll();
  assert.ok(changes.some((c) => c.key === 'K-1' && c.text === 'Status Todo → In Progress'));
  p.stop();
});

test('caseLog: handoffs, decisions and tool calls of a case folder, oldest first', async () => {
  const { caseLog } = await import('../lib/history.mjs');
  const { caseFile } = await import('../lib/office.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'case-'));
  const cf = caseFile(dir);
  const tick = () => new Promise((r) => setTimeout(r, 5)); // distinct timestamps
  await cf.message('Lễ tân', 'Thủ thư', 'bug · Solution');
  await tick();
  await cf.tool('Chuyên gia Solution', 'Đọc task SBCB2BBS-1');
  await tick();
  await cf.decision('Trưởng phòng', 'Làn nhanh');
  const ev = await caseLog(dir);
  assert.deepEqual(ev.map((e) => [e.kind, e.who, e.text]), [
    ['talk', 'Lễ tân', 'bug · Solution'], ['tool', 'Chuyên gia Solution', 'Đọc task SBCB2BBS-1'], ['decision', 'Trưởng phòng', 'Làn nhanh'],
  ]);
  assert.equal(ev[0].to, 'Thủ thư');
  assert.deepEqual(await caseLog(join(dir, 'none')), []);
});
