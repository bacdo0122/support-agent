import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOffice, applyReview } from '../lib/office.mjs';
import { createPipeline } from '../lib/pipeline.mjs';
import { commentTemplateIssue } from '../lib/claude.mjs';

const json = (x) => `báo cáo\n\`\`\`json\n${JSON.stringify(x)}\n\`\`\``;
const GOOD = 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c';
const it = { key: 'SBCB2BBS-9', app: 'Solution', title: 'Giá VP không áp ở checkout' };
const d = { task: { name: 'SBCB2BBS-9', title: it.title, description: '<p>VP không áp</p>', status: 'Todo' }, comments: [], crisp: null, images: [] };
const sources = {
  teamCases: { search: () => [{ key: 'SBCB2BBS-1', app: 'Solution', title: 'VP checkout', symptom: 's', answer: 'Root Cause: draft order' }, { key: 'SBCB2BBS-2', app: 'Solution', title: 'khác', symptom: 's', answer: 'x' }], files: {} },
  learn: { similarCases: () => [], pickLessons: () => [{ app: 'Solution', topic: 'VP', text: 'bài học 1' }, { app: 'Solution', text: 'bài học 2' }], styleExamples: () => [], files: {} },
  packs: { pack: (a) => `\nGÓI ${a}` },
  moduleMap: { note: () => '\nBẢN ĐỒ' },
};

// answers by role, recognised from the system prompt
function fakeRunner(over = {}) {
  const calls = [];
  const runner = {
    calls,
    async run(o) {
      const role = o.appendSystem.includes('LỄ TÂN') ? 'receptionist' : o.appendSystem.includes('Thủ thư của phòng') ? 'librarian'
        : o.appendSystem.includes('KIỂM ĐỊNH độc lập') ? 'reviewer' : o.appendSystem.includes('BIÊN TẬP') ? 'editor' : o.appendSystem.includes('SOÁT comment') ? 'factcheck'
        : o.appendSystem.includes('CHUYÊN GIA của một app') ? 'consult' : o.resume ? 'resume' : 'analyst';
      calls.push({ role, ...o });
      if (over[role]) return over[role](o, calls.filter((c) => c.role === role).length);
      if (role === 'receptionist') return { text: json({ type: 'bug', apps: ['Solution'], crossApp: false, missing: [], summary: 'VP' }), costUsd: 0.01 };
      if (role === 'librarian') return { text: json({ precedents: [{ key: 'SBCB2BBS-1', why: 'cùng VP', use: 'xem draft order' }], lessons: [2], hypotheses: ['kiểm draft order'] }), costUsd: 0.02 };
      if (role === 'analyst') return { text: json({ type: 'bug', confidence: 'high', rootCause: 'theme', solution: 's', comment: 'Root Cause: cũ', reproduced: { state: 'yes', how: '/cart' }, checks: [{ what: 'store', result: 'thấy giá lẻ ở /cart' }] }), costUsd: 1, sessionId: 'sid' };
      if (role === 'factcheck') return { text: json({ comment: o.prompt.split('COMMENT:\n')[1].split('\n\nCĂN CỨ')[0], removed: [], softened: [] }), costUsd: 0 };
      if (role === 'reviewer') return { text: json({ verdict: 'fix', confidence: 'medium', rootCause: 'draft order bỏ VP', claims: [{ claim: 'do theme', verdict: 'corrected', evidence: 'x.ts:1', fix: 'draft order' }] }), costUsd: 0.8 };
      return { text: json({ comment: GOOD }), costUsd: 0.05 };
    },
  };
  return runner;
}

test('a task goes clerk → librarian → specialist → reviewer → editor, all in the case folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const runner = fakeRunner();
  let talk = [];
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir, onMessage: (t) => (talk = t), opts: { splitReview: false } });
  assert.deepEqual(o.steps.map((s) => [s.id, s.state]), [['clerk', 'done'], ['receptionist', 'done'], ['librarian', 'done'], ['analyst', 'done'], ['reviewer', 'done'], ['editor', 'done']]);
  assert.equal(runner.calls.find((c) => c.role === 'receptionist').model, 'haiku');
  assert.match(runner.calls.find((c) => c.role === 'analyst').appendSystem, /Lễ tân đã phân loại[\s\S]*askOtherApp/);
  // librarian: only the picked precedent and lesson reach the specialist, with the app pack and module map
  const analyst = runner.calls.find((c) => c.role === 'analyst');
  assert.match(analyst.appendSystem, /SBCB2BBS-1/);
  assert.doesNotMatch(analyst.appendSystem, /SBCB2BBS-2/);
  assert.match(analyst.appendSystem, /bài học 2/);
  assert.doesNotMatch(analyst.appendSystem, /bài học 1/);
  assert.match(analyst.appendSystem, /GÓI Solution[\s\S]*BẢN ĐỒ/);
  assert.equal(runner.calls.find((c) => c.role === 'librarian').model, 'sonnet');
  assert.equal(runner.calls.find((c) => c.role === 'editor').model, 'sonnet');
  // reviewer corrected the cause and lowered the confidence; the editor wrote the comment
  assert.equal(o.data.rootCause, 'draft order bỏ VP');
  assert.equal(o.data.confidence, 'medium');
  assert.equal(o.data.review.verdict, 'fix');
  assert.equal(o.data.comment, GOOD);
  assert.equal(o.costUsd, 1.88);
  assert.deepEqual(o.escalations, []);
  // the case folder: a few files, each in its sections (lib/taskdir.mjs)
  assert.deepEqual((await readdir(dir)).sort(), ['analysis.json', 'input.md', 'report.md', 'timeline.jsonl']);
  const input = await readFile(join(dir, 'input.md'), 'utf8');
  assert.match(input, /## Task \(Thư ký hồ sơ/);
  assert.match(input, /## Tiền lệ và bài học \(Thủ thư chọn\)/);
  const an = JSON.parse(await readFile(join(dir, 'analysis.json'), 'utf8'));
  assert.deepEqual(Object.keys(an), ['intake', 'analyst', 'review', 'comment', 'final', 'factcheck']);
  assert.equal(an.final.review.verdict, 'fix');
  const timeline = (await readFile(join(dir, 'timeline.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const msgs = timeline.filter((l) => l.kind === 'talk');
  assert.ok(timeline.some((l) => l.kind === 'decision'));
  // Lễ tân and Thủ thư work at the same time: their two notes may come in either order
  assert.deepEqual(msgs.slice(0, 2).map((m) => `${m.from}→${m.to}`).sort(), ['Lễ tân→Chuyên gia Solution', 'Thủ thư→Chuyên gia Solution']);
  assert.deepEqual(msgs.slice(2).map((m) => `${m.from}→${m.to}`), ['Chuyên gia Solution→Kiểm định', 'Kiểm định→Biên tập', 'Biên tập→Giám đốc']);
  // the page gets the same handoffs
  assert.deepEqual(talk.map((m) => `${m.from}→${m.to}`), msgs.map((m) => `${m.from}→${m.to}`));
});

test('when a staff member fails the task still gets through, the old way, and says so', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const runner = fakeRunner({
    librarian: () => ({ text: 'không có json' }),
    reviewer: () => { throw new Error('hết giờ'); },
    editor: () => ({ text: json({ comment: 'Solution: thiếu mục' }) }),
  });
  const o = await runOffice({ it, d, runner, rules: 'R', sources, caseDir: dir, opts: { splitReview: false } });
  assert.deepEqual(o.steps.map((s) => s.state), ['done', 'done', 'failed', 'done', 'failed', 'failed']);
  assert.deepEqual(o.escalations.map((e) => e.kind), ['review']);
  // librarian failed: the specialist still gets the candidates by words
  assert.match(runner.calls.find((c) => c.role === 'analyst').appendSystem, /SBCB2BBS-2/);
  // not reviewed: confidence at most medium; editor failed twice (asked to fix the template once): analyst's comment kept
  assert.equal(o.data.review.verdict, 'unchecked');
  assert.equal(o.data.confidence, 'medium');
  assert.equal(runner.calls.filter((c) => c.role === 'editor').length, 2);
  assert.match(runner.calls.filter((c) => c.role === 'editor')[1].prompt, /chưa đúng template/);
  assert.match(o.data.comment, /^Root Cause: cũ\nSolution: /, 'analyst comment kept, put under the 4 sections');
  assert.equal(o.data.commentFit, 'auto');
  const decisions = (await readFile(join(dir, 'timeline.jsonl'), 'utf8')).split('\n').filter((l) => l.includes('"kind":"decision"')).join('\n');
  assert.match(decisions, /Thủ thư lỗi/);
  assert.match(decisions, /Kiểm định lỗi/);
  assert.match(decisions, /giữ comment của chuyên gia/);
});

test('no analysis: reviewer and editor are skipped', async () => {
  const o = await runOffice({ it, d, runner: fakeRunner({ analyst: () => ({ text: 'không có json' }) }), rules: 'R', sources });
  assert.equal(o.data, null);
  assert.deepEqual(o.steps.slice(3).map((s) => s.state), ['failed', 'skipped', 'skipped']);
  assert.deepEqual(o.escalations.map((e) => e.kind), ['failed']);
});

test('applyReview: question verdicts, wrong verdict forces low confidence, needs merged', () => {
  const { data, verify } = applyReview({ confidence: 'high', needs: ['a'], questions: [{ q: 'x' }] }, {
    verdict: 'wrong', confidence: 'high', needs: ['a', 'b'],
    questions: [{ q: 'x', verdict: 'corrected', answer: 'y' }, { q: 'z', verdict: 'unsure', answer: '?' }], missed: ['z'],
  });
  assert.equal(data.confidence, 'low');
  assert.deepEqual(data.needs, ['a', 'b']);
  assert.deepEqual(data.questions.map((q) => q.verified), [true, false]);
  assert.deepEqual([verify.corrected, verify.unsure, verify.missed], [1, 1, ['z']]);
  assert.deepEqual(data.review.changed, ['questions']);
});

test('commentTemplateIssue', () => {
  assert.equal(commentTemplateIssue(GOOD), '');
  assert.equal(commentTemplateIssue('Solution: b\nRoot Cause: a\nResult: d\nTechnical Details: c'), 'sai thứ tự mục');
  assert.match(commentTemplateIssue('Root Cause: a'), /thiếu Solution/);
});

test('pipeline with the office: the card gets the staff steps and the edited comment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-pipe-'));
  const p = createPipeline({
    loadTask: async () => d, statePath: join(dir, 'p.json'), bus: { post() {} }, runner: fakeRunner(), autoAnalyze: true,
    client: { callTool: async () => ({}) }, office: { sources, caseRoot: join(dir, 'cases'), splitReview: false },
  });
  await p.load();
  p.offer({ ...it, priority: '', due: '', reporter: '' });
  for (let i = 0; i < 50 && p.get(it.key).state !== 'review'; i++) await new Promise((r) => setTimeout(r, 10));
  const x = p.get(it.key);
  assert.equal(x.state, 'review');
  assert.equal(x.comment.text, GOOD);
  assert.equal(x.office.length, 6);
  assert.equal(x.caseDir, join(dir, 'cases', it.key));
  assert.ok(JSON.parse(await readFile(join(x.caseDir, 'analysis.json'), 'utf8')).review);
});

