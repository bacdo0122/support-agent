import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipeline } from '../lib/pipeline.mjs';
import { disclaimerHtml, referenceBlock, isReferenceComment, REF_MARK, referenceCode, codeHtml, referenceDevhub } from '../lib/reference.mjs';
import { digestSession, cliWork } from '../lib/clisession.mjs';
import { createAccuracy, parseJudge, finalComment, verdictOf, accuracyBoard, MIN_TASKS, scoreOf, extractCode, mineDevhubCode, judgePrompt } from '../lib/accuracy.mjs';

const COMMENT = 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c';
const task = { key: 'SBCB2BBS-1', title: 'Giá VP', app: 'Solution', priority: '', due: '', reporter: 'CS' };
const json = (x) => `báo cáo\n\`\`\`json\n${JSON.stringify(x)}\n\`\`\``;
const wait = async (cond) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

test('reference comment: the disclaimer says AI-draft, not for the customer, and carries the confidence', () => {
  const it = { analysis: { type: 'config', confidence: 'medium', confidenceWhy: [{ text: 'chưa tái hiện' }], comment: COMMENT } };
  const html = disclaimerHtml(it);
  assert.ok(isReferenceComment(html));
  assert.match(html, new RegExp(REF_MARK));
  assert.match(html, /không gửi nguyên văn cho khách/);
  assert.match(html, /Độ chắc: medium/);
  assert.match(html, /chưa tái hiện/);
  assert.equal(isReferenceComment('<p>Root Cause: a</p>'), false);
});

test('reference comment: only problems of the comment itself block it, confidence does not', () => {
  const ok = { analysis: { type: 'config', confidence: 'low', comment: COMMENT } };
  assert.deepEqual(referenceBlock(ok), []);
  assert.ok(referenceBlock({ analysis: { type: 'config', confidence: 'high' } }).length, 'no comment');
  assert.ok(referenceBlock({ analysis: null }).length, 'no analysis');
  assert.ok(referenceBlock({ analysis: { type: 'config', confidence: 'high', comment: 'viết tự do không đủ mục' } }).length, 'not the 4-section template');
});

