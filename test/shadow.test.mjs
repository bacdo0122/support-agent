import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shadowDecision, outcomeOf, scoreboard, MIN } from '../lib/shadow.mjs';
import { createPipeline } from '../lib/pipeline.mjs';

const GOOD = 'Root Cause: Không phải lỗi\nSolution: bật setting X\nResult: Nhờ CS doublecheck\nTechnical Details: màn hình Y';
const item = (a = {}, extra = {}) => ({ key: 'SBCB2BBS-1', analysis: { type: 'question', confidence: 'high', comment: GOOD, needs: ['hỏi khách'], review: { verdict: 'ok', confidence: 'high' }, ...a }, verify: null, ...extra });

test('shadowDecision: posts alone only with a sure, checked, well-formed comment and no store code', () => {
  const ok = shadowDecision(item());
  assert.equal(ok.wouldAuto, true);
  assert.equal(ok.action, 'comment');
  assert.equal(ok.needs, 1); // what the comment still asks is shown, not blocking
  const cases = [
    [item({ confidence: 'medium' }), /độ chắc medium/],
    [item({ comment: 'chỉ một dòng' }), /comment thiếu/],
    [item({ needsAccess: { kind: 'storefront-password' } }), /thiếu quyền truy cập/],
    [item({ review: { verdict: 'fix', confidence: 'high' } }), /Kiểm định: fix/],
    [item({ devhub: { code: 'run()' } }), /code DevHub/],
    [item({}, { verify: { state: 'done', corrected: 1, unsure: 0 } }), /kiểm chứng: sửa 1/],
  ];
  for (const [it, re] of cases) {
    const d = shadowDecision(it);
    assert.equal(d.wouldAuto, false, re);
    assert.match(d.block.join('; '), re);
  }
  assert.equal(shadowDecision(item({ devhub: { code: 'x' } })).action, 'comment+devhub');
  assert.equal(shadowDecision({ key: 'K' }).wouldAuto, false);
});

test('outcomeOf: your edit, skip reason, reopen and "still broken" replies', () => {
  assert.equal(outcomeOf({ state: 'done', edit: 'kept' }).result, 'kept');
  assert.equal(outcomeOf({ state: 'skipped', skipReason: 'wrong' }).result, 'wrong');
  assert.equal(outcomeOf({ state: 'skipped', skipReason: 'elsewhere' }).result, 'skipped');
  assert.equal(outcomeOf({ state: 'done' }).result, 'pending');
  assert.equal(outcomeOf({ state: 'done', edit: 'kept', laterOthers: [{ text: 'khách báo vẫn bị' }] }).worry, true);
  assert.equal(outcomeOf({ state: 'done', edit: 'kept', reopened: { at: 'x' } }).reopened, true);
});

test('scoreboard: a kind is ready only with enough decided tasks and a high share kept, none brought back', () => {
  const row = (type, wouldAuto, result, more = {}) => ({ shadow: { type, wouldAuto, block: wouldAuto ? [] : ['độ chắc medium'] }, outcome: { result, reopened: false, worry: false, ...more } });
  const rows = [];
  for (let i = 0; i < MIN; i++) rows.push(row('question', true, i === 0 ? 'light' : 'kept'));
  rows.push(row('question', false, 'rewritten'));
  for (let i = 0; i < MIN; i++) rows.push(row('config', true, i < 3 ? 'rewritten' : 'kept'));
  rows.push(row('bug', true, 'kept'), row('bug', true, 'kept', { reopened: true }), row('bug', true, 'pending'));
  const b = Object.fromEntries(scoreboard(rows).map((x) => [x.type, x]));
  assert.equal(b.question.verdict, 'ready');
  assert.equal(b.question.rate, 1);
  assert.deepEqual(b.question.topBlocks, [['độ chắc medium', 1]]);
  assert.equal(b.config.verdict, 'not');
  assert.equal(b.bug.verdict, 'data');
  assert.equal(b.bug.wouldDone, 2);
  assert.equal(b.bug.wouldBad, 1);
});

