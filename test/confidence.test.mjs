import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceConfidence, scoreAnalysis } from '../lib/confidence.mjs';

const ok = (claims = [{ claim: 'a', kind: 'app', verdict: 'confirmed' }], extra = {}) => ({ verdict: 'ok', claims, changed: [], ...extra });

test('độ chắc theo căn cứ: high only when nothing is left open; the model saying "high" does not count', () => {
  // these cases are about the review; type question needs no reproduction (that has its own test below)
  const lvl = (a, o) => evidenceConfidence({ type: 'question', ...a }, o).level;
  assert.equal(lvl({ confidence: 'low', review: ok() }), 'high', 'the model said low, the evidence is clean');
  assert.equal(lvl({ confidence: 'high' }), 'medium', 'no reviewer');
  assert.equal(lvl({ review: ok([{ kind: 'config', verdict: 'unsure' }]) }), 'medium');
  assert.equal(lvl({ review: ok([{ kind: 'app', verdict: 'wrong' }]) }), 'low');
  assert.equal(lvl({ review: { ...ok(), verdict: 'wrong' } }), 'low');
  assert.equal(lvl({ review: ok(undefined, { verdict: 'fix', changed: ['rootCause'] }) }), 'medium', 'the reviewer had to fix the cause');
  assert.equal(lvl({ review: ok([1, 2, 3].map(() => ({ kind: 'app', verdict: 'corrected' }))) }), 'medium');
  assert.equal(lvl({ review: ok([{ kind: 'app', verdict: 'corrected' }, { kind: 'app', verdict: 'ask' }]) }), 'high', 'one fix and a customer decision are not doubts');
  assert.equal(lvl({ review: ok([]) }), 'medium', 'a review with no claims checked');
  assert.equal(lvl({ review: ok(), needsAccess: { kind: 'storefront-password' } }), 'medium');
  assert.equal(lvl({ review: ok() }, { storefront: true }), 'medium', 'storefront symptom, store not checked');
  assert.equal(lvl({ review: ok(), checks: [{ what: 'store', result: 'thấy lỗi trên /cart' }] }, { storefront: true }), 'high');
  assert.equal(lvl({ review: ok(), questions: [{ q: 'a', verified: false }] }), 'medium');
  assert.equal(lvl({ review: ok(), playbook: { id: 'x', fits: true, steps: [{ n: 1, done: true }, { n: 2, done: false }] } }), 'medium');
  assert.equal(lvl({ review: ok(), playbook: { id: 'x', fits: true, steps: [{ n: 1, done: true }, { n: 2, done: 'n/a' }] } }), 'high');
  assert.equal(lvl({ review: ok(), factCheck: { removed: [{}, {}] } }), 'medium');
  assert.equal(lvl({ review: ok(), changedAfterReview: true }), 'medium');
  assert.equal(lvl({ review: { verdict: 'fast', claims: [] }, questions: [{ verified: true }] }), 'high');
  assert.equal(lvl({ review: { verdict: 'fast', claims: [] }, questions: [{ verified: true }, { verified: null }] }), 'medium');
  const a = scoreAnalysis({ type: 'question', confidence: 'high', review: ok([{ kind: 'config', verdict: 'unsure' }]) });
  assert.deepEqual([a.confidence, a.modelConfidence, a.confidenceWhy[0].text], ['medium', 'high', '1 khẳng định chưa chắc']);
  scoreAnalysis(a);
  assert.equal(a.modelConfidence, 'high', 'scoring again keeps what the model said');
});

test('tái hiện lỗi: a bug not seen on the store/admin or in a log is at most medium; "seen" with no check is low', async () => {
  const { reproInfo } = await import('../lib/repro.mjs');
  const lvl = (a) => evidenceConfidence({ type: 'bug', review: ok(), ...a });
  const seen = { reproduced: { state: 'yes', how: '/cart' }, checks: [{ what: 'store', result: 'thấy giá lẻ ở /cart' }] };
  assert.equal(lvl(seen).level, 'high');
  assert.equal(lvl({ reproduced: { state: 'log' }, checks: [{ what: 'sentry', result: 'TypeError x' }] }).level, 'high');
  assert.deepEqual(lvl({ reproduced: { state: 'blocked' } }).reasons.map((r) => r.text), ['chưa tái hiện lỗi (không vào được store/admin)']);
  assert.equal(lvl({}).level, 'medium', 'not said at all');
  assert.equal(lvl({ reproduced: 'yes', checks: [{ what: 'store', result: 'không cần mở store' }] }).level, 'low');
  assert.equal(lvl({ reproduced: 'log' }).level, 'low');
  // the reviewer doubts it: medium, counted once (not also as "1 khẳng định chưa chắc")
  const doubt = lvl({ ...seen, review: ok([{ claim: 'Đã tái hiện lỗi ở /cart', kind: 'other', verdict: 'unsure' }]) });
  assert.deepEqual(doubt.reasons.map((r) => r.text), ['Kiểm định chưa xác nhận đã tái hiện lỗi']);
  assert.equal(reproInfo({ type: 'question' }), null);
  assert.equal(reproInfo({ type: 'bug', reproduced: 'no' }, { shots: 2 }).ok, false, 'tried and not seen is not ok even with shots');
  assert.equal(reproInfo({ type: 'bug', reproduced: 'yes' }, { shots: 2 }).ok, true, 'screenshots taken by the app count as a store check');
});