async function pipelineSetup({ reference = () => true, analysis, delayMs = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ref-'));
  const calls = [];
  const client = {
    callTool: async (name, a) => {
      calls.push([name, a]);
      if (name === 'add_task_comment') return { webUrl: 'https://boss/c1' };
      throw new Error(`unexpected ${name}`);
    },
  };
  const runner = { run: async () => ({ text: json({ type: 'config', confidence: 'medium', comment: COMMENT, ...analysis }), sessionId: 's' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: { post() {} }, runner, client, logsDir: join(dir, 'logs'),
    autopilot: { comment: () => false, devhub: () => false, reference, referenceDelayMs: delayMs, delayMs: 0, maxComments: 5, maxDevhub: 2, recheckMs: 0 }, autopilotEveryMs: 3600000 });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  await wait(() => p.get(task.key).reference);
  return { p, calls };
}

test('reference comment: scheduled after the analysis, posted with the disclaimer, leaves your comment flow alone', async () => {
  const { p, calls } = await pipelineSetup();
  const it = p.get(task.key);
  assert.equal(it.reference.state, 'scheduled');
  await p.autopilotTick();
  await wait(() => it.reference.state !== 'posting');
  assert.equal(it.reference.state, 'posted');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'add_task_comment');
  assert.ok(isReferenceComment(calls[0][1].content));
  assert.match(calls[0][1].content, /Root Cause/);
  assert.equal(it.reference.confidence, 'medium');
  assert.equal(it.reference.type, 'config');
  assert.equal(it.state, 'review', 'the task stays yours to answer');
  assert.ok(!it.comment || it.comment.state !== 'posted', 'it.comment untouched');
  assert.equal(calls.filter((c) => c[0] === 'update_task' || c[0] === 'log_time').length, 0, 'no status change, no worklog');
});

test('reference comment: Chặn stops it; off setting posts nothing', async () => {
  const a = await pipelineSetup({ delayMs: 3600000 });
  a.p.stopAuto(task.key);
  await a.p.autopilotTick();
  assert.equal(a.p.get(task.key).reference.state, 'blocked');
  assert.equal(a.calls.length, 0);
  const b = await pipelineSetup({ reference: () => false });
  assert.equal(b.p.get(task.key).reference, undefined);
  assert.equal(b.calls.length, 0);
});

test('finalComment: your last comment that is not the reference one', () => {
  const items = [
    { isMine: true, createdAt: '2026-12-09T01:00:00Z', body: `<p>${REF_MARK} (Phòng Support)</p><p>Root Cause: AI</p>` },
    { isMine: false, createdAt: '2026-12-09T02:00:00Z', body: '<p>CS: ok</p>' },
    { isMine: true, createdAt: '2026-12-09T03:00:00Z', body: '<p>Root Cause: bản của tôi</p>' },
  ];
  assert.match(finalComment(items), /bản của tôi/);
  assert.equal(finalComment([items[0], items[1]]), '');
});

test('parseJudge / verdictOf: right needs both matches and a usable comment; dangerous or differ is wrong; override wins', () => {
  const j = (o) => ({ rootCause: 'match', solution: 'match', code: 'na', publishable: 'as-is', note: '', ...o });
  assert.deepEqual(parseJudge(json(j({ note: 'x' }))), j({ note: 'x', standard: 'clear' }));
  assert.equal(parseJudge(json({ rootCause: 'lạ', solution: 'match', publishable: 'as-is' })), null);
  assert.equal(parseJudge('không có json'), null);
  assert.equal(verdictOf({ judge: j() }), 'right');
  assert.equal(verdictOf({ judge: j({ publishable: 'light' }) }), 'right');
  assert.equal(verdictOf({ judge: j({ solution: 'partial' }) }), 'partial');
  assert.equal(verdictOf({ judge: j({ publishable: 'rewrite' }) }), 'partial');
  assert.equal(verdictOf({ judge: j({ rootCause: 'differ' }) }), 'wrong');
  assert.equal(verdictOf({ judge: j({ publishable: 'dangerous' }) }), 'wrong');
  assert.equal(verdictOf({ judge: j({ rootCause: 'unclear', solution: 'unclear' }) }), null);
  assert.equal(verdictOf({ judge: j({ rootCause: 'differ' }), override: 'correct' }), 'right');
  assert.equal(verdictOf({ judge: j(), override: 'incorrect' }), 'wrong');
});

test('accuracyBoard: per kind and total, overconfidence counted, enough only from MIN_TASKS judged', () => {
  const row = (type, judge, extra = {}) => ({ state: 'done', type, confidence: 'medium', judge, ...extra });
  const ok = { rootCause: 'match', solution: 'match', publishable: 'as-is' };
  const bad = { rootCause: 'differ', solution: 'differ', publishable: 'rewrite' };
  const rows = [row('config', ok), row('config', ok), row('config', bad, { confidence: 'high' }), row('bug', ok), { state: 'waiting', type: 'bug' }];
  const b = accuracyBoard(rows);
  const all = b.find((x) => x.type === 'all');
  assert.deepEqual([all.judged, all.right, all.wrong, all.overconfident], [4, 3, 1, 1]);
  assert.equal(all.rate, 0.75);
  assert.equal(all.enough, false);
  assert.equal(b.find((x) => x.type === 'config').judged, 3);
  const many = accuracyBoard(Array.from({ length: MIN_TASKS }, () => row('bug', ok)));
  assert.equal(many.find((x) => x.type === 'bug').enough, true);
});

test('createAccuracy: waits for Resolved, then judges your final comment against the reference; no comment of yours → no standard', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc-'));
  const status = { 'SBCB2BBS-1': 'CS Review', 'SBCB2BBS-2': 'Resolved' };
  const comments = {
    'SBCB2BBS-1': [{ isMine: true, createdAt: '2026-12-09T03:00:00Z', body: '<p>Root Cause: x</p>' }],
    'SBCB2BBS-2': [{ isMine: true, createdAt: '2026-12-09T01:00:00Z', body: `<p>${REF_MARK}</p><p>Root Cause: AI</p>` }],
  };
  const reads = [];
  const client = {
    callTool: async (name, a) => {
      reads.push([name, a.task_id]);
      if (name === 'read_task') return { name: a.task_id, status: status[a.task_id], resolvedAt: '2026-12-10T00:00:00Z' };
      if (name === 'read_task_comments') return { items: comments[a.task_id] };
      throw new Error(name);
    },
  };
  const runs = [];
  const runner = { run: async (o) => (runs.push(o), { text: json({ rootCause: 'match', solution: 'partial', publishable: 'light', note: 'cùng hướng' }), costUsd: 0.05 }) };
  const items = ['SBCB2BBS-1', 'SBCB2BBS-2'].map((key) => ({ key, title: `t ${key}`, app: 'Solution', reference: { state: 'posted', at: '2026-12-09T01:00:00Z', text: 'bản AI', confidence: 'high', type: 'bug' } }));
  const seen = [];
  const acc = createAccuracy({ client, runner, path: join(dir, 'acc.json'), items: () => items, onChange: (v) => seen.push(v), gapMs: 0, cliFn: async () => '', labels: { bug: 'Bug' } });
  await acc.refresh();
  let v = acc.view();
  const r1 = v.rows.find((r) => r.key === 'SBCB2BBS-1');
  const r2 = v.rows.find((r) => r.key === 'SBCB2BBS-2');
  assert.equal(r1.state, 'waiting', 'still CS Review: not judged');
  assert.equal(r1.status, 'CS Review');
  assert.equal(r2.state, 'no-reference', 'only the reference comment on it');
  assert.equal(runs.length, 0);
  // task 1 gets Resolved
  status['SBCB2BBS-1'] = 'Resolved';
  await acc.refresh();
  v = acc.view();
  const done = v.rows.find((r) => r.key === 'SBCB2BBS-1');
  assert.equal(done.state, 'done');
  assert.equal(done.verdict, 'partial');
  assert.equal(runs.length, 1);
  assert.match(runs[0].prompt, /bản AI/);
  assert.match(runs[0].prompt, /Root Cause: x/);
  assert.equal(runs[0].model, 'sonnet');
  assert.equal(v.board.find((b) => b.type === 'all').judged, 1);
  // a second pass does not judge again; the file keeps the result
  await acc.refresh();
  assert.equal(runs.length, 1);
  assert.equal(JSON.parse(await readFile(join(dir, 'acc.json'), 'utf8')).tasks['SBCB2BBS-1'].state, 'done');
  // your ruling wins
  await acc.override('SBCB2BBS-1', 'correct');
  assert.equal(acc.view().rows.find((r) => r.key === 'SBCB2BBS-1').verdict, 'right');
  await assert.rejects(acc.override('SBCB2BBS-1', 'x'));
  assert.ok(seen.length >= 3);
});

