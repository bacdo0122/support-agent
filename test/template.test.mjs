import test from 'node:test';
import assert from 'node:assert/strict';
import { fitCommentTemplate, commentTemplateIssue } from '../lib/claude.mjs';
import { editOutcome } from '../lib/learn.mjs';
import { scoreboard } from '../lib/shadow.mjs';

test('fitCommentTemplate: a comment with the template is returned as is', () => {
  const t = 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c';
  assert.deepEqual(fitCommentTemplate(t), { text: t, fitted: false });
});

test('fitCommentTemplate: old labels go under the 4 sections in order, words unchanged, gaps filled', () => {
  const t = 'Tóm tắt: khách hỏi X.\nCâu hỏi 1: làm được không?\nTrả lời: Được.\nHướng dẫn gửi khách (EN):\n- Yes.\nNguồn: docs';
  const f = fitCommentTemplate(t, { rootCause: 'R' });
  assert.equal(f.fitted, true);
  assert.equal(commentTemplateIssue(f.text), '');
  assert.match(f.text, /^Root Cause: khách hỏi X\.$/m);
  assert.match(f.text, /^Solution:\n- Câu hỏi 1: làm được không\?\n- Trả lời: Được\.$/m);
  assert.match(f.text, /^Technical Details: Hướng dẫn gửi khách \(EN\):\n- Yes\.\n- Nguồn: docs$/m);
  assert.match(f.text, /^Result: Nhờ CS doublecheck/m);
});

test('fitCommentTemplate: repeated or out-of-order sections are merged and reordered', () => {
  const f = fitCommentTemplate('Solution: s1\nRoot Cause: r\nSolution: s2\nResult: x', { solution: 'unused' });
  assert.equal(f.text, 'Root Cause: r\nSolution: s1\ns2\nResult: x\nTechnical Details: Không có thêm.');
});

test('editOutcome: no draft, your own comment outside the app, or an edit of the draft', () => {
  assert.equal(editOutcome('', true, 0), 'none');
  assert.equal(editOutcome('d', false, 0.2), 'outside');
  assert.equal(editOutcome('d', false, 0.9), 'kept', 'a draft copied by hand still counts');
  assert.equal(editOutcome('d', true, 0.2), 'rewritten');
  assert.equal(editOutcome('d', undefined, 0.6), 'light', 'old records without the flag: judged as before');
});

test('scoreboard: comments you wrote yourself count neither right nor wrong', () => {
  const sh = { type: 'question', wouldAuto: true, block: [] };
  const [b] = scoreboard([{ shadow: sh, outcome: { result: 'outside' } }, { shadow: sh, outcome: { result: 'kept' } }, { shadow: sh, outcome: { result: 'none' } }]);
  assert.equal(b.wouldDone, 1);
  assert.equal(b.wouldGood, 1);
  assert.equal(b.outside, 1);
});