test('cross-app: the specialist asks the other app, gets the answer and updates in the same session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const runner = fakeRunner({
    analyst: () => ({ text: json({ type: 'bug', confidence: 'medium', rootCause: 'chưa rõ', askOtherApp: [{ app: 'Quote', question: 'Quote lấy giá từ đâu?' }, { app: 'Solution', question: 'tự hỏi mình' }] }), costUsd: 1, sessionId: 'sid' }),
    consult: () => ({ text: json({ answer: 'Quote chỉ lấy giá Shopify', evidence: 'q.ts:9', confidence: 'high' }), costUsd: 0.5 }),
    resume: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'Quote không đọc giá B2B', comment: 'Root Cause: x' }), costUsd: 0.3, sessionId: 'sid' }),
  });
  const o = await runOffice({ it, d, runner, rules: 'R', sources, caseDir: dir, opts: { splitReview: false } });
  assert.deepEqual(o.steps.map((s) => s.id), ['clerk', 'receptionist', 'librarian', 'analyst', 'consult:Quote', 'followup', 'reviewer', 'editor']);
  assert.equal(o.steps.find((s) => s.id === 'consult:Quote').name, 'Chuyên gia Quote');
  assert.equal(runner.calls.filter((c) => c.role === 'consult').length, 1, 'no question to its own app');
  assert.match(runner.calls.find((c) => c.role === 'consult').prompt, /Quote lấy giá từ đâu/);
  const resume = runner.calls.find((c) => c.role === 'resume');
  assert.equal(resume.resume, 'sid');
  assert.match(resume.prompt, /Quote chỉ lấy giá Shopify/);
  assert.equal(o.data.consults[0].answer, 'Quote chỉ lấy giá Shopify');
  assert.equal(o.data.askOtherApp, undefined);
  assert.equal(JSON.parse(await readFile(join(dir, 'analysis.json'), 'utf8')).consults[0].app, 'Quote');
});

test('reviewer says wrong: the case goes back to the specialist once, then a second review', async () => {
  let reviews = 0;
  const runner = fakeRunner({
    reviewer: () => (++reviews === 1
      ? { text: json({ verdict: 'wrong', confidence: 'low', claims: [{ claim: 'do theme', verdict: 'wrong', evidence: 'x', fix: 'draft order' }] }), costUsd: 0.5 }
      : { text: json({ verdict: 'ok', confidence: 'high', claims: [{ claim: 'draft order', verdict: 'confirmed' }] }), costUsd: 0.5 }),
    resume: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'draft order', comment: 'Root Cause: y' }), costUsd: 0.4, sessionId: 'sid' }),
  });
  const o = await runOffice({ it, d, runner, rules: 'R', sources, opts: { splitReview: false } });
  assert.deepEqual(o.steps.map((s) => s.id), ['clerk', 'receptionist', 'librarian', 'analyst', 'reviewer', 'redo', 'review2', 'editor']);
  assert.match(runner.calls.find((c) => c.role === 'resume').prompt, /KIỂM ĐỊNH TRẢ HỒ SƠ[\s\S]*do theme[\s\S]*draft order/);
  assert.equal(o.data.rootCause, 'draft order');
  assert.equal(o.data.review.verdict, 'ok');
  assert.deepEqual(o.escalations, []);
});

test('over budget: no extra work, it goes to you instead', async () => {
  const runner = fakeRunner({
    analyst: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'a', askOtherApp: [{ app: 'Lock', question: '?' }] }), costUsd: 5, sessionId: 'sid' }),
    reviewer: () => ({ text: json({ verdict: 'wrong', confidence: 'low', claims: [] }), costUsd: 1 }),
  });
  const o = await runOffice({ it, d, runner, rules: 'R', sources, budgetUsd: 2 });
  assert.equal(runner.calls.filter((c) => c.role === 'consult' || c.role === 'resume').length, 0);
  assert.deepEqual(o.escalations.map((e) => e.kind), ['budget', 'cross-app', 'budget', 'review']);
  assert.match(o.escalations[0].text, /ngân sách \$2/);
});