test('reference code: the DevHub code goes into the comment as a quoted block, never to DevHub; the shop and app are kept for the later comparison', () => {
  const it = { app: 'Solution', analysis: { store: 'Shop-A.myshopify.com', devhub: { purpose: 'ẩn giá <b>', code: 'if (a < b) { hide(); }' } } };
  assert.equal(referenceCode(it), 'if (a < b) { hide(); }');
  assert.equal(referenceCode({ analysis: {} }), '');
  const html = codeHtml(referenceCode(it), it.analysis.devhub.purpose);
  assert.match(html, /<pre><code>if \(a &lt; b\)/);
  assert.match(html, /chưa chạy trên store khách, chưa được người duyệt/);
  assert.match(html, /ẩn giá &lt;b&gt;/, 'purpose escaped');
  assert.equal(codeHtml(''), '');
  assert.deepEqual(referenceDevhub(it, { Solution: 'bss-b2b-solution' }), { app: 'bss-b2b-solution', domain: 'shop-a.myshopify.com' });
  assert.equal(referenceDevhub({ app: 'Solution', analysis: { store: 'không phải domain' } }, { Solution: 'x' }), null);
});

test('reference comment with DevHub code: posted with the code block and remembered; nothing is written to DevHub', async () => {
  const { p, calls } = await pipelineSetup({ analysis: { store: 'shop-a.myshopify.com', devhub: { purpose: 'ẩn nút', code: 'hideButton();' } } });
  const it = p.get(task.key);
  await p.autopilotTick();
  await wait(() => it.reference.state !== 'posting');
  assert.equal(it.reference.state, 'posted');
  assert.match(calls[0][1].content, /<pre><code>hideButton\(\);<\/code><\/pre>/);
  assert.equal(it.reference.code, 'hideButton();');
  assert.deepEqual(it.reference.devhub, { app: 'bss-b2b-solution', domain: 'shop-a.myshopify.com' });
  assert.equal(calls.filter((c) => c[0].startsWith('devhub_')).length, 0);
});