// ---- after the comment: CS Review + worklog ----
const reply = (json) => `## Báo cáo\n\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``;
function bossClient({ status = 'In Progress', worklog = [], me = 'Bắc ĐV - SBC.B-TS', failLog = false } = {}) {
  return {
    calls: [],
    async callTool(name, args) {
      this.calls.push([name, args]);
      if (name === 'read_task') return { status: this.status ?? status };
      if (name === 'update_task') {
        this.status = args.status;
        return { webUrl: 'u' };
      }
      if (name === 'add_task_comment') return { webUrl: 'c' };
      if (name === 'read_task_worklog') return { items: worklog };
      if (name === 'read_task_comments') return { items: me ? [{ author: 'CS', isMine: false }, { author: me, isMine: true }] : [] };
      if (name === 'log_time') {
        if (failLog) throw new Error('Tool not permitted by this token');
        return { ok: true };
      }
      throw new Error(`unexpected ${name}`);
    },
  };
}
async function posted({ enabled = true, status = true, client, analysis = { type: 'question', confidence: 'high', comment: GOOD, review: { verdict: 'ok', claims: [{ claim: 'x', kind: 'app', verdict: 'confirmed' }], changed: [] } } } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'handoff-'));
  const events = [];
  const p = createPipeline({
    loadTask: async () => null, statePath: join(dir, 'p.json'), bus: { post: (e) => events.push(e) }, client,
    runner: { run: async () => ({ text: reply(analysis) }) }, today: () => '2026-11-23',
    handoff: { enabled: () => enabled, status: () => status, minMinutes: 30, maxMinutes: 60 },
  });
  await p.load();
  p.offer({ key: 'SBCB2BBS-1', title: 't', app: 'Solution' });
  p.approve('SBCB2BBS-1');
  await new Promise((r) => setTimeout(r, 20));
  const { done } = p.approveComment('SBCB2BBS-1', GOOD);
  await done;
  return { p, it: p.get('SBCB2BBS-1'), events, dir };
}

test('after the app posts the comment: In Progress → CS Review and 30 min logged for today', async () => {
  const client = bossClient();
  const { it, events } = await posted({ client });
  assert.ok(it.shadow, 'the analysis keeps what the app would have done');
  assert.equal(it.shadow.wouldAuto, true);
  assert.deepEqual(it.handoff.status, { state: 'moved', from: 'In Progress' });
  assert.deepEqual(it.handoff.log, { state: 'logged', minutes: 30, day: '2026-11-23' });
  const writes = client.calls.filter(([n]) => ['update_task', 'log_time', 'add_task_comment'].includes(n));
  assert.deepEqual(writes.map(([n]) => n), ['add_task_comment', 'update_task', 'log_time']);
  assert.deepEqual(writes[1][1], { task: 'SBCB2BBS-1', status: 'CS Review' });
  assert.deepEqual(writes[2][1], { task: 'SBCB2BBS-1', minutes: 30, logged_date: '2026-11-23' });
  assert.ok(events.some((e) => e.title === 'Sau comment' && /In Progress → CS Review · log 30 phút/.test(e.detail)));
});

test('handoff, status switched off (default since 26/11): the status stays, only the time is logged', async () => {
  const client = bossClient();
  const { it, events } = await posted({ client, status: false });
  assert.deepEqual(it.handoff.status, { state: 'off' });
  assert.equal(it.handoff.log.state, 'logged');
  assert.ok(!client.calls.some(([n]) => n === 'update_task'), 'no status change');
  assert.ok(events.some((e) => e.title === 'Sau comment' && /không đổi status/.test(e.detail)));
});

test('handoff: a status someone set is kept; no second log the same day; switched off → nothing', async () => {
  const kept = bossClient({ status: 'Research', worklog: [{ author: 'Bắc ĐV - SBC.B-TS', minutes: 45, loggedAt: '2026-11-23T00:00:00.000Z' }] });
  const a = await posted({ client: kept });
  assert.deepEqual(a.it.handoff.status, { state: 'kept', from: 'Research' });
  assert.equal(a.it.handoff.log.state, 'skipped');
  assert.match(a.it.handoff.log.reason, /đã log 45 phút/);
  assert.ok(!kept.calls.some(([n]) => n === 'update_task' || n === 'log_time'));

  // someone else's log today does not count
  const other = bossClient({ worklog: [{ author: 'Lena - SBC.B-CS', minutes: 30, loggedAt: '2026-11-23T00:00:00.000Z' }] });
  assert.equal((await posted({ client: other })).it.handoff.log.state, 'logged');

  const off = bossClient();
  const c = await posted({ client: off, enabled: false });
  assert.equal(c.it.handoff, undefined);
  assert.ok(!off.calls.some(([n]) => ['update_task', 'log_time', 'read_task_worklog'].includes(n)));
});

test('handoff: a refused log is reported, the comment stays posted', async () => {
  const { it, events } = await posted({ client: bossClient({ failLog: true }) });
  assert.equal(it.comment.state, 'posted');
  assert.equal(it.handoff.log.state, 'failed');
  assert.ok(events.some((e) => e.title === 'Sau comment' && e.level === 'attention'));
});

test('estimateMinutes: 30 to 60 by what the case needed, in steps of 5', async () => {
  const { p } = await posted({ client: bossClient() });
  assert.equal(p.estimateMinutes({ analysis: { type: 'question', checks: [{ what: 'store', result: 'không cần vì câu hỏi' }] } }), 30);
  assert.equal(p.estimateMinutes({ storeShots: [1], analysis: { type: 'bug' }, trial: { state: 'passed' } }), 50);
  assert.equal(p.estimateMinutes({ storeShots: [1], analysis: { type: 'custom' }, trial: { state: 'passed' }, devhub: { state: 'live' }, verify: { corrected: 1 }, chat: [{ role: 'user' }] }), 60);
});

test('the app never logs into the real actions log from tests (no logsDir)', async () => {
  const { dir } = await posted({ client: bossClient() });
  await assert.rejects(readFile(join(dir, 'actions.jsonl'), 'utf8'));
});