test('live progress: tool calls of a step are counted and the last 10 kept, newest first', async () => {
  const seen = [];
  const runner = fakeRunner({
    analyst: (o) => {
      for (let i = 0; i < 12; i++) o.onEvent({ tool: 'Read', input: { file_path: `/x/f${i}.ts` }, sub: i === 11 });
      return { text: json({ type: 'bug', confidence: 'high', rootCause: 'a' }), costUsd: 1, sessionId: 'sid' };
    },
  });
  const o = await runOffice({ it, d, runner, rules: 'R', sources, onStep: (steps, opt) => opt?.live && seen.push(steps.find((s) => s.id === 'analyst').tools) });
  const a = o.steps.find((s) => s.id === 'analyst');
  assert.equal(a.tools, 12);
  assert.equal(a.recent.length, 10);
  assert.equal(a.recent[0].text, '↳ Đọc f11.ts');
  assert.equal(a.recent[9].text, 'Đọc f2.ts');
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(runner.calls.find((c) => c.role === 'librarian').onEvent, undefined, 'no-tool staff do not stream');
});

test('receptionist and librarian start together; the specialist waits for both', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const order = [];
  const slow = (role, ms, text) => async () => {
    order.push(`${role}:start`);
    await new Promise((r) => setTimeout(r, ms));
    order.push(`${role}:end`);
    return { text, costUsd: 0 };
  };
  const runner = fakeRunner({
    receptionist: slow('receptionist', 30, json({ type: 'bug', apps: ['Solution'], crossApp: false, missing: [], summary: 'VP' })),
    librarian: slow('librarian', 30, json({ precedents: [{ key: 'SBCB2BBS-1', why: 'w', use: 'u' }], lessons: [], hypotheses: [] })),
    analyst: async () => (order.push('analyst'), { text: json({ type: 'bug', confidence: 'high', rootCause: 'r', solution: 's', comment: 'c' }), sessionId: 'sid' }),
  });
  await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir });
  assert.deepEqual(order.slice(0, 2).sort(), ['librarian:start', 'receptionist:start']);
  assert.ok(order.indexOf('analyst') > order.indexOf('receptionist:end') && order.indexOf('analyst') > order.indexOf('librarian:end'));
});

const simpleQuestion = (o) => ({ text: json({ type: 'question', apps: ['Solution'], crossApp: false, missing: [], simple: true, summary: 'hỏi cách dùng', ...o }), costUsd: 0.01 });

test('fast lane: a simple question with a precedent goes from the specialist straight to the editor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const runner = fakeRunner({
    receptionist: () => simpleQuestion(),
    analyst: () => ({ text: json({ type: 'question', confidence: 'high', rootCause: 'r', solution: 's', comment: 'c', questions: [{ q: 'q', answer: 'a', verified: true, evidence: 'SBCB2BBS-1' }] }), costUsd: 0.5, sessionId: 'sid' }),
  });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir });
  assert.match(runner.calls.find((c) => c.role === 'analyst').appendSystem, /LÀN NHANH/);
  assert.ok(!runner.calls.some((c) => c.role === 'reviewer'), 'no reviewer');
  assert.deepEqual(o.steps.find((s) => s.id === 'reviewer').state, 'skipped');
  assert.equal(o.data.review.verdict, 'fast');
  assert.equal(o.data.confidence, 'high', 'not lowered: the fast lane is a choice, not a failed review');
  assert.deepEqual(o.escalations, []);
  assert.equal(o.data.comment, GOOD);
});

test('fast lane is left when the specialist says it is not simple, or there is no precedent / it is not a simple question', async () => {
  const run = async (over, src = sources) => {
    const runner = fakeRunner(over);
    const o = await runOffice({ it, d, runner, rules: 'RULES', sources: src, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
    return { runner, o };
  };
  // the specialist sends it back to the normal lane
  let { runner } = await run({ receptionist: () => simpleQuestion(), analyst: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r', comment: 'c', notSimple: true, notSimpleWhy: 'thật ra là bug' }), sessionId: 'sid' }) });
  assert.ok(runner.calls.some((c) => c.role === 'reviewer'));
  // not marked simple by the receptionist
  ({ runner } = await run({ receptionist: () => simpleQuestion({ simple: false }) }));
  assert.doesNotMatch(runner.calls.find((c) => c.role === 'analyst').appendSystem, /LÀN NHANH/);
  assert.ok(runner.calls.some((c) => c.role === 'reviewer'));
  // no precedent picked
  ({ runner } = await run({ receptionist: () => simpleQuestion(), librarian: () => ({ text: json({ precedents: [], lessons: [], hypotheses: [] }) }) }));
  assert.ok(runner.calls.some((c) => c.role === 'reviewer'));
  // medium confidence → reviewed
  ({ runner } = await run({ receptionist: () => simpleQuestion(), analyst: () => ({ text: json({ type: 'question', confidence: 'medium', rootCause: 'r', comment: 'c' }), sessionId: 'sid' }) }));
  assert.ok(runner.calls.some((c) => c.role === 'reviewer'));
});

const storefrontBug = () => ({ text: json({ type: 'bug', apps: ['Solution'], crossApp: false, missing: [], storefront: true, simple: true, summary: 'giá không hiện' }), costUsd: 0.01 });

test('storefront bug: the specialist must check the store; one more turn in the same session if it did not', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const runner = fakeRunner({
    receptionist: storefrontBug,
    analyst: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r', comment: 'c', checks: [{ what: 'store', result: 'không cần vì đã rõ từ code' }] }), sessionId: 'sid' }),
    resume: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r2', comment: 'c', checks: [{ what: 'store', result: 'Dawn · Solution ✅ · tái hiện được ở /products/a' }] }), sessionId: 'sid' }),
  });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir });
  const analyst = runner.calls.find((c) => c.role === 'analyst');
  assert.match(analyst.appendSystem, /LỖI TRÊN STOREFRONT → BẮT BUỘC/);
  assert.doesNotMatch(analyst.appendSystem, /LÀN NHANH/, 'a storefront bug is never in the fast lane');
  const again = runner.calls.find((c) => c.role === 'resume');
  assert.equal(again.resume, 'sid');
  assert.match(again.prompt, /check-boss-store/);
  assert.equal(o.steps.find((s) => s.id === 'followup:store').state, 'done');
  assert.ok(runner.calls.some((c) => c.role === 'reviewer'));
  assert.ok(!o.escalations.some((e) => e.kind === 'store'));
});

test('storefront bug still not checked after the extra turn → a decision for you; checked first time → no extra turn', async () => {
  let runner = fakeRunner({ receptionist: storefrontBug, analyst: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r', comment: 'c', checks: [] }), sessionId: 'sid' }), resume: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r', comment: 'c', checks: [] }), sessionId: 'sid' }) });
  let o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  assert.ok(o.escalations.some((e) => e.kind === 'store'));
  runner = fakeRunner({ receptionist: storefrontBug, analyst: () => ({ text: json({ type: 'bug', confidence: 'high', rootCause: 'r', comment: 'c', checks: [{ what: 'store', result: 'Lock ❌ app embed chưa bật' }] }), sessionId: 'sid' }) });
  o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  assert.ok(!runner.calls.some((c) => c.role === 'resume'));
  assert.ok(!o.steps.some((s) => s.id === 'followup:store'));
});