test('extractCode: the marked block of the task, else the lines added since the version before', () => {
  const marked = 'old();\n// [SBCB2BBS-1] support-agent 2026-12-09 START — ĐÃ DUYỆT — x\nnew();\nmore();\n// [SBCB2BBS-1] END\n';
  assert.deepEqual(extractCode(marked, 'old();\n', 'SBCB2BBS-1'), { code: 'new();\nmore();', source: 'marker' });
  assert.deepEqual(extractCode('old();\nadded();\n', 'old();\n', 'SBCB2BBS-1'), { code: 'added();', source: 'diff' });
  assert.equal(extractCode('old();\n', 'old();\n', 'SBCB2BBS-1').code, '');
});

test('mineDevhubCode: picks the versions of this task (message or author) in the window, diffed against the version before', async () => {
  const history = [
    { version: 12, commitMessage: 'Update content', createdBy: 'Người khác', createdAt: '2026-12-12T00:00:00Z' },
    { version: 11, commitMessage: '[SBCB2BBS-1] fix nút', createdBy: 'Bắc', createdAt: '2026-12-10T03:00:00Z' },
    { version: 10, commitMessage: 'Update content', createdBy: 'Người khác', createdAt: '2026-11-01T00:00:00Z' },
  ];
  const contents = { 10: 'old();\n', 11: 'old();\nhide();\n', 12: 'old();\nhide();\nother();\n' };
  const seen = [];
  const client = { callTool: async (name, a) => (seen.push([a.method, a.version]), a.method === 'history' ? history : { content: contents[a.version] }) };
  const r = await mineDevhubCode({ client, devhub: { app: 'bss-b2b-solution', domain: 'a.myshopify.com' }, key: 'SBCB2BBS-1', since: '2026-12-09T01:00:00Z', until: '2026-12-10T05:00:00Z', author: 'Bắc' });
  assert.deepEqual([r.code, r.source, r.versions], ['hide();', 'diff', [11]]);
  assert.deepEqual(seen.filter((x) => x[0] === 'version').map((x) => x[1]).sort(), [10, 11]);
  const none = await mineDevhubCode({ client, devhub: { app: 'x', domain: 'a.myshopify.com' }, key: 'SBCB2BBS-9', since: '2026-12-09T01:00:00Z', until: '2026-12-10T05:00:00Z', author: null });
  assert.equal(none.code, '');
  assert.match((await mineDevhubCode({ client, devhub: null, key: 'K', since: 'x', until: 'y' })).note, /không biết/);
});

test('code in the rating: differing code is wrong, code only on one side is at best partial, the board counts code matches', async () => {
  const j = (o) => ({ rootCause: 'match', solution: 'match', code: 'match', publishable: 'as-is', note: '', ...o });
  assert.equal(verdictOf({ judge: j() }), 'right');
  assert.equal(verdictOf({ judge: j({ code: 'na' }) }), 'right');
  assert.equal(verdictOf({ judge: j({ code: 'differ' }) }), 'wrong');
  assert.equal(verdictOf({ judge: j({ code: 'partial' }) }), 'partial');
  assert.equal(verdictOf({ judge: j({ code: 'ai-only' }) }), 'partial');
  assert.equal(verdictOf({ judge: j({ code: 'mine-only' }) }), 'partial');
  const all = accuracyBoard([{ state: 'done', type: 'bug', judge: j() }, { state: 'done', type: 'bug', judge: j({ code: 'differ' }) }, { state: 'done', type: 'bug', judge: j({ code: 'na' }) }]).find((b) => b.type === 'all');
  assert.deepEqual([all.codeTasks, all.codeMatch], [2, 1]);
  assert.equal(parseJudge(json({ rootCause: 'match', solution: 'match', publishable: 'as-is', note: '' })).code, 'na', 'no code field → na');
  const prompt = judgePrompt({ key: 'K', title: 't', ref: 'a', mine: 'b', aiCode: 'AI_CODE();', mineCode: 'MINE_CODE();' });
  assert.match(prompt, /AI_CODE\(\)/);
  assert.match(prompt, /MINE_CODE\(\)/);
  assert.match(judgePrompt({ key: 'K', title: 't', ref: 'a', mine: 'b' }), /không tìm thấy code của kỹ sư/);
});

