import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPipeline } from '../lib/pipeline.mjs';
import { autoPlan } from '../lib/shadow.mjs';

// checked by the reviewer: the app sets the confidence from this, not from "confidence" in the reply
const REVIEWED = { review: { verdict: 'ok', claims: [{ claim: 'x', kind: 'app', verdict: 'confirmed', evidence: 'a.ts:1' }], changed: [] } };
const SEEN = { reproduced: { state: 'yes', how: 'storefront /products/x' }, checks: [{ what: 'store', target: '/products/x', result: 'thấy lỗi' }], ...REVIEWED };
const COMMENT = 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c';
const task = { key: 'SBCB2BBS-1', title: 'Giá VP', app: 'Solution', priority: '', due: '', reporter: 'CS' };
const wait = async (cond) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

// BOSS as the app token sees it: DevHub with versions, comments, status
function fakeBoss() {
  const s = { content: 'old();\n', versions: [{ version: 7, content: 'old();\n' }], comments: [] };
  s.callTool = async (name, a) => {
    if (name === 'devhub_read' && a.method === 'support_types') return { rows: [{ supportKey: 'js', enabled: true }] };
    if (name === 'devhub_read' && a.method === 'history') return [...s.versions].reverse();
    if (name === 'devhub_read') return { content: s.content, versions: [] };
    if (name === 'devhub_write' && a.method === 'save') {
      s.content = a.content;
      s.versions.push({ version: s.versions.at(-1).version + 1, content: a.content });
      return { version: s.versions.at(-1).version };
    }
    if (name === 'devhub_write' && a.method === 'restore') {
      s.content = s.versions.find((x) => x.version === a.version).content;
      s.versions.push({ version: s.versions.at(-1).version + 1, content: s.content });
      return { version: s.versions.at(-1).version };
    }
    if (name === 'add_task_comment') return (s.comments.push(a.content), { webUrl: 'u' });
    if (name === 'read_task') return { status: 'In Progress' };
    throw new Error(`unexpected ${name}`);
  };
  return s;
}