test('Kiểm định: knows the sign-in + tag permission, reads store JSON by URL, has an "ask" verdict for customer decisions', async () => {
  const { REVIEW_RULES, editorRules } = await import('../lib/office.mjs');
  const { LOGIN_EMAIL, analyzeRules } = await import('../lib/claude.mjs');
  assert.ok(REVIEW_RULES.includes(`THÊM TAG cho đúng khách ${LOGIN_EMAIL}`));
  assert.match(REVIEW_RULES, /đừng chấm "wrong" vì lý do đó/);
  assert.match(REVIEW_RULES, /fill đúng/, 'the same sign-in steps as the specialist');
  assert.match(REVIEW_RULES, /\/collections\/<handle>\/products\.json.*KHÔNG gọi fetch/);
  assert.match(REVIEW_RULES, /"ask" \(khách cần chốt/);
  assert.match(editorRules(), /"ask" \(khách cần chốt\).*câu hỏi ngắn/);
  assert.match(REVIEW_RULES, /Không dùng "ask" cho phương án\/workaround chỉ phụ thuộc tình trạng store/);
  assert.match(editorRules(), /lời khuyên có điều kiện "Nếu <tình trạng> thì <làm gì>"/);
  assert.match(editorRules(), /đúng thứ tự và đúng ý các câu khách hỏi/);
  assert.match(editorRules(), /BẮT BUỘC[^\n]*do đội phát triển quyết định/);
  assert.match(editorRules(), /Result CHỈ còn việc đang thật sự chờ/);
  assert.doesNotMatch(editorRules(), /Result nêu các trang/);
  // the specialist keeps the same sign-in text, plus the JSON rule
  const a = analyzeRules({ title: 'Bug: giá B2B', description: '' });
  assert.ok(a.includes(`Đăng nhập tài khoản khách bằng email support ${LOGIN_EMAIL}`));
  assert.match(a, /KHÔNG gọi fetch\(\)\/XHR trong evaluate_script/);
  // a customer decision is kept as such in the review
  const { data } = applyReview({ confidence: 'medium' }, { verdict: 'ok', claims: [{ claim: 'Retail → /collections/all', kind: 'workaround', verdict: 'ask', fix: 'Nút Retail dẫn tới trang nào?' }] });
  assert.equal(data.review.claims[0].verdict, 'ask');
});

test('"do đội phát triển quyết định" only when every way (setting, module, DevHub, custom for the shop) was ruled out', async () => {
  const { devTeamIssue, applyReview, editorRules } = await import('../lib/office.mjs');
  const { ANALYZE_RULES } = await import('../lib/claude.mjs');
  assert.match(ANALYZE_RULES, /BẮT BUỘC có một mục option "custom riêng shop"/);
  assert.match(ANALYZE_RULES, /"missingFeature":null/);
  const gap = { solutionCheck: { missingFeature: 'ẩn giá trong thẻ theo tag' } };
  assert.match(devTeamIssue('Solution: hiện chưa có.', gap), /^thiếu câu/);
  assert.equal(devTeamIssue('Solution: hiện chưa có, thêm được hay không do đội phát triển quyết định.', gap), '');
  assert.match(devTeamIssue('… do đội phát triển quyết định', { solutionCheck: { missingFeature: null } }), /^không được/);
  assert.equal(devTeamIssue('Solution: bật setting X', {}), '');
  // the reviewer's solutionCheck without the field keeps the specialist's conclusion; an explicit null clears it
  assert.equal(applyReview(gap, { solutionCheck: { verify: [] } }).data.solutionCheck.missingFeature, 'ẩn giá trong thẻ theo tag');
  assert.equal(applyReview(gap, { solutionCheck: { missingFeature: null } }).data.solutionCheck.missingFeature, null);
  assert.match(editorRules(), /missingFeature null: KHÔNG viết/);
});

test('soát comment: a sentence with no checked basis is dropped from the editor\'s comment; a broken result keeps the editor\'s', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'));
  const withPlan = GOOD.replace(/\nResult:/, ' Store đã có gói Platinum.\nResult:');
  const runner = fakeRunner({
    editor: () => ({ text: json({ comment: withPlan }), costUsd: 0.05 }),
    factcheck: (o) => {
      assert.match(o.prompt, /Store đã có gói Platinum/);
      assert.match(o.prompt, /"verdict": "corrected"/, 'the claims are the basis');
      return { text: json({ comment: GOOD, removed: [{ text: 'Store đã có gói Platinum.', why: 'không có căn cứ' }], softened: [] }), costUsd: 0.03 };
    },
  });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir });
  assert.equal(o.data.comment, GOOD);
  assert.equal(o.data.factCheck.removed.length, 1);
  assert.match(o.steps.find((s) => s.id === 'editor').note, /soát: bỏ 1, sửa 0/);
  const bad = fakeRunner({ editor: () => ({ text: json({ comment: withPlan }) }), factcheck: () => ({ text: json({ comment: 'Root Cause: x', removed: [{ text: 'a' }] }) }) });
  const o2 = await runOffice({ it, d, runner: bad, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  assert.equal(o2.data.comment, withPlan, 'the check broke the template: the editor\'s comment stays');
  assert.match(o2.steps.find((s) => s.id === 'editor').note, /soát lỗi/);
});

