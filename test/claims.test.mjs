import test from 'node:test';
import assert from 'node:assert/strict';
import { commentRiskIssue, ANALYZE_RULES, VERIFY_RULES } from '../lib/claude.mjs';
import { REVIEW_RULES, editorRules } from '../lib/office.mjs';
import { shadowDecision } from '../lib/shadow.mjs';

test('commentRiskIssue: flags roadmap promises (eval SBCB2BBS-5924), not ordinary wording', () => {
  for (const t of ['Tính năng này đang được phát triển, chưa có ngày phát hành.', 'Sắp có trong bản tới.', 'This is currently in development.',
    'It will be available in the next release.', 'Coming soon!', 'Cần bật RULE_CURRENCY_ENABLED và gói Platinum.']) assert.ok(commentRiskIssue(t), t);
  for (const t of ['Hiện chưa hỗ trợ, có thể dùng Price List thay thế.', 'Khách đang làm theo hướng dẫn.', 'Phiên bản sau khi sửa đã chạy đúng.', ''])
    assert.equal(commentRiskIssue(t), '', t);
});

test('anti-fabrication rules reach the specialist, reviewer, verifier and editor', () => {
  for (const r of [ANALYZE_RULES, VERIFY_RULES, REVIEW_RULES]) assert.match(r, /CHỐNG BỊA/);
  assert.match(REVIEW_RULES, /kind "config"/);
  assert.match(editorRules(), /đang phát triển/);
});

test('shadowDecision: a comment promising a future feature never posts alone', () => {
  const comment = 'Root Cause: Không phải lỗi\nSolution: tính năng đang được phát triển\nResult: Nhờ CS doublecheck\nTechnical Details: -';
  const d = shadowDecision({ key: 'SBCB2BBS-1', analysis: { type: 'question', confidence: 'high', comment, review: { verdict: 'ok', confidence: 'high' } }, verify: null });
  assert.equal(d.wouldAuto, false);
  assert.ok(d.block.some((b) => b.includes('hứa tính năng tương lai')));
});

test('solution check: specialist, reviewer and editor share the rule; reviewer fixes reach the editor', async () => {
  const { SOLUTION_RULES } = await import('../lib/claude.mjs');
  const { applyReview, editorPrompt } = await import('../lib/office.mjs');
  assert.ok(ANALYZE_RULES.includes(SOLUTION_RULES));
  assert.match(REVIEW_RULES, /KIỂM PHƯƠNG ÁN/);
  assert.match(editorRules(), /solutionCheck\.verify/);
  const check = { considered: [{ option: 'Price List', chosen: true, why: 'giữ rule cũ' }, { option: 'hạ priority', chosen: false, why: 'đụng rule khách giữ' }],
    prerequisites: ['Price List đang tắt: cần khách đồng ý bật'], scope: 'chỉ tag CASTELLI', verify: ['product', 'cart'], offerOptions: false };
  const { data } = applyReview({ solution: 'hạ priority', review: null }, { verdict: 'fix', solution: 'dùng Price List', solutionCheck: check, claims: [] });
  assert.equal(data.solution, 'dùng Price List');
  assert.deepEqual(data.solutionCheck, check);
  assert.ok(data.review.changed.includes('solutionCheck'));
  const p = editorPrompt('SBCB2BBS-5562', data);
  assert.match(p, /Price List đang tắt/);
  assert.match(p, /"verify"/);
  assert.doesNotMatch(p, /hạ priority/); // rejected options stay out unless options are offered
});
