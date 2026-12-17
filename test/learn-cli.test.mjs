import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digestSession, humanText } from '../scripts/learn-cli.mjs';
import { rank } from '../scripts/lessons.mjs';
import { createLearning } from '../lib/learn.mjs';

const L = (o) => JSON.stringify(o);
const user = (content, extra = {}) => L({ type: 'user', entrypoint: 'cli', sessionId: 's1', timestamp: '2026-11-20T01:00:00Z', message: { role: 'user', content }, ...extra });
const bot = (text) => L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', name: 'x' }] } });

test('humanText: only what the person typed', () => {
  assert.equal(humanText(JSON.parse(user('sai rồi, rule đã tick Reverse'))), 'sai rồi, rule đã tick Reverse');
  assert.equal(humanText(JSON.parse(user('<command-name>/clear</command-name>'))), '');
  assert.equal(humanText(JSON.parse(user([{ type: 'tool_result', content: 'x' }]))), '');
  assert.equal(humanText(JSON.parse(user('x', { isMeta: true }))), '');
  assert.equal(humanText(JSON.parse(user('[Request interrupted by user]'))), '');
});

test('digestSession: pairs each correction with the answer before it, collects task keys', () => {
  const d = digestSession([user('phân tích SBCB2BBS-5774'), bot('Khả năng cao rule chưa bật Reverse.'), user('sai, rule đã tick Reverse cho Piedmont'), 'not json']);
  assert.equal(d.entrypoint, 'cli');
  assert.equal(d.humans, 2);
  assert.deepEqual(d.tasks, ['SBCB2BBS-5774']);
  assert.match(d.digest, /CLAUDE: Khả năng cao rule chưa bật Reverse\.\n\nUSER: sai, rule đã tick Reverse/);
});

test('addLessons: proposed by default, skips duplicates of existing (even rejected) lessons', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'learn-'));
  const learn = createLearning({ dir });
  await learn.load();
  const text = 'Khi khách báo rule Lock theo vùng không chặn, đọc JSON rule qua network trước khi kết luận cấu hình sai.';
  const a = learn.addLessons([{ app: 'Lock', topic: 'Rule vùng', text, fromTask: 'SBCB2BBS-5774' }, { app: 'Lock', text: '' }], { source: 'cli' });
  assert.equal(a.added.length, 1);
  assert.equal(a.added[0].state, 'proposed');
  assert.equal(a.added[0].source, 'cli');
  assert.equal(a.skipped[0].reason, 'rỗng');
  learn.lessonAction(a.added[0].id, 'reject');
  const b = learn.addLessons([{ app: 'Lock', text: `${text} `, fromTask: 'bad key' }], { source: 'cli' });
  assert.equal(b.added.length, 0);
  assert.match(b.skipped[0].reason, /trùng .*rejected/);
  const c = learn.addLessons([{ app: 'Nope', text: 'Một bài học hoàn toàn khác về Quote PDF footer CSS.', fromTask: 'bad key' }], { source: 'memory', state: 'approved' });
  assert.equal(c.added[0].app, 'Chung');
  assert.equal(c.added[0].fromTask, null);
  assert.ok(c.added[0].approvedAt);
  await learn.flush();
});

test('rank: approved lessons of the app and Chung, keyword hits first', () => {
  const ls = [
    { state: 'approved', app: 'Solution', topic: 'PL', text: 'price list currency' },
    { state: 'approved', app: 'Chung', topic: 'CSS', text: 'css dom thật' },
    { state: 'proposed', app: 'Solution', topic: 'x', text: 'currency' },
    { state: 'approved', app: 'Lock', topic: 'x', text: 'currency' },
  ];
  const r = rank(ls, 'Solution', 'currency');
  assert.equal(r.length, 2);
  assert.equal(r[0].l.topic, 'PL');
  assert.equal(r[0].hit, 1);
});