async function setup({ analysis, autopilot, probe, trialVerdict = 'passed' }) {
  const dir = await mkdtemp(join(tmpdir(), 'pilot-'));
  const boss = fakeBoss();
  const finished = [];
  const runner = { run: async () => ({ text: `## r\n\`\`\`json\n${JSON.stringify(analysis)}\n\`\`\``, sessionId: 's' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: { post() {} }, runner, client: boss, logsDir: join(dir, 'logs'),
    devhubApps: ['Solution'], liveDelays: [1], probe: probe ?? (async () => ({ loaded: true, check: true, errors: [] })),
    trial: async () => ({ verdict: trialVerdict, before: { check: false, errors: [] }, after: { check: true, errors: [] }, newErrors: [] }),
    hooks: { finished: (it) => finished.push(it.key) },
    autopilot: { comment: () => false, devhub: () => false, delayMs: 0, maxComments: 5, maxDevhub: 2, recheckMs: 0, ...autopilot }, autopilotEveryMs: 3600000 });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  // the decision comes right after the analysis and again after the trial
  await wait(() => p.get(task.key).state !== 'queued' && p.get(task.key).state !== 'analyzing' && (p.get(task.key).autoPlan || p.get(task.key).autoPost) && p.get(task.key).trial?.state !== 'running');
  return { p, boss, finished };
}

test('autoPlan: comment when every check passes; DevHub only after a passed trial, away from the cart', () => {
  const it = (a, extra = {}) => ({ analysis: { type: 'config', confidence: 'high', comment: COMMENT, ...SEEN, ...a }, ...extra });
  assert.equal(autoPlan(it({})).action, 'comment');
  assert.deepEqual(autoPlan(it({ confidence: 'medium' })).block, ['độ chắc medium']);
  const dh = { code: 'fix();' };
  assert.equal(autoPlan(it({ devhub: dh })).action, 'none', 'DevHub off');
  assert.equal(autoPlan(it({ devhub: dh }), { devhub: true }).action, 'wait', 'trial not done yet');
  assert.equal(autoPlan(it({ devhub: dh }, { trial: { state: 'passed' } }), { devhub: true }).action, 'devhub');
  assert.match(autoPlan(it({ devhub: dh }, { trial: { state: 'not-reproduced' } }), { devhub: true }).block.join(), /không tái hiện/);
  assert.match(autoPlan(it({ devhub: { code: 'fetch("/cart/add.js")' } }, { trial: { state: 'passed' } }), { devhub: true }).block.join(), /giỏ hàng\/checkout/);
});

test('tự đăng: the comment waits for its time, then goes out by itself and the task is finished', async () => {
  const { p, boss, finished } = await setup({ analysis: { type: 'config', confidence: 'high', comment: COMMENT, ...SEEN }, autopilot: { comment: () => true } });
  const it = p.get(task.key);
  assert.equal(it.autoPost.state, 'scheduled');
  await p.autopilotTick();
  await wait(() => it.autoPost.state !== 'posting');
  assert.equal(it.autoPost.state, 'posted');
  assert.equal(boss.comments.length, 1);
  assert.equal(it.state, 'done');
  assert.deepEqual(finished, [task.key]);
});

test('tự đăng: Chặn stops it; a low-confidence analysis is never scheduled', async () => {
  const a = await setup({ analysis: { type: 'config', confidence: 'high', comment: COMMENT, ...SEEN }, autopilot: { comment: () => true, delayMs: 3600000 } });
  a.p.stopAuto(task.key);
  await a.p.autopilotTick();
  assert.deepEqual([a.p.get(task.key).autoPost.state, a.boss.comments.length], ['blocked', 0]);
  const b = await setup({ analysis: { type: 'config', confidence: 'high', comment: COMMENT, ...SEEN, review: { verdict: 'ok', claims: [{ claim: 'rule đang tick X', kind: 'config', verdict: 'unsure' }], changed: [] } }, autopilot: { comment: () => true } });
  assert.equal(b.p.get(task.key).autoPost, undefined);
  assert.match(b.p.get(task.key).autoPlan.block.join(), /độ chắc medium \(1 khẳng định chưa chắc\)/, 'the model said high; the evidence says medium');
});

const devhubAnalysis = { type: 'bug', app: 'Solution', store: 'shop-a.myshopify.com', confidence: 'high', comment: COMMENT, ...SEEN, devhub: { purpose: 'giá VP', code: 'fix();', test: { path: '/products/x', check: 'ok()' } } };

test('tự DevHub: a passed trial goes live at once with the comment; a day later a broken page is restored', async () => {
  const results = [{ loaded: true, check: false, errors: [] }, { loaded: true, check: true, errors: [] }, { loaded: true, check: false, errors: ['TypeError: x'] }];
  let n = 0;
  const probe = async () => results[Math.min(n++, results.length - 1)];
  const { p, boss } = await setup({ analysis: devhubAnalysis, autopilot: { devhub: () => true }, probe });
  const it = p.get(task.key);
  await wait(() => it.autoPost?.state === 'live');
  assert.equal(it.devhub.state, 'live');
  assert.match(boss.content, /fix\(\);/);
  assert.equal(boss.comments.length, 1, 'the comment goes out once the store shows the bug gone');
  assert.equal(it.state, 'done');
  await p.autopilotTick(); // recheckMs 0: checked again now
  await wait(() => !['rechecking', 'live'].includes(it.autoPost.state));
  assert.equal(it.autoPost.state, 'reverted');
  assert.equal(boss.content, 'old();\n', 'back to the code before');
  assert.match(it.devhub.note, /App tự khôi phục/);
});

test('tự DevHub: code not shown to work on the real store does not stay; a failed trial or a cart change is left to you', async () => {
  const unverified = await setup({ analysis: devhubAnalysis, autopilot: { devhub: () => true }, probe: async () => ({ loaded: true, check: false, errors: [] }) });
  const it = unverified.p.get(task.key);
  await wait(() => ['reverted', 'failed'].includes(it.autoPost?.state));
  assert.equal(it.autoPost.state, 'reverted');
  assert.equal(unverified.boss.content, 'old();\n');
  assert.equal(unverified.boss.comments.length, 0, 'comment held');
  const failed = await setup({ analysis: devhubAnalysis, autopilot: { devhub: () => true }, trialVerdict: 'failed' });
  assert.equal(failed.p.get(task.key).autoPost, undefined);
  assert.equal(failed.boss.versions.length, 1, 'nothing saved');
  const cart = await setup({ analysis: { ...devhubAnalysis, devhub: { ...devhubAnalysis.devhub, code: 'fetch("/cart/change.js")' } }, autopilot: { devhub: () => true } });
  assert.equal(cart.p.get(task.key).autoPost, undefined);
});

test('tái hiện lỗi: a question needs none; any other task needs the bug seen on the store/admin, or a log', () => {
  const it = (a) => ({ analysis: { confidence: 'high', comment: COMMENT, ...a } });
  assert.equal(autoPlan(it({ type: 'question' })).action, 'comment');
  assert.match(autoPlan(it({ type: 'bug' })).block.join(), /chưa tái hiện lỗi \(không ghi\)/);
  assert.match(autoPlan(it({ type: 'config', reproduced: { state: 'blocked' } })).block.join(), /không vào được/);
  assert.match(autoPlan(it({ type: 'bug', reproduced: { state: 'yes' } })).block.join(), /không có lần kiểm store/, 'said seen, no store check');
  assert.equal(autoPlan(it({ type: 'bug', reproduced: { state: 'yes' }, checks: [{ what: 'admin' }] })).action, 'comment');
  assert.equal(autoPlan(it({ type: 'config', reproduced: { state: 'log' }, checks: [{ what: 'sentry' }] })).action, 'comment');
  assert.match(autoPlan(it({ type: 'config', reproduced: { state: 'log' } })).block.join(), /không có mục Sentry/);
});
