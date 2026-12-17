import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commentedKeys, readComments, step, viewOf, createFollow } from '../lib/follow.mjs';

const H = 3600000;
const T0 = Date.parse('2026-11-20T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const mine = (ms, body = '<p>Root Cause: …</p>') => ({ author: 'Bắc ĐV - SBC.B-TS', body, isMine: true, createdAt: iso(ms) });
const cs = (ms, body, author = 'Audrey - SBC.B-CS') => ({ author, body, isMine: false, createdAt: iso(ms) });
const task = (status, extra = {}) => ({ name: 'SBCB2BBS-1', title: 'Giá nháy', status, priority: 'Medium', relatedApp: 'bss-b2b-solution', assignee: { name: 'Audrey - SBC.B-CS' }, updatedAt: iso(T0), reopen: 0, ...extra });

test('commentedKeys: your add_task_comment lines (CLI or app), newest time per task, within the window', () => {
  const text = [
    '{"ts": "2026-11-23T09:21:52+0700", "session": "a", "tool": "mcp__claude_ai_BOSS-SBC__add_task_comment", "input": {"task": "SBCB2BBS-5980", "content": "x"}}',
    '{"ts": "2026-11-23T10:21:52+0700", "session": "b", "tool": "mcp__claude_ai_BOSS-SBC__add_task_comment", "input": {"task": "SBCB2BBS-5980", "content": "y"}}',
    '{"ts": "2026-11-01T10:00:00+0700", "session": "b", "tool": "mcp__claude_ai_BOSS-SBC__add_task_comment", "input": {"task": "SBCB2BBS-5000"}}',
    '{"ts": "2026-11-23T10:00:00+0700", "session": "b", "tool": "mcp__claude_ai_BOSS-SBC__read_task", "input": {"task_id": "SBCB2BBS-5001", "note": "add_task_comment"}}',
    'broken',
  ].join('\n');
  const m = commentedKeys(text, Date.parse('2026-11-10T00:00:00Z'));
  assert.deepEqual([...m.keys()], ['SBCB2BBS-5980']);
  assert.equal(m.get('SBCB2BBS-5980'), Date.parse('2026-11-23T03:21:52Z'));
});

test('readComments: what others wrote after your last comment, worry and media flags', () => {
  const c = readComments([cs(T0 - H, '<p>old</p>'), mine(T0), cs(T0 + H, '<p>reported</p>'), cs(T0 + 2 * H, '<p>Khách báo vẫn còn lỗi <img src="/file-view/a.png"></p>')]);
  assert.equal(c.myAt, T0);
  assert.equal(c.afterCount, 2);
  assert.equal(c.after[0].worry, false);
  assert.equal(c.after[1].worry, true);
  assert.equal(c.after[1].media, true);
  assert.equal(c.lastOtherAt, T0 + 2 * H);
});

test('step: first sight is not news; a new comment after yours is; reopen and close are', () => {
  const first = step(undefined, task('CS Review'), [mine(T0), cs(T0 + H, '<p>reported</p>')], T0 + 2 * H);
  assert.equal(first.events.length, 0);
  assert.equal(viewOf(first.rec, T0 + 2 * H).unseen, 0); // already there when we first looked

  const second = step(first.rec, task('CS Review'), [mine(T0), cs(T0 + H, '<p>reported</p>'), cs(T0 + 3 * H, '<p>still not working</p>')], T0 + 4 * H);
  assert.equal(second.events.length, 1);
  assert.match(second.events[0].text, /Comment mới của Audrey.*chưa xong/);
  assert.equal(second.events[0].level, 'attention');
  const v2 = viewOf(second.rec, T0 + 4 * H);
  assert.equal(v2.unseen, 1);
  assert.equal(v2.worry, true);

  const third = step(second.rec, task('Todo'), [mine(T0), cs(T0 + H, '<p>reported</p>'), cs(T0 + 3 * H, '<p>still not working</p>')], T0 + 5 * H);
  assert.ok(third.events.some((e) => /CS mở lại: CS Review → Todo · Audrey/.test(e.text)));
  const v3 = viewOf(third.rec, T0 + 5 * H);
  assert.equal(v3.reopened.from, 'CS Review');
  assert.equal(v3.waiting, false);

  const closed = step({ ...third.rec, status: 'CS Review' }, task('Resolved'), [], T0 + 6 * H);
  assert.ok(closed.events.some((e) => /Đã đóng: CS Review → Resolved/.test(e.text)));
  assert.ok(viewOf(closed.rec, T0 + 6 * H).closedAt);
});

test('viewOf: stale after 3 days with nothing happening, only while waiting on someone else', () => {
  const { rec } = step(undefined, task('CS Review', { updatedAt: iso(T0) }), [mine(T0)], T0);
  assert.equal(viewOf(rec, T0 + 2 * 86400000).stale, 0);
  assert.equal(viewOf(rec, T0 + 4 * 86400000).stale, 4);
  const back = step(rec, task('In Progress'), [mine(T0)], T0 + 4 * 86400000).rec;
  assert.equal(viewOf(back, T0 + 8 * 86400000).stale, 0);
});

test('createFollow: reads only BOSS, follows commented + extra keys, "Đã xem" clears the flag, state kept on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'follow-'));
  const actionsFile = join(dir, 'actions.jsonl');
  await writeFile(actionsFile, '{"ts": "2026-11-20T07:00:00+0700", "session": "a", "tool": "mcp__claude_ai_BOSS-SBC__add_task_comment", "input": {"task": "SBCB2BBS-1"}}\n');
  const calls = [];
  let comments = [mine(T0)];
  let status = 'CS Review';
  const client = {
    callTool: async (name, args) => {
      calls.push([name, args.task_id]);
      if (name === 'read_task') return task(status, { name: args.task_id });
      if (name === 'read_task_comments') return { items: args.task_id === 'SBCB2BBS-1' ? comments : [] };
      throw new Error(`unexpected ${name}`);
    },
  };
  let t = T0 + H;
  const seenEvents = [];
  let view = {};
  const f = createFollow({ client, path: join(dir, 'follow.json'), actionsFile, extraKeys: () => ['SBCB2BBS-2'], now: () => t, sleep: async () => {}, onChange: (v) => (view = v), onEvents: (e) => seenEvents.push(...e) });
  await f.refresh();
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['read_task', 'read_task', 'read_task_comments', 'read_task_comments']);
  assert.ok(calls.every(([n]) => n.startsWith('read_')));
  assert.deepEqual(Object.keys(view).sort(), ['SBCB2BBS-1', 'SBCB2BBS-2']);

  // within 15 min: no new reads
  calls.length = 0;
  t += 5 * 60000;
  await f.refresh();
  assert.equal(calls.length, 0);

  comments = [mine(T0), cs(T0 + 2 * H, '<p>Khách vẫn bị</p>')];
  t = T0 + 3 * H;
  await f.refresh();
  assert.equal(view['SBCB2BBS-1'].unseen, 1);
  assert.equal(seenEvents.length, 1);
  await f.seen('SBCB2BBS-1');
  assert.equal(view['SBCB2BBS-1'].unseen, 0);
  const saved = JSON.parse(await readFile(join(dir, 'follow.json'), 'utf8'));
  assert.equal(saved.tasks['SBCB2BBS-1'].seenAt, t);

  // closed: shown 2 days, then not read any more
  status = 'Resolved';
  t += 16 * 60000;
  await f.refresh();
  assert.ok(view['SBCB2BBS-1'].closedAt);
  t += 3 * 86400000;
  calls.length = 0;
  await f.refresh();
  assert.ok(!calls.some(([, k]) => k === 'SBCB2BBS-1'));
  assert.equal(view['SBCB2BBS-1'], undefined);
});