test('hồ sơ store: read from the storefront HTML, given to the specialist and the reviewer', async () => {
  const { parseStorefront, profileText, readShopProfile } = await import('../lib/shopprofile.mjs');
  const html = `<script>Shopify.theme = {"name":"Live","id":12,"schema_name":"Dawn","schema_version":"15.0","theme_store_id":887,"role":"main"};</script>
<script id="bss-b2b-config-data">var BSS_B2B = {}; BSS_B2B.version = 5; BSS_B2B.planCode = "platinum";
BSS_B2B.shopModules = JSON.parse('[{"code":"cp","status":1},{"code":"form","status":1},{"code":"pl","status":0}]');
if (Array.isArray(BSS_B2B.shopModules)) { BSS_B2B.shopModules = BSS_B2B.shopModules.map((m) => ({ ...m, message: 'Skipped for guest visitors by Optimize B2B script loading setting' })); }</script>`;
  const p = parseStorefront(html, 'https://shop.example/password');
  assert.deepEqual([p.password, p.solution.version, p.solution.plan, p.solution.on, p.solution.off, p.solution.guestPayload, p.theme.name], [true, 5, 'platinum', ['cp', 'form'], ['pl'], false, 'Live']);
  const t = profileText({ domain: 'a.myshopify.com', at: 'x', ...p, accounts: 'unknown' });
  assert.match(t, /script v5 · gói platinum/);
  assert.match(t, /Module BẬT: Custom Pricing, Registration Forms/);
  assert.match(t, /Module TẮT: Price Lists/);
  assert.match(t, /logged-in customers only" đang BẬT/);
  assert.match(parseStorefront('<script src="//cdn/bss-b2b-v5.js"></script>').solution.guestNoConfig ? 'x' : '', /x/);
  // one GET, redirects followed; /account/login tells the account kind
  const fetchImpl = async (url, o) => url.endsWith('/account/login')
    ? { status: 302, headers: { get: () => 'https://shopify.com/123/account?locale=en' } }
    : { ok: true, status: 200, url: 'https://shop.example/', text: async () => html };
  const live = await readShopProfile('a.myshopify.com', { fetchImpl });
  assert.equal(live.accounts, 'new');
  assert.equal(await readShopProfile('not a domain'), null);
  const runner = fakeRunner();
  await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')), opts: { shopProfile: { domain: 'a.myshopify.com', at: 'x', ...p, accounts: 'new' } } });
  for (const role of ['analyst', 'reviewer']) assert.match(runner.calls.find((c) => c.role === role).appendSystem, /Hồ sơ store a\.myshopify\.com[\s\S]*script v5/);
});

test('báo sớm: a storefront with a password and none in the task → told at the start; a password typed meanwhile goes to the specialist when it asks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-pipe-'));
  const events = [];
  const shop = 'born.myshopify.com';
  const dd = { ...d, task: { ...d.task, description: `<p>Store ${shop}: giá lộ trong page source</p>` } };
  let release;
  const gate = new Promise((r) => (release = r));
  const runner = fakeRunner({
    analyst: async () => {
      await gate; // you type the password while the specialist works
      return { text: json({ type: 'question', confidence: 'medium', rootCause: 'x', solution: 's', comment: GOOD, needsAccess: { kind: 'storefront-password', store: shop, why: 'xem thẻ' } }), costUsd: 1, sessionId: 'sid' };
    },
  });
  const p = createPipeline({
    loadTask: async () => dd, statePath: join(dir, 'p.json'), bus: { post: (e) => events.push(e) }, runner, autoAnalyze: true,
    client: { callTool: async () => ({}) },
    office: { sources, caseRoot: join(dir, 'cases'), readProfile: async (dom) => ({ domain: dom, at: 'x', password: true, solution: { version: 5, plan: 'platinum', on: ['cp'], off: [] } }) },
  });
  await p.load();
  p.offer({ ...it, priority: '', due: '', reporter: '' });
  for (let i = 0; i < 50 && !p.get(it.key).accessEarly; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.get(it.key).shopProfile.solution.plan, 'platinum');
  assert.ok(events.some((e) => e.title === 'Storefront đang đặt password' && e.detail.includes(shop)));
  p.giveEarlyPassword(it.key, 'hunter2');
  assert.ok(p.get(it.key).accessEarly.received);
  assert.ok(!JSON.stringify(p.get(it.key)).includes('hunter2'), 'never on the card');
  release();
  for (let i = 0; i < 100 && !runner.calls.some((c) => c.role === 'resume'); i++) await new Promise((r) => setTimeout(r, 10));
  const sent = runner.calls.find((c) => c.role === 'resume');
  assert.ok(sent, 'the password went to the same session');
  assert.match(sent.prompt, /hunter2/);
  assert.equal(sent.resume, 'sid');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!(await readFile(join(dir, 'p.json'), 'utf8')).includes('hunter2'), 'never saved');
});

