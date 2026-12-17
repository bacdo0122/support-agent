import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseFile, readTimeline, linkEvidence, summaryMd, writeSummary, listTasks } from '../lib/taskdir.mjs';
import { createHistory } from '../lib/history.mjs';

test('caseFile: old names land in their sections; a second write of a section replaces it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'task-'));
  const cf = caseFile(dir);
  await cf.write('precedents.md', 'tiền lệ 1');
  await cf.write('task.md', 'nội dung task');
  await cf.write('analysis.final.json', { a: 1 });
  await cf.write('intake.json', { type: 'bug' });
  await cf.write('report.md', 'báo cáo');
  await cf.write('analysis.json', { v: 1 });
  await cf.write('analysis.json', { v: 2 });
  await cf.message('Lễ tân', 'Thủ thư', 'bug');
  await cf.tool('Chuyên gia', 'Đọc file');
  const input = await readFile(join(dir, 'input.md'), 'utf8');
  assert.ok(input.indexOf('## Task') < input.indexOf('## Tiền lệ'), 'task first, whatever order it was written in');
  const an = JSON.parse(await readFile(join(dir, 'analysis.json'), 'utf8'));
  assert.deepEqual(Object.keys(an), ['intake', 'analyst', 'final']);
  assert.deepEqual(an.analyst, { v: 2 });
  assert.equal(await readFile(join(dir, 'report.md'), 'utf8'), 'báo cáo');
  assert.deepEqual((await readTimeline(dir)).map((l) => l.kind), ['talk', 'tool']);
});

test('history: lines go to each task\'s own timeline, read back after a restart, onWrite names the tasks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tasks-'));
  const wrote = [];
  let h = createHistory({ dir, onWrite: (k) => wrote.push(...k) });
  await h.add([{ key: 'A-1', kind: 'boss', text: 'Vào pool' }, { key: 'B-2', kind: 'boss', text: 'Status Todo → In Progress' }]);
  // the office writes its handoffs into the same file: history ignores them
  await caseFile(join(dir, 'A-1')).message('Lễ tân', 'Thủ thư', 'x');
  assert.deepEqual(wrote.sort(), ['A-1', 'B-2']);
  assert.deepEqual((await listTasks(dir)).sort(), ['A-1', 'B-2']);
  h = createHistory({ dir });
  assert.deepEqual((await h.forKey('A-1')).map((e) => e.text), ['Vào pool']);
  assert.equal((await h.all()).length, 2);
});

test('linkEvidence: links to the logs folders, kept if already there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ev-'));
  await mkdir(join(dir, 'task'));
  await linkEvidence(join(dir, 'task'), '/logs', 'K-1');
  await linkEvidence(join(dir, 'task'), '/logs', 'K-1');
  assert.equal(await readlink(join(dir, 'task', 'evidence', 'store')), '/logs/store/K-1');
  assert.equal(await readlink(join(dir, 'task', 'evidence', 'img')), '/logs/img/K-1');
});

test('summaryMd: one page with where the task is, the conclusion, comment, after-comment, CS follow-up and events', () => {
  const md = summaryMd({
    key: 'K-1',
    item: { title: 'Giá không ẩn', app: 'Lock', state: 'done', costUsd: 2.5,
      analysis: { type: 'config', confidence: 'high', summary: 'S', rootCause: 'R', solution: 'Sol', review: { verdict: 'ok', confidence: 'high' }, consults: [{ app: 'Solution', question: 'q?', answer: 'a', confidence: 'high' }] },
      comment: { state: 'posted', text: 'Root Cause: x\nResult: y', at: '2026-11-23T03:00:00Z' },
      handoff: { status: { state: 'moved', from: 'In Progress' }, log: { state: 'logged', minutes: 40, day: '2026-11-23' } },
      shadow: { wouldAuto: false, action: 'comment', block: ['độ chắc medium'] } },
    pool: { status: 'In Progress', priority: 'High' },
    follow: { status: 'CS Review', assignee: 'Lena', after: [{ at: '2026-11-23T05:00:00Z', author: 'Lena', text: 'vẫn lỗi', worry: true }] },
    info: { shop: 'a.myshopify.com' },
    feedback: { edit: 'light', similarity: 0.7 },
    events: [{ at: '2026-11-23T01:00:00Z', kind: 'boss', text: 'Vào pool' }, { at: '2026-11-23T02:00:00Z', kind: 'tool', step: 'x', text: 'Đọc file' }, { at: '2026-11-23T02:30:00Z', kind: 'talk', from: 'Lễ tân', to: 'Thủ thư', text: 'bug' }],
    actions: [{ at: '2026-11-23T03:00:00Z', kind: 'action', text: 'App: add_task_comment' }],
    files: ['analysis.json', 'evidence', 'timeline.jsonl'],
  });
  for (const re of [/^# K-1 · Giá không ẩn/m, /Status BOSS: CS Review · đang giữ: Lena/, /Store: a\.myshopify\.com/, /Nguyên nhân: R/, /Hỏi chéo Solution: q\? → a/,
    /App sẽ chờ bạn: độ chắc medium/, /Bạn đã: sửa nhẹ bản nháp \(giống 70%\)/, /> Root Cause: x/, /In Progress → CS Review/, /40 phút/, /Lena: vẫn lỗi ⚠/,
    /Bàn giao · Lễ tân → Thủ thư: bug/, /Thao tác ghi · App: add_task_comment/, /- timeline\.jsonl/]) assert.match(md, re);
  assert.doesNotMatch(md, /Đọc file/, 'tool calls stay in timeline.jsonl');
});

test('writeSummary: rewrites only when something besides the time changed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sum-'));
  assert.equal(await writeSummary(dir, '# A\n- Cập nhật: 1\nx\n'), true);
  assert.equal(await writeSummary(dir, '# A\n- Cập nhật: 2\nx\n'), false);
  assert.equal(await writeSummary(dir, '# A\n- Cập nhật: 3\ny\n'), true);
});
