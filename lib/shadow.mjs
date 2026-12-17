// Chạy thử tự động (shadow): for every analysed task the app writes down what it WOULD do on its own (post the comment,
// or wait for you and why), then compares with what you actually did (posted as is / edited / rewrote / skipped) and
// what happened after (CS reopened, CS said it still fails). Nothing is posted: this only builds the numbers that say
// which kinds of task could later be handed to the app.

import { reproInfo } from './repro.mjs';
import { commentTemplateIssue, commentRiskIssue, directIssue } from './claude.mjs';
import { WORRY } from './follow.mjs';

export const TYPES = { question: 'Câu hỏi cách dùng', config: 'Cấu hình', conflict: 'Xung đột theme/app', bug: 'Bug', custom: 'Custom', install: 'Cài đặt', other: 'Khác' };
// a kind is ready when the app would have posted at least MIN tasks and READY of them went out as is (or lightly
// edited), none reopened
export const MIN = 15;
export const READY = 0.9;

// what the app would do now, from the analysis alone
export function shadowDecision(it) {
  const a = it.analysis;
  const block = [];
  if (!a) return { type: 'other', action: 'none', wouldAuto: false, block: ['không có kết quả phân tích'], at: new Date().toISOString() };
  const comment = String(a.comment ?? it.comment?.text ?? '').trim();
  if (!comment) block.push('không có comment');
  else if ((a.commentStyle === 'direct' ? directIssue : commentTemplateIssue)(comment)) block.push(`comment ${(a.commentStyle === 'direct' ? directIssue : commentTemplateIssue)(comment)}`);
  else if (commentRiskIssue(comment)) block.push(`comment ${commentRiskIssue(comment)}`);
  else if (a.commentFit === 'auto') block.push('comment do app tự xếp lại cho đủ 4 mục');
  if (a.confidence !== 'high') block.push(`độ chắc ${a.confidence ?? '?'}${a.confidenceWhy?.length ? ` (${a.confidenceWhy.map((x) => x.text).join('; ')})` : ''}`);
  if (a.needsAccess) block.push(`thiếu quyền truy cập (${a.needsAccess.kind ?? '?'})`);
  const v = it.verify;
  if (v?.state === 'done' && (v.corrected || v.unsure)) block.push(`kiểm chứng: sửa ${v.corrected ?? 0}, chưa chắc ${v.unsure ?? 0}`);
  if (v?.state === 'failed') block.push('kiểm chứng lỗi');
  // Kiểm định: "ok" passes; "fix" means it had to correct the specialist (the draft is the corrected one, still a doubt)
  const verdict = String(a.review?.verdict ?? '');
  if (verdict && verdict !== 'ok') block.push(`Kiểm định: ${verdict}`);
  // the bug was seen first (25/11/2026): every task but a question needs it reproduced on the store/admin, or confirmed by a log
  const rp = reproInfo(a, { shots: it.storeShots?.length ?? 0 });
  if (rp && !rp.ok) block.push(rp.problem);
  const code = Boolean(a.devhub?.code);
  if (code) block.push('cần chạy code DevHub trên store khách');
  return {
    type: TYPES[a.type] ? a.type : 'other',
    confidence: a.confidence ?? null,
    action: code ? 'comment+devhub' : comment ? 'comment' : 'none',
    // not blocking, shown with the decision: what the comment still asks CS / the customer
    needs: (a.needs ?? []).length,
    wouldAuto: block.length === 0,
    block,
    at: new Date().toISOString(),
  };
}

// after the comment: how long you spent, as a guess from what the case needed. 30 min base, more for store checks,
// a fix trial, live DevHub code, corrections found by checking, a custom/bug task, chat. Rounded to 5, lo..hi.
export function estimateMinutes(it, lo = 30, hi = 60) {
  let m = lo;
  if ((it.storeShots?.length ?? 0) > 0 || (it.analysis?.checks ?? []).some((c) => c.what === 'store' && !/không cần|không kiểm|không mở/i.test(String(c.result ?? '')))) m += 10;
  if (it.trial?.state) m += 5;
  if (/^live/.test(it.devhub?.state ?? '')) m += 10;
  if ((it.verify?.corrected ?? 0) + (it.verify?.unsure ?? 0) > 0) m += 5;
  if (['custom', 'bug'].includes(it.analysis?.type)) m += 5;
  if ((it.chat ?? []).some((x) => x.role === 'user')) m += 5;
  return Math.min(hi, Math.max(lo, Math.round(m / 5) * 5));
}

