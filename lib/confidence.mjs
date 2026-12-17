// Độ chắc theo căn cứ (30/11/2026): the app sets the confidence from what actually happened (the reviewer's verdict
// on each claim, the store checked, access, questions verified, playbook checks done, sentences the comment check had to
// drop), never from what the specialist or the reviewer say about themselves. The model's own rating is kept as
// "modelConfidence" to compare. high = nothing below; medium = at least one "medium" reason; low = one "low" reason.
import { storeChecked } from './office.mjs';
import { reproInfo, REPRO_CLAIM } from './repro.mjs';
import { devChecksOf } from './devstore.mjs';

const DECISIVE = ['config', 'app', 'platform', 'workaround', 'plan', 'other'];

export function evidenceConfidence(a, opts = {}) {
  const { storefront = false } = opts;
  const reasons = [];
  const add = (level, text) => reasons.push({ level, text });
  if (!a) return { level: 'low', reasons: [{ level: 'low', text: 'không có kết quả phân tích' }] };
  const r = a.review ?? null;
  const claims = Array.isArray(r?.claims) ? r.claims : [];
  // the claim about reproducing the bug is scored once, by reproInfo below
  const n = (v, kinds = null) => claims.filter((c) => c.verdict === v && (!kinds || kinds.includes(c.kind ?? 'other')) && !REPRO_CLAIM.test(String(c.claim ?? ''))).length;

  if (!r || r.verdict === 'unchecked') add('medium', 'chưa qua Kiểm định');
  else if (r.verdict === 'fast') {
    // làn nhanh: no reviewer; only answers each verified with a source count
    const qs = Array.isArray(a.questions) ? a.questions : [];
    if (!qs.length || qs.some((q) => q.verified !== true)) add('medium', 'làn nhanh, có câu trả lời chưa xác minh');
  } else {
    if (r.verdict === 'wrong') add('low', 'Kiểm định đánh giá kết luận sai');
    if (n('wrong')) add('low', `${n('wrong')} khẳng định sai`);
    if (n('unsure', DECISIVE)) add('medium', `${n('unsure', DECISIVE)} khẳng định chưa chắc`);
    const fixed = n('corrected');
    const main = (r.changed ?? []).filter((f) => ['rootCause', 'solution'].includes(f));
    if (main.length) add('medium', `Kiểm định phải sửa ${main.map((f) => (f === 'rootCause' ? 'nguyên nhân' : 'cách xử lý')).join(' và ')}`);
    else if (fixed >= 3) add('medium', `Kiểm định phải sửa ${fixed} khẳng định`);
    if (!claims.length && r.verdict !== 'fast') add('medium', 'Kiểm định không liệt kê khẳng định nào đã kiểm');
  }
  const rp = reproInfo(a, opts);
  if (rp && !rp.ok) add(rp.level, rp.problem);
  const unrestored = devChecksOf(a).filter((c) => c.restored === false).length;
  if (unrestored) add('medium', `${unrestored} lần thử trên dev store chưa dọn`);
  if (a.changedAfterReview) add('medium', 'kết luận đổi sau Kiểm định (qua chat), chưa kiểm lại');
  if (a.needsAccess?.kind) add('medium', `thiếu quyền truy cập (${a.needsAccess.kind})`);
  if (storefront && !storeChecked(a)) add('medium', 'lỗi trên storefront nhưng chưa kiểm store');
  const qs = Array.isArray(a.questions) ? a.questions : [];
  const unverified = qs.filter((q) => q.verified === false).length;
  if (unverified && r?.verdict !== 'fast') add('medium', `${unverified} câu trả lời chưa xác minh`);
  const pb = a.playbook;
  if (pb && pb.fits !== false && Array.isArray(pb.steps)) {
    const skipped = pb.steps.filter((s) => s.done === false).length;
    if (skipped) add('medium', `bỏ ${skipped} bước quy trình`);
  }
  const dropped = a.factCheck?.removed?.length ?? 0;
  if (dropped >= 2) add('medium', `soát comment phải bỏ ${dropped} câu thiếu căn cứ`);
  const level = reasons.some((x) => x.level === 'low') ? 'low' : reasons.length ? 'medium' : 'high';
  return { level, reasons };
}

// Put it on the analysis: confidence = by evidence, modelConfidence = what the model said (first time only)
export function scoreAnalysis(a, opts = {}) {
  if (!a || typeof a !== 'object') return a;
  const model = a.modelConfidence ?? a.confidence ?? null;
  const e = evidenceConfidence(a, opts);
  return Object.assign(a, { modelConfidence: model, confidence: e.level, confidenceWhy: e.reasons });
}