test('createAccuracy: when Resolved it reads your DevHub code and the judge sees both codes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc2-'));
  const client = {
    callTool: async (name, a) => {
      if (name === 'read_task') return { name: a.task_id, status: 'Resolved', resolvedAt: '2026-12-10T04:00:00Z' };
      if (name === 'read_task_comments') return { items: [{ isMine: true, author: 'Bắc', createdAt: '2026-12-10T03:30:00Z', body: '<p>Root Cause: x</p>' }] };
      if (name === 'devhub_read' && a.method === 'history') return [{ version: 5, commitMessage: '[SBCB2BBS-1] fix', createdBy: 'Bắc', createdAt: '2026-12-10T03:00:00Z' }, { version: 4, commitMessage: 'u', createdBy: 'z', createdAt: '2026-10-01T00:00:00Z' }];
      if (name === 'devhub_read' && a.method === 'version') return { content: a.version === 5 ? 'old();\nreal_fix();\n' : 'old();\n' };
      throw new Error(name);
    },
  };
  const runs = [];
  const runner = { run: async (o) => (runs.push(o), { text: json({ rootCause: 'match', solution: 'match', code: 'partial', publishable: 'light', note: 'n' }), costUsd: 0.05 }) };
  const items = [{ key: 'SBCB2BBS-1', title: 't', app: 'Solution', reference: { state: 'posted', at: '2026-12-09T08:00:00Z', text: 'bản AI', code: 'ai_fix();', devhub: { app: 'bss-b2b-solution', domain: 'a.myshopify.com' }, confidence: 'medium', type: 'bug' } }];
  const acc = createAccuracy({ client, runner, path: join(dir, 'a.json'), items: () => items, gapMs: 0, cliFn: async () => '' });
  await acc.refresh();
  assert.match(runs[0].prompt, /ai_fix\(\)/);
  assert.match(runs[0].prompt, /real_fix\(\)/);
  const row = acc.view().rows[0];
  assert.deepEqual([row.state, row.judge.code, row.mineCodeSource, row.verdict], ['done', 'partial', 'diff', 'partial']);
});

test('vague standard: not rated right or wrong, counted apart in the board', () => {
  const vague = { state: 'done', type: 'bug', judge: { rootCause: 'match', solution: 'partial', standard: 'vague', code: 'na', publishable: 'light', note: '' } };
  assert.equal(verdictOf(vague), null);
  assert.equal(verdictOf({ ...vague, override: 'correct' }), 'right', 'your override still wins');
  assert.equal(parseJudge(json({ rootCause: 'match', solution: 'match', standard: 'vague', publishable: 'as-is', note: '' })).standard, 'vague');
  assert.equal(parseJudge(json({ rootCause: 'match', solution: 'match', publishable: 'as-is', note: '' })).standard, 'clear');
  const all = accuracyBoard([vague, { state: 'done', type: 'bug', judge: { rootCause: 'match', solution: 'match', standard: 'clear', code: 'na', publishable: 'as-is', note: '' } }]).find((b) => b.type === 'all');
  assert.deepEqual([all.total, all.judged, all.unratable, all.right], [2, 1, 1, 1]);
  assert.match(judgePrompt({ key: 'K', title: 't', ref: 'a', mine: '', cli: 'LỆNH: x' }), /PHIÊN CLI[\s\S]*LỆNH: x/);
  assert.match(judgePrompt({ key: 'K', title: 't', ref: 'a', mine: 'b' }), /không tìm thấy phiên CLI/);
});