test('Question (Mattermost): answered straight, no 4-section template (editor, check, draft, chạy thử)', async () => {
  const { isDirectTask, directIssue } = await import('../lib/claude.mjs');
  const { shadowDecision } = await import('../lib/shadow.mjs');
  assert.equal(isDirectTask('Question (Mattermost): Giá bị lộ trong script'), true);
  assert.equal(isDirectTask('Giá VP không áp'), false);
  assert.match(directIssue('Root Cause: x\nSolution: y'), /không dùng template/);
  const DIRECT = 'Chào bạn, team đã kiểm tra trên store của bạn (B2B Solution phiên bản 5):\n1. Có setting không: hiện chưa có.\n2. Hướng xử lý:\n- đặt giá lẻ, giá sỉ qua Price List.';
  assert.equal(directIssue(DIRECT), '');
  const mm = { ...it, title: 'Question (Mattermost): giá lộ trong page source' };
  const runner = fakeRunner({ editor: (o) => (assert.match(o.appendSystem, /TASK NÀY LÀ "Question \(Mattermost\)"/), { text: json({ comment: DIRECT }), costUsd: 0.05 }) });
  const o = await runOffice({ it: mm, d, runner, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  assert.equal(o.data.comment, DIRECT);
  assert.equal(o.data.commentStyle, 'direct');
  assert.match(o.steps.find((s) => s.id === 'editor').note, /^đúng template/);
  const sh = shadowDecision({ analysis: { ...o.data, confidence: 'high' } });
  assert.ok(!sh.block.some((b) => /comment/.test(b)), sh.block.join('; '));
  // a normal task with the same comment is still sent back to the template
  assert.match(shadowDecision({ analysis: { comment: DIRECT, confidence: 'high' } }).block.join(';'), /comment/);
});

test('quy trình theo loại lỗi: the receptionist picks an approved one; the specialist and the reviewer get all of it', async () => {
  const { createPlaybooks } = await import('../lib/playbooks.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'pb-'));
  const pb = createPlaybooks({ dir });
  const base = { app: 'Solution', symptoms: 'giá B2B không áp', checks: [{ n: 1, check: 'module CP bật', how: 'hồ sơ store' }, { n: 2, check: 'tag khách khớp rule', how: 'rule JSON' }], causes: [{ cause: 'tag sai', signs: 'x', fix: 'sửa tag' }], escalate: ['cần custom'], lessons: [], cases: ['SBCB2BBS-9', 'SBCB2BBS-1'] };
  await pb.addDrafts([{ id: 'sol-price', title: 'Giá B2B không áp', ...base }, { id: 'sol-form', title: 'Form không hiện', ...base }]);
  await pb.act('sol-price', 'approve');
  assert.deepEqual((await pb.approved()).map((p) => p.id), ['sol-price'], 'drafts are not used');
  await pb.addDrafts([{ id: 'sol-price', title: 'ghi đè?', ...base }]);
  assert.equal((await pb.load()).find((p) => p.id === 'sol-price').title, 'Giá B2B không áp', 'a decided one is not overwritten');
  const runner = fakeRunner({
    receptionist: (o) => {
      assert.match(o.appendSystem, /sol-price \[Solution\]: Giá B2B không áp/);
      assert.doesNotMatch(o.appendSystem, /sol-form/);
      return { text: json({ type: 'bug', apps: ['Solution'], missing: [], summary: 'VP', playbooks: ['sol-price', 'made-up'] }), costUsd: 0.01 };
    },
  });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources: { ...sources, playbooks: pb }, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  const an = runner.calls.find((c) => c.role === 'analyst').appendSystem;
  assert.match(an, /### Giá B2B không áp[\s\S]*1\. module CP bật — cách kiểm: hồ sơ store[\s\S]*"playbook":\{"id"/);
  assert.match(an, /Tiền lệ: SBCB2BBS-1/);
  assert.doesNotMatch(an, /Tiền lệ: SBCB2BBS-9/, 'the task itself is not its own precedent');
  assert.match(runner.calls.find((c) => c.role === 'reviewer').appendSystem, /đối chiếu analysis\.playbook\.steps[\s\S]*### Giá B2B không áp/);
  assert.deepEqual(o.data.intake.playbooks, ['sol-price'], 'an id not in the list is dropped');
  assert.deepEqual(o.data.playbooksUsed, [{ id: 'sol-price', title: 'Giá B2B không áp', checks: 2 }]);
});

test('tái hiện lỗi: the reviewer may set it, and a comment on an unreproduced bug must hedge the root cause', async () => {
  const { applyReview, reproIssue, editorRules, editorPrompt, REVIEW_RULES } = await import('../lib/office.mjs');
  assert.match(REVIEW_RULES, /Đã tái hiện lỗi/);
  assert.match(editorRules(), /Nhiều khả năng/);
  const bug = { type: 'bug', rootCause: 'r', reproduced: { state: 'blocked' } };
  assert.match(reproIssue('Root Cause: do theme ghi đè giá.', bug), /^không được/);
  assert.equal(reproIssue('Root Cause: Nhiều khả năng do theme. Cần xác minh: password storefront.', bug), '');
  assert.equal(reproIssue('Root Cause: do theme.', { type: 'question' }), '');
  assert.match(editorPrompt('K', bug), /"ok": false/);
  const { data } = applyReview(bug, { verdict: 'fix', reproduced: { state: 'yes', how: 'thấy ở /cart' }, claims: [] });
  assert.deepEqual([data.reproduced.state, data.reproduced.by, data.review.changed], ['yes', 'Kiểm định', ['reproduced']]);
  assert.equal(applyReview(bug, { verdict: 'ok', reproduced: { state: 'maybe' } }).data.reproduced.state, 'blocked', 'unknown state ignored');
});

test('chưa chắc đã deploy: code mới phải kiểm deploy, câu trả lời dựa vào claim unsure không được xác nhận, bản EN không khẳng định điều chưa chắc', async () => {
  const { REVIEW_RULES, editorRules, FACTCHECK_RULES } = await import('../lib/office.mjs');
  const { CLAIM_RULES } = await import('../lib/claude.mjs');
  assert.match(CLAIM_RULES, /app \(code mới\)/);
  assert.match(REVIEW_RULES, /đã chạy trên production/);
  assert.match(REVIEW_RULES, /PHỤ THUỘC/);
  assert.match(editorRules(), /PHẦN GỬI KHÁCH/);
  assert.match(editorRules(), /rồi mới gửi khách/);
  assert.match(FACTCHECK_RULES, /SOÁT RIÊNG PHẦN GỬI KHÁCH/);
});

test('luật độ chính xác 08/12: deploy chỉ cho tính năng mới, lời khách kể không phải sự thật, chia theo version, hồ sơ store nói rõ version và điều chưa biết', async () => {
  const { REVIEW_RULES } = await import('../lib/office.mjs');
  const { CLAIM_RULES } = await import('../lib/claude.mjs');
  const { profileText } = await import('../lib/shopprofile.mjs');
  assert.match(CLAIM_RULES, /commit ĐẦU TIÊN/);
  assert.match(CLAIM_RULES, /KHÔNG rào/);
  assert.match(CLAIM_RULES, /lời khách kể về cấu hình/);
  assert.match(CLAIM_RULES, /version app\/checkout/);
  assert.match(REVIEW_RULES, /git log -S/);
  assert.match(REVIEW_RULES, /Lời khách kể về cấu hình và version/);
  const known = profileText({ domain: 'a.myshopify.com', at: 'x', solution: { version: 5, plan: 'pro', on: ['sr'], off: [], guestPayload: true }, accounts: 'unknown' });
  assert.match(known, /store chạy script v5/);
  assert.match(known, /CHƯA BIẾT/);
  const unknown = profileText({ domain: 'a.myshopify.com', at: 'x', error: 'HTTP 503' });
  assert.match(unknown, /chưa biết store chạy v3 hay v5/);
  const guest = profileText({ domain: 'a.myshopify.com', at: 'x', solution: { version: null, guestNoConfig: true }, accounts: 'unknown' });
  assert.match(guest, /chưa biết store chạy v3 hay v5/);
});

test('dev store: môi trường dev được kiểm, chỉ khi chạy được mới bật cờ guard và đưa hướng dẫn cho Chuyên gia + Kiểm định', async () => {
  const { checkDevEnv, devStoreText, devEnvLine, DEV_ENV, devChecksOf } = await import('../lib/devstore.mjs');
  const up = async () => ({ status: 200 });
  const exec = async (_bin, args) => ({ stdout: args.includes('--abbrev-ref') ? 'feature/x\n' : args.includes('status') ? ' M a.ts\n M b.ts\n' : args.includes('rev-list') ? '3\n' : 'abc1234\n' });
  const profile = async (dom) => ({ domain: dom, at: 'x', solution: { version: 5, plan: 'pro', on: ['sr'], off: [], guestPayload: true }, accounts: 'unknown' });
  const good = await checkDevEnv({ fetchImpl: up, exec, readProfile: profile, now: () => 'T' });
  assert.deepEqual([good.ok, good.commit, good.branch, good.dirty, good.behind], [true, 'abc1234', 'feature/x', 2, 3]);
  assert.match(devEnvLine(good), /abc1234.*2 file sửa dở.*trễ 3 commit/);
  const down = await checkDevEnv({ fetchImpl: async (u) => { if (String(u).includes(':4066')) throw new Error('refused'); return { status: 200 }; }, exec, readProfile: profile });
  assert.equal(down.ok, false);
  assert.deepEqual(down.problems, ['cổng 4066 (backend (apps/backend)) không phản hồi']);
  const noStore = await checkDevEnv({ fetchImpl: up, exec, readProfile: async (d) => ({ domain: d, error: 'HTTP 503' }) });
  assert.match(noStore.problems.join(), /không đọc được storefront/);
  assert.match(devStoreText(good), /dev-bac-dv-store[\s\S]*chỉ store này được thao tác GHI[\s\S]*commit abc1234[\s\S]*devStoreChecks/);
  assert.match(devStoreText(down), /KHÔNG dùng được[\s\S]*chưa kiểm trên dev store/);
  assert.equal(devStoreText(null), '');
  assert.deepEqual(DEV_ENV, { BOSS_GUARD_DEVSTORE: '1' });
  assert.equal(devChecksOf({ devStoreChecks: [{ question: 'q', result: 'r' }, null, {}] }).length, 1);

  // office: the specialist and the reviewer both see the block, and the env reaches their runs
  const runner = fakeRunner();
  await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')), env: DEV_ENV, opts: { devStore: good } });
  for (const role of ['analyst', 'reviewer']) {
    const c = runner.calls.find((x) => x.role === role);
    assert.match(c.appendSystem, /Dev store để kiểm chứng/, role);
    assert.deepEqual(c.env, DEV_ENV, role);
  }
  const r2 = fakeRunner();
  await runOffice({ it, d, runner: r2, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')), opts: { devStore: down } });
  assert.match(r2.calls.find((x) => x.role === 'analyst').appendSystem, /KHÔNG dùng được/);
  assert.equal(r2.calls.find((x) => x.role === 'analyst').env, undefined, 'no guard flag when the environment is down');
  const r3 = fakeRunner();
  await runOffice({ it, d, runner: r3, rules: 'RULES', sources, caseDir: await mkdtemp(join(tmpdir(), 'office-')) });
  assert.doesNotMatch(r3.calls.find((x) => x.role === 'analyst').appendSystem, /Dev store/);
});

test('dev store: pipeline chỉ kiểm môi trường và bật cờ khi setting bật; lần thử chưa dọn hạ độ chắc; check "dev store" không tính là đã kiểm store khách', async () => {
  const { evidenceConfidence } = await import('../lib/confidence.mjs');
  const { storeChecked } = await import('../lib/office.mjs');
  const base = { type: 'question', review: { verdict: 'ok', claims: [{ claim: 'a', kind: 'app', verdict: 'confirmed' }], changed: [] } };
  assert.equal(evidenceConfidence(base).level, 'high');
  const un = evidenceConfidence({ ...base, devStoreChecks: [{ question: 'q', result: 'r', restored: false }] });
  assert.deepEqual([un.level, un.reasons[0].text], ['medium', '1 lần thử trên dev store chưa dọn']);
  assert.equal(evidenceConfidence({ ...base, devStoreChecks: [{ question: 'q', result: 'r', restored: true }] }).level, 'high');
  assert.equal(storeChecked({ checks: [{ what: 'dev store', result: 'thấy rule áp' }] }), false);
  assert.equal(storeChecked({ checks: [{ what: 'store', result: 'thấy lỗi' }] }), true);

  for (const on of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'office-'));
    const runner = fakeRunner();
    let asked = 0;
    const p = createPipeline({
      loadTask: async () => d, statePath: join(dir, 'p.json'), bus: { post: () => {} }, runner, autoAnalyze: true, client: { callTool: async () => ({}) },
      office: { sources, caseRoot: join(dir, 'cases'), devStore: () => on, checkDevEnv: async () => (asked++, { ok: true, at: 'T', problems: [], commit: 'abc1234', branch: 'm', dirty: 0, behind: 0, profile: null }) },
    });
    await p.load();
    p.offer({ ...it, priority: '', due: '', reporter: '' });
    for (let i = 0; i < 300 && !runner.calls.some((c) => c.role === 'reviewer'); i++) await new Promise((r) => setTimeout(r, 10));
    const analyst = runner.calls.find((c) => c.role === 'analyst');
    assert.equal(asked, on ? 1 : 0);
    assert.equal(analyst.env?.BOSS_GUARD_DEVSTORE, on ? '1' : undefined);
    assert.equal(Boolean(p.get(it.key).devStore), on);
  }
});

test('subSummary: wall time is the union of subagent intervals', async () => {
  const { subSummary } = await import('../lib/claude.mjs');
  const r = subSummary([{ description: 'a', seconds: 10, startMs: 0, endMs: 10000, tools: 3 }, { description: 'b', seconds: 8, startMs: 2000, endMs: 10000, tools: 1 }, { description: 'c', seconds: 5, startMs: 20000, endMs: 25000, tools: 0 }]);
  assert.equal(r.count, 3);
  assert.equal(r.sumSeconds, 23);
  assert.equal(r.wallSeconds, 15);
  assert.equal(subSummary(null).count, 0);
});

test('mergeLanes: claims joined, worst verdict, lowest confidence, needs deduped', async () => {
  const { mergeLanes, laneNotConfirmed, reconcilePrompt, CODE_KINDS } = await import('../lib/office.mjs');
  assert.deepEqual(CODE_KINDS, ['app', 'roadmap', 'platform']);
  const main = { verdict: 'ok', confidence: 'high', claims: [{ claim: 'rule tick Entire order', kind: 'config', verdict: 'confirmed' }], rootCause: 'A', needs: ['x'], missed: [] };
  const code = { verdict: 'fix', confidence: 'medium', claims: [{ claim: 'SR dùng hàm foo', kind: 'app', verdict: 'wrong', evidence: 'file:1', fix: 'bar' }, { claim: 'rule tick Entire order', kind: 'config', verdict: 'confirmed' }], needs: ['x', 'y'] };
  const m = mergeLanes(main, code);
  assert.equal(m.verdict, 'fix');
  assert.equal(m.confidence, 'medium');
  assert.equal(m.claims.length, 2);
  assert.equal(m.rootCause, 'A');
  assert.deepEqual(m.needs, ['x', 'y']);
  assert.equal(laneNotConfirmed(code).length, 1);
  assert.match(reconcilePrompt(laneNotConfirmed(code)), /SR dùng hàm foo/);
  assert.equal(mergeLanes(main, null).verdict, 'ok');
});

test('reviewer split: two lanes run together, a wrong code claim resumes the main lane, a failed code lane caps confidence', async () => {
  const lanes = [];
  const mk = (codeBehaviour) => fakeRunner({
    reviewer: (o) => {
      const lane = /làn CODE/.test(o.appendSystem) ? 'code' : o.resume ? 'main-resume' : 'main';
      lanes.push(lane);
      if (lane === 'code') {
        if (codeBehaviour === 'boom') throw new Error('lỗi làn code');
        return { text: json({ verdict: codeBehaviour === 'wrong' ? 'fix' : 'ok', confidence: 'high', claims: [{ claim: 'SR gọi hàm foo', kind: 'app', verdict: codeBehaviour === 'wrong' ? 'wrong' : 'confirmed', evidence: 'a.ts:1', fix: 'bar' }] }), costUsd: 0.3, sessionId: 'sc' };
      }
      return { text: json({ verdict: 'ok', confidence: 'high', rootCause: lane === 'main-resume' ? 'sửa theo code' : null, claims: [{ claim: 'rule tick', kind: 'config', verdict: 'confirmed' }] }), costUsd: 0.5, sessionId: 'sm' };
    },
  });
  // both fine: two runs, one merged result, steps show both lanes
  let r = mk('ok');
  let o = await runOffice({ it, d, runner: r, rules: 'R', sources });
  assert.deepEqual(o.steps.map((s) => s.id), ['clerk', 'receptionist', 'librarian', 'analyst', 'reviewer', 'reviewer:code', 'editor']);
  assert.deepEqual(lanes.sort(), ['code', 'main']);
  assert.equal(o.data.review.claims.length, 2);
  // code lane says a claim is wrong: the main lane is resumed once with that claim
  lanes.length = 0;
  r = mk('wrong');
  o = await runOffice({ it, d, runner: r, rules: 'R', sources });
  assert.deepEqual(lanes.sort(), ['code', 'main', 'main-resume']);
  assert.match(r.calls.filter((c) => c.role === 'reviewer' && c.resume)[0].prompt, /SR gọi hàm foo/);
  assert.equal(o.data.rootCause, 'sửa theo code');
  assert.equal(o.data.review.claims.find((c) => c.kind === 'app').verdict, 'wrong');
  // code lane crashes: the result is kept, confidence capped, the gap is in needs
  lanes.length = 0;
  o = await runOffice({ it, d, runner: mk('boom'), rules: 'R', sources });
  assert.equal(o.steps.find((s) => s.id === 'reviewer:code').state, 'failed');
  assert.ok(['medium', 'low'].includes(o.data.confidence));
  assert.ok(o.data.needs.some((x) => /làn code/.test(x)));
  // opts.splitReview false: the old single reviewer
  lanes.length = 0;
  o = await runOffice({ it, d, runner: mk('ok'), rules: 'R', sources, opts: { splitReview: false } });
  assert.deepEqual(o.steps.map((s) => s.id), ['clerk', 'receptionist', 'librarian', 'analyst', 'reviewer', 'editor']);
});

test('dev store: ports up but the Cloudflare tunnel down (530) → not usable, with the fix in the message', async () => {
  const { checkDevEnv } = await import('../lib/devstore.mjs');
  const exec = async () => ({ stdout: 'x' });
  const profile = async (dm) => ({ domain: dm, solution: { version: 5 }, password: false });
  const r = await checkDevEnv({ fetchImpl: async (u) => ({ status: String(u).startsWith('https://') ? 530 : 200 }), exec, readProfile: profile });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /tunnel Cloudflare.*1033.*systemctl restart cloudflared/);
  const up = await checkDevEnv({ fetchImpl: async () => ({ status: 200 }), exec, readProfile: profile });
  assert.equal(up.ok, true);
});

const ANALYSIS = { type: 'bug', confidence: 'high', rootCause: 'theme', solution: 's', comment: 'Root Cause: cũ', reproduced: { state: 'yes', how: '/cart' }, checks: [{ what: 'store', result: 'ok' }] };

test('the Chrome profile is signed out of Sentry: the specialist stops, no reviewer or editor runs, the office reports it as paused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-login-'));
  const wall = { kind: 'sentry-login', url: 'https://sentry.bss-b2b.solutions/', why: 'tra log bounce' };
  const runner = fakeRunner({ analyst: async () => ({ text: json({ ...ANALYSIS, confidence: 'low', needsAccess: wall }), sessionId: 'S1', costUsd: 1 }) });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir, opts: { splitReview: false } });
  assert.deepEqual(o.paused, wall);
  assert.equal(o.sessionId, 'S1');
  assert.deepEqual(o.steps.filter((s) => ['reviewer', 'editor'].includes(s.id)).map((s) => [s.id, s.state, s.note]), [['reviewer', 'skipped', 'chờ bạn đăng nhập'], ['editor', 'skipped', 'chờ bạn đăng nhập']]);
  assert.equal(runner.calls.filter((c) => ['reviewer', 'editor'].includes(c.role)).length, 0);
});

