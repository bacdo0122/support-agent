// Comment tham khảo (09/12/2026, user yêu cầu): app tự phân tích task ngay khi được giao rồi đăng một comment đánh dấu
// "bản tham khảo do AI, không gửi khách". Mục đích: đo app đúng bao nhiêu so với việc user tự làm (lib/accuracy.mjs so
// sánh khi task Resolved). Comment này KHÔNG phải comment của user: không đổi status, không log time, không đổi
// it.comment (luồng duyệt/học cũ giữ nguyên); chỉ lưu ở it.reference.
import { shadowDecision } from './shadow.mjs';

export const REF_MARK = '⚠️ Bản tham khảo do AI';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// the confidence the specialist/reviewer ended with, and the reasons it was lowered
export function referenceInfo(it) {
  const a = it.analysis ?? {};
  const why = (Array.isArray(a.confidenceWhy) ? a.confidenceWhy : []).map((x) => String(x?.text ?? x)).filter(Boolean).slice(0, 2);
  return { confidence: a.confidence ?? null, why, needsAccess: a.needsAccess?.kind ?? null, type: it.shadow?.type ?? shadowDecision(it).type };
}

// the line CS sees at the top of the comment
export function disclaimerHtml(it) {
  const { confidence, why, needsAccess } = referenceInfo(it);
  const extra = [confidence ? `Độ chắc: ${confidence}` : null, needsAccess ? `chưa kiểm được: ${needsAccess}` : null, ...why].filter(Boolean).join(' · ');
  return `<p><strong>${REF_MARK} (Phòng Support) tự phân tích, chưa được người kiểm. Chỉ để tham khảo và đánh giá AI, không gửi nguyên văn cho khách.</strong>${extra ? ` <em>${esc(extra)}</em>` : ''}</p>`;
}

export const referenceText = (it) => String(it.analysis?.comment ?? it.comment?.text ?? '').trim();

// why the app must not post a reference comment (only things about the comment itself: confidence is NOT a block here,
// it is printed in the disclaimer)
export function referenceBlock(it) {
  return shadowDecision(it).block.filter((b) => /^(comment|không có)/.test(b));
}

export const isReferenceComment = (html) => String(html ?? '').includes(REF_MARK);

// The DevHub code the specialist drew up, shown in the reference comment so it can be compared with what you save in DevHub.
// Never written to DevHub by the reference comment: it is only text on the task.
export const MAX_CODE = 6000;
export const referenceCode = (it) => {
  const c = String(it.analysis?.devhub?.code ?? '').replace(/\r\n?/g, '\n').trim();
  return c ? c.slice(0, MAX_CODE) : '';
};
export const codeHtml = (code, purpose = '') => (code
  ? `<p><strong>Code DevHub AI đề xuất${purpose ? ` (${esc(String(purpose).replace(/\s+/g, ' ').trim().slice(0, 200))})` : ''}: chưa chạy trên store khách, chưa được người duyệt. Không dán vào DevHub khi chưa kiểm.</strong></p><pre><code>${esc(code)}</code></pre>`
  : '');
// where the code would be saved: the app handle and the shop (for the later comparison with DevHub)
export function referenceDevhub(it, handles) {
  const domain = [it.devhub?.domain, it.analysis?.store].find((x) => typeof x === 'string' && /\.myshopify\.com$/i.test(x));
  const app = handles?.[it.app] ?? null;
  return domain && app ? { app, domain: domain.toLowerCase() } : null;
}
