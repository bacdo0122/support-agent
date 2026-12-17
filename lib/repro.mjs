// Tái hiện lỗi (30/11/2026): one reading of "was the bug seen before concluding", shared by the evidence confidence,
// the auto-post gate, the editor (hedge the root cause when not seen) and the card. Questions need no reproduction.
// ok = seen on the store/admin (with a check that did open it) or confirmed by a Sentry log, and the reviewer did not
// doubt it. level = how much it lowers the confidence when not ok.
export const REPRO_LABEL = { yes: 'đã thấy lỗi', log: 'xác nhận bằng log', no: 'đã thử, không thấy lỗi', blocked: 'không vào được store/admin', 'not-needed': 'ghi là không cần' };
export const REPRO_CLAIM = /tái hiện/i;
const NOT_DONE = /không cần|không kiểm|chưa kiểm|không mở|không vào/i;

export function reproInfo(a, { shots = 0 } = {}) {
  if (!a || typeof a !== 'object' || a.type === 'question') return null;
  const state = (typeof a.reproduced === 'string' ? a.reproduced : a.reproduced?.state) ?? null;
  const how = typeof a.reproduced === 'object' ? a.reproduced?.how ?? null : null;
  const checks = Array.isArray(a.checks) ? a.checks : [];
  const seen = shots > 0 || checks.some((c) => ['store', 'admin'].includes(c?.what) && !NOT_DONE.test(String(c?.result ?? '')));
  const logged = checks.some((c) => c?.what === 'sentry');
  const claim = (Array.isArray(a.review?.claims) ? a.review.claims : []).find((c) => REPRO_CLAIM.test(String(c?.claim ?? '')));
  let level = null;
  let problem = null;
  if (state === 'yes' && !seen) [level, problem] = ['low', 'ghi đã tái hiện nhưng không có lần kiểm store/admin'];
  else if (state === 'log' && !logged) [level, problem] = ['low', 'ghi xác nhận bằng log nhưng không có mục Sentry'];
  else if (!['yes', 'log'].includes(state)) [level, problem] = ['medium', `chưa tái hiện lỗi (${REPRO_LABEL[state] ?? 'không ghi'})`];
  else if (claim && claim.verdict === 'wrong') [level, problem] = ['low', 'Kiểm định: tái hiện ghi sai'];
  else if (claim && ['unsure', 'corrected'].includes(claim.verdict)) [level, problem] = ['medium', 'Kiểm định chưa xác nhận đã tái hiện lỗi'];
  return { state, how, seen, logged, ok: !problem, level, problem, review: claim?.verdict ?? null };
}
