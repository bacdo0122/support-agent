// Báo cáo cuối ngày: what the app did by itself today, what waits for you, what CS said, what it learned.
// Built only from what the app already keeps (pipeline, follow, lessons, chạy thử board, budget): no BOSS call.
// dailyReport(...) → { day, counts, sections: [{ id, title, empty, rows: [{ key, title, app, text, level }] }], md }

const pad = (n) => String(n).padStart(2, '0');
export const localDay = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const hhmm = (t) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const on = (t, day) => Boolean(t) && localDay(t) === day;
const cut = (s, n = 160) => {
  const x = String(s ?? '').replace(/\s+/g, ' ').trim();
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};

const DEVHUB = {
  live: 'code DevHub đang chạy, store thật hết lỗi', checked: 'code DevHub đã kiểm lại', reverted: 'đã tự khôi phục DevHub',
  skipped: 'không ghi DevHub', failed: 'ghi DevHub lỗi', unknown: 'cần xem lại DevHub', running: 'đang thêm code DevHub', restoring: 'đang khôi phục DevHub',
};
const handoffText = (h) => {
  if (!h) return '';
  const st = h.status?.state === 'moved' ? `${h.status.from} → CS Review` : h.status?.state === 'kept' ? `giữ ${h.status.from}` : h.status?.state === 'failed' ? `chuyển status lỗi` : h.status?.state === 'off' ? 'không đổi status' : '';
  const lg = h.log?.state === 'logged' ? `log ${h.log.minutes} phút` : h.log?.state === 'failed' ? 'log time lỗi' : h.log?.state === 'skipped' ? 'không log (đã log hôm nay)' : '';
  return [st, lg].filter(Boolean).join(', ');
};