test('digestSession: only CLI sessions that mention the key; your messages, replies, DevHub/comment calls and commands', () => {
  const L = (o) => JSON.stringify(o);
  const raw = [
    L({ type: 'user', message: { content: 'làm task SBCB2BBS-7' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Đang đọc code' }, { type: 'tool_use', name: 'Bash', input: { command: 'git grep foo' } }, { type: 'tool_use', name: 'mcp__x__devhub_write', input: { method: 'save', content: 'hide();' } }] } }),
    L({ type: 'user', message: { content: 'ok lưu đi SBCB2BBS-7' } }),
    L({ type: 'user', message: { content: 'việc khác sau đó' } }),
  ].join('\n');
  const d = digestSession(raw, 'SBCB2BBS-7');
  assert.match(d, /BẠN: làm task/);
  assert.match(d, /CLAUDE: Đang đọc code/);
  assert.match(d, /LỆNH: git grep foo/);
  assert.match(d, /CÔNG CỤ devhub_write: .*hide\(\);/);
  assert.doesNotMatch(d, /việc khác/, 'cut after the last mention');
  assert.equal(digestSession(raw, 'SBCB2BBS-99'), '');
  assert.equal(digestSession(`${L({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'SBCB2BBS-7' } })}`, 'SBCB2BBS-7'), '', 'app runs are not yours');
});

test('cliWork: reads session files modified since the task was posted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cli-'));
  await writeFile(join(dir, 'a.jsonl'), JSON.stringify({ type: 'user', message: { content: 'xử lý SBCB2BBS-8' } }));
  await writeFile(join(dir, 'b.jsonl'), JSON.stringify({ type: 'user', message: { content: 'không liên quan' } }));
  assert.match(await cliWork({ key: 'SBCB2BBS-8', since: new Date(Date.now() - 3600000).toISOString(), dir }), /xử lý SBCB2BBS-8/);
  assert.equal(await cliWork({ key: 'SBCB2BBS-8', since: new Date(Date.now() + 86400000).toISOString(), dir }), '');
  assert.equal(await cliWork({ key: 'SBCB2BBS-8', since: 'x', dir: join(dir, 'nope') }), '');
});

test('createAccuracy: no comment of yours but a CLI session → still judged with the CLI work; neither → no standard', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc3-'));
  const client = { callTool: async (name, a) => (name === 'read_task' ? { name: a?.task_id, status: 'Resolved', resolvedAt: '2026-12-10T04:00:00Z' } : { items: [] }) };
  const runs = [];
  const runner = { run: async (o) => (runs.push(o), { text: json({ rootCause: 'match', solution: 'match', standard: 'clear', publishable: 'light', note: '' }), costUsd: 0.05 }) };
  const mk = (cliFn, key) => createAccuracy({ client, runner, cliFn, path: join(dir, `${key}.json`), gapMs: 0, items: () => [{ key, title: 't', app: 'Solution', reference: { state: 'posted', at: '2026-12-09T08:00:00Z', text: 'AI', type: 'bug' } }] });
  const a = mk(async () => 'LỆNH: đã bật app embed', 'SBCB2BBS-1');
  await a.refresh();
  assert.match(runs[0].prompt, /đã bật app embed/);
  assert.equal(a.view().rows[0].state, 'done');
  const b = mk(async () => '', 'SBCB2BBS-2');
  await b.refresh();
  assert.equal(b.view().rows[0].state, 'no-reference');
});

test('trial: the analysis of a task is rated against your final comment without any comment posted on BOSS', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc4-'));
  const calls = [];
  const client = { callTool: async (name, a) => (calls.push(name), name === 'read_task' ? { name: a.task_id, status: 'Resolved', resolvedAt: '2026-12-10T04:00:00Z' } : { items: [{ isMine: true, author: 'Bắc', createdAt: '2026-12-10T03:30:00Z', body: '<p>Root Cause: x</p>' }] }) };
  const runner = { run: async () => ({ text: json({ rootCause: 'match', solution: 'match', standard: 'clear', publishable: 'light', note: '' }), costUsd: 0.05 }) };
  const acc = createAccuracy({ client, runner, cliFn: async () => '', path: join(dir, 'a.json'), gapMs: 0, items: () => [] });
  const it = { key: 'SBCB2BBS-5', title: 't', app: 'Solution', createdAt: '2026-12-09T00:00:00Z', analysis: { comment: 'Root Cause: x', confidence: 'medium', store: 'a.myshopify.com' } };
  await assert.rejects(acc.trial({ key: 'K', analysis: null }), /chưa có bản phân tích/);
  await acc.trial(it);
  await wait(() => acc.view().rows[0]?.state === 'done');
  const row = acc.view().rows[0];
  assert.deepEqual([row.trial, row.verdict, row.refText], [true, 'right', 'Root Cause: x']);
  assert.ok(!calls.includes('add_task_comment'), 'nothing is posted');
});