// Tự làm (decided by the user 25/11/2026): what the app does by itself after an analysis.
//   comment: every check of shadowDecision passes → posted after a window you can stop (Chặn)
//   devhub:  same checks, and the trial on the real store reproduced the bug and the code fixed it ("passed"),
//            and the code stays away from the cart / checkout → saved active, checked, restored if it breaks
// → { action: 'comment' | 'devhub' | 'wait' (trial not finished) | 'none', block: [why not] }
export const CART_CODE = /checkout|\/cart\b|cart\.js|cart\/(add|change|update|clear)|cartSubject|CartCheckout|draft_?order/i;
export function autoPlan(it, { devhub = false } = {}) {
  const sh = shadowDecision(it);
  const block = sh.block.filter((b) => b !== 'cần chạy code DevHub trên store khách');
  const code = it.analysis?.devhub?.code;
  if (!code) return { action: block.length ? 'none' : 'comment', block };
  if (!devhub) return { action: 'none', block: [...block, 'cần code DevHub (tự DevHub đang tắt)'] };
  if (!['proposed', undefined].includes(it.devhub?.state ?? undefined)) block.push(`DevHub đã ${it.devhub.state}`);
  if (CART_CODE.test(code)) block.push('code đụng giỏ hàng/checkout');
  const t = it.trial;
  if (!t || t.state === 'running') return { action: block.length ? 'none' : 'wait', block };
  if (t.state !== 'passed') block.push(`thử fix chưa đạt (${t.state === 'not-reproduced' ? 'không tái hiện được lỗi' : t.state})`);
  return { action: block.length ? 'none' : 'devhub', block };
}

// what really happened, from the learning record (lib/learn.mjs feedback) and the follow view
export function outcomeOf(fb, follow = null) {
  if (!fb) return { result: 'pending' };
  const worry = (fb.laterOthers ?? []).some((c) => WORRY.test(c.text ?? '')) || !!follow?.worry;
  const reopened = !!fb.reopened || !!follow?.reopened;
  let result;
  if (fb.state === 'skipped') result = fb.skipReason === 'wrong' ? 'wrong' : 'skipped';
  else if (fb.edit) result = fb.edit; // kept | light | rewritten | auto (posted by the app) | outside (your own comment) | none (no draft)
  else result = 'pending'; // your comment not seen on BOSS yet
  return { result, reopened, worry, similarity: fb.similarity ?? null };
}

// good = the comment went out as the app wrote it (or lightly edited) and CS did not bring it back
// auto: the app posted it by itself; it counts as right until CS reopens the task or says it still fails
const good = (o) => ['kept', 'light', 'auto'].includes(o.result) && !o.reopened && !o.worry;
const bad = (o) => ['rewritten', 'wrong'].includes(o.result) || o.reopened || o.worry;

// rows: [{key, title, shadow, outcome}] → one line per kind of task
export function scoreboard(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.shadow) continue;
    const t = r.shadow.type;
    const s = by.get(t) ?? { type: t, label: TYPES[t] ?? t, total: 0, would: 0, kept: 0, light: 0, rewritten: 0, wrong: 0, skipped: 0, reopened: 0, worry: 0, pending: 0, wouldGood: 0, wouldBad: 0, wouldDone: 0, outside: 0, none: 0, blocks: {} };
    s.total += 1;
    const o = r.outcome ?? { result: 'pending' };
    s[o.result] = (s[o.result] ?? 0) + 1;
    if (o.reopened) s.reopened += 1;
    if (o.worry) s.worry += 1;
    if (r.shadow.wouldAuto) {
      s.would += 1;
      // a comment you wrote yourself says nothing about the draft: not counted either way
      if (!['pending', 'skipped', 'outside', 'none'].includes(o.result)) {
        s.wouldDone += 1;
        if (good(o)) s.wouldGood += 1;
        if (bad(o)) s.wouldBad += 1;
      }
    } else for (const b of r.shadow.block) {
      const k = b.replace(/\d+/g, 'N').replace(/\(.*\)/, '').trim();
      s.blocks[k] = (s.blocks[k] ?? 0) + 1;
    }
    by.set(t, s);
  }
  return [...by.values()].map((s) => {
    const rate = s.wouldDone ? s.wouldGood / s.wouldDone : null;
    const verdict = s.wouldDone < MIN ? 'data' : rate >= READY ? 'ready' : 'not';
    const topBlocks = Object.entries(s.blocks).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return { ...s, rate, verdict, topBlocks };
  }).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.total - a.total);
}