export function dailyReport({ day, items = [], follow = {}, lessons = [], shadow = null, budget = null, now = Date.now() }) {
  const live = items.filter((it) => !it.demo);
  const row = (it, text, level = 'info') => ({ key: it.key, title: it.title ?? '', app: it.app ?? '', text, level });

  // 1. what the app did by itself
  const did = [];
  for (const it of live) {
    const a = it.autoPost;
    if (!a?.firedAt || !on(a.firedAt, day)) continue;
    if (a.kind === 'comment') {
      if (a.state === 'posted') did.push(row(it, `Tự đăng comment lúc ${hhmm(it.comment?.at ?? a.firedAt)}${handoffText(it.handoff) ? ` · ${handoffText(it.handoff)}` : ''}`));
      else did.push(row(it, `Tự đăng comment không được: ${a.reason ?? a.state}`, 'bad'));
    } else {
      const ok = ['live', 'checked'].includes(a.state);
      const cmt = it.comment?.state === 'posted' ? `, đã đăng comment${handoffText(it.handoff) ? ` · ${handoffText(it.handoff)}` : ''}` : ', comment chưa đăng';
      did.push(row(it, `Tự thêm code DevHub lúc ${hhmm(a.firedAt)}: ${DEVHUB[a.state] ?? a.state}${a.note ? ` (${a.note})` : ''}${cmt}`, ok ? 'info' : 'bad'));
    }
  }
  // 2. live code checked again a day later
  const rechecked = live.filter((it) => it.autoPost?.checkedAt && on(it.autoPost.checkedAt, day))
    .map((it) => row(it, it.autoPost.state === 'reverted' ? `Đã tự khôi phục: ${it.autoPost.note ?? ''}` : it.autoPost.note ?? 'Đã kiểm lại', it.autoPost.state === 'reverted' ? 'bad' : 'info'));
  // 3. what you posted yourself today (from the approval card)
  const mine = live.filter((it) => it.comment?.state === 'posted' && on(it.comment.at, day) && !it.autoPost?.firedAt)
    .map((it) => row(it, `Bạn duyệt và đăng comment lúc ${hhmm(it.comment.at)}${handoffText(it.handoff) ? ` · ${handoffText(it.handoff)}` : ''}`));

  // 4. waiting for you now (whatever day it started)
  const waiting = [];
  for (const it of live) {
    if (it.autoPost?.state === 'scheduled') {
      waiting.push(row(it, `Sẽ tự đăng comment lúc ${hhmm(it.autoPost.at)} (bấm Chặn nếu không muốn)`, 'soon'));
      continue;
    }
    if (it.state === 'pending') {
      waiting.push(row(it, it.note ?? 'Chờ bạn duyệt để phân tích', 'wait'));
      continue;
    }
    if (it.state === 'failed') {
      waiting.push(row(it, `Phân tích lỗi: ${cut(it.error, 140)}`, 'bad'));
      continue;
    }
    if (it.state !== 'review' || ['posted', 'posting'].includes(it.comment?.state)) continue;
    const acc = it.analysis?.needsAccess;
    const why = acc ? `cần ${acc.kind === 'storefront-password' ? 'password storefront' : acc.kind === 'customer-login' ? 'tài khoản khách' : 'quyền vào admin'}${acc.store ? ` (${acc.store})` : ''}`
      : it.comment?.state === 'held' ? `comment bị giữ: ${cut(it.comment.reason, 120)}`
        : it.autoPost?.state === 'blocked' ? 'bạn đã chặn tự làm'
          : it.autoPost?.state === 'limit' ? it.autoPost.reason
            : it.autoPlan?.block?.length ? it.autoPlan.block.join('; ') : 'chờ bạn duyệt';
    waiting.push(row(it, `Chờ bạn: ${why}`, acc ? 'wait' : 'info'));
  }

  // 5. CS after you handed over: replies today, reopened, still failing, nobody moved it for days
  const cs = [];
  for (const f of Object.values(follow)) {
    const today = (f.after ?? []).filter((c) => on(c.at, day));
    if (f.reopened && on(f.reopened.at, day)) cs.push(row(f, `Task bị mở lại (${f.status})`, 'bad'));
    else if (today.length) {
      const last = today.at(-1);
      cs.push(row(f, `${today.length} comment mới · ${last.author ?? 'CS'}: ${cut(last.text, 140)}${today.some((c) => c.worry) ? ' ⚠ có vẻ vẫn lỗi' : ''}`, today.some((c) => c.worry || c.media) ? 'bad' : 'info'));
    } else if (f.closedAt && on(f.closedAt, day)) cs.push(row(f, `Đã đóng (${f.status})`));
  }
  const stale = Object.values(follow).filter((f) => f.stale).sort((a, b) => b.stale - a.stale)
    .map((f) => row(f, `${f.status}, ${f.stale} ngày không ai động tới${f.assignee ? ` · đang giữ: ${f.assignee}` : ''}`, 'wait'));

  // 6. lessons
  const approved = lessons.filter((l) => l.auto && on(l.approvedAt, day));
  const dropped = lessons.filter((l) => l.autoDropped && on(l.rejectedAt, day));
  const pendingLessons = lessons.filter((l) => l.state === 'proposed').length;
  const learned = [
    ...approved.map((l) => ({ key: l.fromTask ?? '', title: '', app: l.app ?? '', text: `Tự duyệt: ${cut(l.text, 180)}`, level: 'info' })),
    ...dropped.map((l) => ({ key: l.fromTask ?? '', title: '', app: l.app ?? '', text: `Tự loại (${l.autoCheck?.kind === 'duplicate' ? 'trùng' : 'chỉ đúng một task'}): ${cut(l.text, 140)}`, level: 'muted' })),
  ];

  // 7. chạy thử: how far each kind of task is from the threshold
  const board = (shadow?.board ?? []).map((b) => ({ key: '', title: '', app: '', level: b.verdict === 'ready' ? 'info' : 'muted',
    text: `${b.label}: ${b.wouldDone}/${shadow.min} task có kết quả${b.rate == null ? '' : ` · đúng ${Math.round(b.rate * 100)}%`}${b.verdict === 'ready' ? ' · ĐẠT NGƯỠNG' : ''}${b.topBlocks?.length ? ` · hay chờ vì: ${b.topBlocks.map(([k]) => k).join(', ')}` : ''}` }));

  const analysed = live.filter((it) => on(it.startedAt, day));
  const counts = {
    analysed: analysed.length,
    autoComments: did.filter((r) => r.text.startsWith('Tự đăng comment lúc')).length,
    autoDevhub: live.filter((it) => it.autoPost?.kind === 'devhub' && on(it.autoPost.firedAt, day)).length,
    mine: mine.length,
    waiting: waiting.length,
    cs: cs.length,
    spentUsd: Math.round(analysed.reduce((sum, it) => sum + (it.costUsd ?? 0), 0) * 100) / 100,
    dailyUsd: budget?.dailyUsd ?? null,
    pendingLessons,
  };
  const sections = [
    { id: 'did', title: 'App đã tự làm', empty: 'Hôm nay app chưa tự đăng hay tự thêm DevHub task nào.', rows: did },
    { id: 'recheck', title: 'Kiểm lại code DevHub sau 24 giờ', empty: 'Không có code nào tới hạn kiểm lại hôm nay.', rows: rechecked },
    { id: 'mine', title: 'Bạn đã duyệt và đăng', empty: 'Hôm nay bạn chưa đăng comment nào từ app.', rows: mine },
    { id: 'waiting', title: 'Đang chờ bạn', empty: 'Không có task nào chờ bạn.', rows: waiting },
    { id: 'cs', title: 'CS phản hồi hôm nay', empty: 'Hôm nay CS chưa phản hồi task nào bạn đã giao.', rows: cs },
    { id: 'stale', title: 'Đã giao CS nhưng lâu không ai động tới', empty: 'Không có.', rows: stale },
    { id: 'lessons', title: `Bài học (còn ${pendingLessons} chờ bạn duyệt)`, empty: 'Hôm nay không có bài học nào được tự duyệt hay tự loại.', rows: learned },
    { id: 'shadow', title: 'Chạy thử: còn bao xa tới ngưỡng tự làm', empty: 'Chưa có số liệu chạy thử.', rows: board },
  ];
  return { day, at: new Date(now).toISOString(), counts, sections, md: toMd(day, counts, sections) };
}

function toMd(day, c, sections) {
  const L = [`# Báo cáo cuối ngày ${day}`, '',
    `- Phân tích: ${c.analysed} task${c.spentUsd != null ? ` · đã dùng $${c.spentUsd.toFixed(2)}${c.dailyUsd ? `/$${c.dailyUsd}` : ''}` : ''}`,
    `- App tự đăng comment: ${c.autoComments} · tự thêm DevHub: ${c.autoDevhub} · bạn tự đăng: ${c.mine}`,
    `- Đang chờ bạn: ${c.waiting} · CS phản hồi: ${c.cs} · bài học chờ duyệt: ${c.pendingLessons}`];
  for (const s of sections) {
    L.push('', `## ${s.title}`);
    if (!s.rows.length) L.push(`_${s.empty}_`);
    for (const r of s.rows) L.push(`- ${r.key ? `[${r.key}](https://boss.bss-b2b.solutions/tasks/${r.key}) ` : ''}${r.title ? `${cut(r.title, 80)}: ` : ''}${r.text}`);
  }
  return `${L.join('\n')}\n`;
}