test('step: a task already closed long before we first looked is dated by BOSS, so it does not show as just closed', () => {
  const { rec, events } = step(undefined, task('Resolved', { resolvedAt: iso(T0 - 10 * 86400000) }), [mine(T0 - 11 * 86400000)], T0);
  assert.equal(events.length, 0);
  assert.equal(rec.closedAt, T0 - 10 * 86400000);
});

test('createFollow: BOSS 429 stops the round, the rest are read on the next one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'follow-'));
  const actionsFile = join(dir, 'actions.jsonl');
  await writeFile(actionsFile, '');
  let n = 0;
  const client = { callTool: async (name, args) => {
    n += 1;
    if (n === 3) throw new Error('Backend error: 429');
    return name === 'read_task' ? task('CS Review', { name: args.task_id }) : { items: [] };
  } };
  let view = {};
  const f = createFollow({ client, path: join(dir, 'f.json'), actionsFile, extraKeys: () => ['SBCB2BBS-1', 'SBCB2BBS-2', 'SBCB2BBS-3'], now: () => T0, sleep: async () => {}, onChange: (v) => (view = v) });
  await f.refresh();
  assert.deepEqual(Object.keys(view), ['SBCB2BBS-1']);
  await f.refresh();
  assert.deepEqual(Object.keys(view).sort(), ['SBCB2BBS-1', 'SBCB2BBS-2', 'SBCB2BBS-3']);
});