test('after you sign in the same session goes on (opts.resume) and reviewer and editor then run; noLoginStop lets it finish without signing in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-login2-'));
  const runner = fakeRunner({ resume: async () => ({ text: json(ANALYSIS), sessionId: 'S1', costUsd: 1 }) });
  const o = await runOffice({ it, d, runner, rules: 'RULES', sources, caseDir: dir, opts: { splitReview: false, resume: { sessionId: 'S1', prompt: 'Tôi đã đăng nhập' } } });
  const r = runner.calls.find((c) => c.role === 'resume');
  assert.equal(r.resume, 'S1');
  assert.equal(r.prompt, 'Tôi đã đăng nhập');
  assert.equal(runner.calls.filter((c) => c.role === 'analyst').length, 0, 'no fresh analysis');
  assert.ok(!o.paused);
  assert.ok(runner.calls.some((c) => c.role === 'reviewer') && runner.calls.some((c) => c.role === 'editor'));
  const wall = { kind: 'gmail-login', why: 'đọc mã' };
  const r2 = fakeRunner({ analyst: async () => ({ text: json({ ...ANALYSIS, needsAccess: wall }), sessionId: 'S2', costUsd: 1 }) });
  const o2 = await runOffice({ it, d, runner: r2, rules: 'RULES', sources, caseDir: dir, opts: { splitReview: false, noLoginStop: true } });
  assert.ok(!o2.paused);
  assert.ok(r2.calls.some((c) => c.role === 'reviewer'));
});