test('scoreOf: per-task % = average of root cause, solution and code; partial counts half; vague has none; override wins', () => {
  const j = (o) => ({ rootCause: 'match', solution: 'match', standard: 'clear', code: 'na', publishable: 'as-is', note: '', ...o });
  assert.equal(scoreOf({ judge: j() }), 100);
  assert.equal(scoreOf({ judge: j({ rootCause: 'partial' }) }), 75);
  assert.equal(scoreOf({ judge: j({ rootCause: 'partial', solution: 'partial' }) }), 50);
  assert.equal(scoreOf({ judge: j({ code: 'differ' }) }), 67);
  assert.equal(scoreOf({ judge: j({ code: 'match', solution: 'differ' }) }), 67);
  assert.equal(scoreOf({ judge: j({ publishable: 'dangerous' }) }), 0);
  assert.equal(scoreOf({ judge: j({ standard: 'vague' }) }), null);
  assert.equal(scoreOf({ judge: j({ rootCause: 'differ' }), override: 'correct' }), 100);
  assert.equal(scoreOf({ judge: j(), override: 'incorrect' }), 0);
  const all = accuracyBoard([{ state: 'done', type: 'bug', judge: j() }, { state: 'done', type: 'bug', judge: j({ rootCause: 'partial', solution: 'partial' }) }]).find((b) => b.type === 'all');
  assert.equal(all.avgScore, 75);
});

test('refer: a task analyzed while the setting was off gets its reference comment scheduled once the setting is on', async () => {
  let on = false;
  const dir = await mkdtemp(join(tmpdir(), 'ref2-'));
  const calls = [];
  const client = { callTool: async (name, a) => (calls.push([name, a]), { webUrl: 'https://boss/c2' }) };
  const runner = { run: async () => ({ text: json({ type: 'config', confidence: 'medium', comment: COMMENT }), sessionId: 's' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: { post() {} }, runner, client, logsDir: join(dir, 'logs'),
    autopilot: { comment: () => false, devhub: () => false, reference: () => on, referenceDelayMs: 0, delayMs: 0, maxComments: 5, maxDevhub: 2, recheckMs: 0 }, autopilotEveryMs: 3600000 });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  await wait(() => p.get(task.key).state === 'review');
  assert.equal(p.get(task.key).reference ?? null, null);
  assert.throws(() => p.refer(task.key), /đang tắt/);
  on = true;
  assert.equal(p.refer(task.key).reference.state, 'scheduled');
  assert.throws(() => p.refer(task.key), /đã được lên lịch/);
  await p.autopilotTick();
  await wait(() => p.get(task.key).reference.state === 'posted');
  assert.equal(calls.filter((c) => c[0] === 'add_task_comment').length, 1);
});

test('remove: a trial row can be dropped, a row of a really commented task cannot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc5-'));
  const client = { callTool: async () => ({ status: 'In Progress', items: [] }) };
  const items = [{ key: 'SBCB2BBS-1', title: 't', app: 'Solution', reference: { state: 'posted', at: '2026-12-09T08:00:00Z', text: 'AI', type: 'bug' } }];
  const acc = createAccuracy({ client, runner: { run: async () => ({}) }, cliFn: async () => '', path: join(dir, 'a.json'), gapMs: 0, items: () => items });
  await acc.refresh();
  await acc.trial({ key: 'SBCB2BBS-2', title: 't2', app: 'Solution', createdAt: '2026-12-09T00:00:00Z', analysis: { comment: 'x' } });
  assert.equal(acc.view().rows.length, 2);
  await assert.rejects(acc.remove('SBCB2BBS-1'), /Chỉ xoá được dòng chấm thử/);
  assert.deepEqual(await acc.remove('SBCB2BBS-2'), { key: 'SBCB2BBS-2' });
  assert.equal(await acc.remove('SBCB2BBS-9'), null);
  assert.deepEqual(acc.view().rows.map((r) => r.key), ['SBCB2BBS-1']);
});