test('pipeline: signed-out services park the task before any analysis is paid; "làm tiếp" checks again and goes on, "chạy không cần" skips the check', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-login-'));
  const events = [];
  let blocked = [{ key: 'sentry', label: 'Sentry', open: 'https://sentry.bss-b2b.solutions/', kind: 'sentry-login', reason: 'Sentry đang đòi đăng nhập' }];
  const runner = fakeRunner();
  const p = createPipeline({
    loadTask: async () => d, statePath: join(dir, 'p.json'), bus: { post: (e) => events.push(e) }, runner, autoAnalyze: true,
    client: { callTool: async () => ({}) }, office: { sources, caseRoot: join(dir, 'cases'), splitReview: false, checkLogins: async () => ({ blocked }) },
  });
  await p.load();
  p.offer({ ...it, priority: '', due: '', reporter: '' });
  for (let i = 0; i < 50 && p.get(it.key).state !== 'login'; i++) await new Promise((r) => setTimeout(r, 10));
  const x = p.get(it.key);
  assert.equal(x.state, 'login');
  assert.equal(x.login.services[0].label, 'Sentry');
  assert.equal(runner.calls.length, 0, 'nothing was run');
  assert.ok(events.some((e) => e.type === 'login' && /Sentry/.test(e.title)));
  // still signed out: stays parked and says which one
  const again = await p.loginContinue(it.key);
  assert.equal(again.state, 'login');
  assert.deepEqual(again.login.stillBlocked, ['Sentry']);
  // signed in: goes on
  blocked = [];
  await p.loginContinue(it.key);
  for (let i = 0; i < 80 && p.get(it.key).state !== 'review'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.get(it.key).state, 'review');
  assert.ok(runner.calls.length > 0);
});

test('pipeline: the specialist stopped mid-way → parked with its session; after signing in the same session resumes, cost adds up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-login2-'));
  const wall = { kind: 'sentry-login', url: 'https://sentry.bss-b2b.solutions/', why: 'tra log bounce' };
  let signedIn = false;
  const runner = fakeRunner({
    analyst: async () => ({ text: json({ ...ANALYSIS, confidence: 'low', needsAccess: wall }), sessionId: 'S1', costUsd: 1 }),
    resume: async () => ({ text: json(ANALYSIS), sessionId: 'S1', costUsd: 2 }),
  });
  const p = createPipeline({
    loadTask: async () => d, statePath: join(dir, 'p.json'), bus: { post() {} }, runner, autoAnalyze: true,
    client: { callTool: async () => ({}) }, office: { sources, caseRoot: join(dir, 'cases'), splitReview: false, checkLogins: async () => ({ blocked: signedIn ? [] : [] }) },
  });
  await p.load();
  p.offer({ ...it, priority: '', due: '', reporter: '' });
  for (let i = 0; i < 100 && p.get(it.key).state !== 'login'; i++) await new Promise((r) => setTimeout(r, 10));
  const x = p.get(it.key);
  assert.equal(x.state, 'login');
  assert.equal(x.login.paused.kind, 'sentry-login');
  assert.equal(x.login.sessionId, 'S1');
  assert.equal(runner.calls.filter((c) => ['reviewer', 'editor'].includes(c.role)).length, 0);
  signedIn = true;
  await p.loginContinue(it.key);
  for (let i = 0; i < 100 && p.get(it.key).state !== 'review'; i++) await new Promise((r) => setTimeout(r, 10));
  const y = p.get(it.key);
  assert.equal(y.state, 'review');
  assert.equal(y.login, null);
  const resumed = runner.calls.find((c) => c.role === 'resume');
  assert.equal(resumed.resume, 'S1');
  assert.match(resumed.prompt, /đăng nhập Sentry/);
  assert.ok(y.costUsd >= 3, `cost adds the first run: ${y.costUsd}`);
});

import { priorNote, reviewPrompt, REVIEW_RULES } from '../lib/office.mjs';
test('second review skips the claims the first review confirmed and the redo kept', () => {
  const prior = { claims: [
    { claim: 'Setting Auto-apply Tax bật thì dòng phí có VAT riêng', verdict: 'confirmed' },
    { claim: 'Rule b2b MONDE áp cho đơn dưới 150', verdict: 'confirmed' },
    { claim: 'Module X đang bật', verdict: 'unsure' },
  ] };
  const data = { solution: 'Bật Setting Auto-apply Tax bật thì dòng phí có VAT riêng cho đơn mới' };
  const n = priorNote(prior, data);
  assert.match(n, /LẦN KIỂM ĐỊNH THỨ 2/);
  assert.match(n, /Auto-apply Tax/);
  assert.doesNotMatch(n, /MONDE/, 'a claim the redo dropped is not carried over');
  assert.doesNotMatch(n, /Module X/, 'unsure claims are checked again');
  assert.equal(priorNote(null, data), '');
  assert.equal(priorNote({ claims: [{ claim: 'zzz', verdict: 'confirmed' }] }, data), '', 'nothing kept → normal full review');
  assert.doesNotMatch(reviewPrompt('K-1', data, 'r'), /THỨ 2/);
  assert.match(reviewPrompt('K-1', data, 'r', prior), /THỨ 2/);
  assert.match(REVIEW_RULES, /Điểm xuất phát/);
});
