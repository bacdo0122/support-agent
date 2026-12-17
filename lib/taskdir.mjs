// One folder per task: data/tasks/<KEY>/. Everything about that one task, in a few files easy to check:
//   case.md         summary written by the app: where the task is, conclusion, comment, DevHub, after-comment,
//                   follow-up by CS, shadow decision, key events, files. Read this first.
//   input.md        what the staff read: the task as the server read it (Thư ký hồ sơ) + precedents/lessons (Thủ thư)
//   report.md       the specialist's full report (with the follow-ups appended)
//   analysis.json   every conclusion in one file, by section: intake (Lễ tân), analyst (Chuyên gia), consults (hỏi
//                   chéo), review / review2 (Kiểm định), comment (Biên tập), final (what the card shows), escalations
//   timeline.jsonl  every line about the task, oldest first, by kind: talk (handoff), decision, tool (each tool call),
//                   boss (status/priority/due, CS comments, reopen), office (moves in the office)
//   evidence/       links to the task's files in boss-autofix-logs (img, store, sentry), shared with the CLI skills
// Shared (not per task): lessons, team precedents, settings, the BOSS queue, the shop cache, actions.jsonl (every
// write by Claude CLI or the app, kept by the hooks), and the app's working state (pipeline.json…) the summary reads.

import { mkdir, writeFile, appendFile, readFile, readdir, symlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';

// old file name → [file, section]
export const SECTIONS = {
  'task.md': ['input', 'task'], 'precedents.md': ['input', 'precedents'], 'report.md': ['report'],
  'comment.md': ['analysis', 'comment'], 'intake.json': ['analysis', 'intake'], 'analysis.json': ['analysis', 'analyst'],
  'consults.json': ['analysis', 'consults'], 'review.json': ['analysis', 'review'], 'review2.json': ['analysis', 'review2'],
  'analysis.final.json': ['analysis', 'final'], 'escalations.json': ['analysis', 'escalations'],
};
const INPUT_TITLES = { task: 'Task (Thư ký hồ sơ đọc sẵn: task, comment, Crisp, ảnh)', precedents: 'Tiền lệ và bài học (Thủ thư chọn)' };
export const inputMd = (parts) => `# Hồ sơ đầu vào\n${Object.entries(INPUT_TITLES).filter(([k]) => parts[k] != null).map(([k, t]) => `\n## ${t}\n\n${String(parts[k]).trim()}\n`).join('')}`;
// analysis.json keeps a fixed order of sections, whatever order they were written in
const ORDER = ['intake', 'analyst', 'consults', 'review', 'review2', 'comment', 'final', 'escalations'];
export const ordered = (a) => Object.fromEntries([...ORDER.filter((k) => k in a).map((k) => [k, a[k]]), ...Object.entries(a).filter(([k]) => !ORDER.includes(k))]);

// The case folder one analysis writes (the office). write(name) keeps the old names the staff use and puts each in
// its section; a new analysis starts the sections afresh, the timeline only grows.
export function caseFile(dir) {
  const ready = dir ? mkdir(dir, { recursive: true }).catch(() => {}) : null;
  const input = {};
  const analysis = {};
  let chain = Promise.resolve();
  const queue = (fn) => (chain = chain.then(fn).catch(() => {}));
  const write = (name, data) => {
    if (!dir) return Promise.resolve();
    const [file, section] = SECTIONS[name] ?? [];
    return queue(async () => {
      await ready;
      if (file === 'input') {
        input[section] = data;
        await writeFile(join(dir, 'input.md'), inputMd(input));
      } else if (file === 'report') await writeFile(join(dir, 'report.md'), String(data ?? ''));
      else if (file === 'analysis' || name.endsWith('.json')) {
        analysis[section ?? name.replace(/\.json$/, '')] = data;
        await writeFile(join(dir, 'analysis.json'), JSON.stringify(ordered(analysis), null, 1));
      } else await writeFile(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 1));
    });
  };
  const log = (obj) => {
    if (!dir) return Promise.resolve();
    return queue(async () => {
      await ready;
      await appendFile(join(dir, 'timeline.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...obj })}\n`);
    });
  };
  return {
    dir,
    write,
    message: (from, to, text, extra = {}) => log({ kind: 'talk', from, to, text, ...extra }),
    decision: (by, what, extra = {}) => log({ kind: 'decision', by, what, ...extra }),
    tool: (step, text) => log({ kind: 'tool', step, text }),
  };
}

// timeline.jsonl → lines (broken ones skipped)
export async function readTimeline(dir) {
  const text = await readFile(join(dir, 'timeline.jsonl'), 'utf8').catch(() => '');
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a line cut by a crash
    }
  }
  return out;
}

// evidence/img|store|sentry → boss-autofix-logs/<kind>/<KEY> (the files stay where the CLI skills and hooks expect them)
export async function linkEvidence(taskDir, logsDir, key) {
  if (!taskDir || !logsDir) return;
  const ev = join(taskDir, 'evidence');
  await mkdir(ev, { recursive: true });
  for (const k of ['img', 'store', 'sentry']) {
    const at = join(ev, k);
    const there = await lstat(at).catch(() => null);
    if (!there) await symlink(join(logsDir, k, key), at).catch(() => {});
  }
}

export const listTasks = async (root) => (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && /^[A-Z0-9]+-\d+$/.test(d.name)).map((d) => d.name);

// ---------- case.md ----------
const vi = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const STATE = { pending: 'chờ bạn duyệt chạy phân tích', queued: 'xếp hàng phân tích', analyzing: 'đang phân tích', review: 'chờ bạn duyệt kết quả', done: 'xong', skipped: 'bỏ qua', failed: 'lỗi' };
const COMMENT = { draft: 'bản nháp, chưa đăng', posting: 'đang đăng', posted: 'đã đăng', failed: 'đăng lỗi', unknown: 'không rõ đã đăng chưa', waiting: 'chờ code DevHub kiểm xong', held: 'giữ lại, chưa đăng' };
const KIND = { boss: 'BOSS', office: 'Văn phòng', talk: 'Bàn giao', decision: 'Quyết định', action: 'Thao tác ghi' };
const one = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// everything the app knows about one task → markdown (pure: the caller gathers the parts)
export function summaryMd({ key, item = null, pool = null, follow = null, info = null, feedback = null, events = [], actions = [], files = [] }) {
  const a = item?.analysis ?? null;
  const t = pool ?? {};
  const L = [];
  L.push(`# ${key}${item?.title || t.title || follow?.title ? ` · ${item?.title || t.title || follow?.title}` : ''}`);
  L.push('');
  L.push(`- BOSS: https://boss.bss-b2b.solutions/tasks/${key}`);
  const status = follow?.status || t.status;
  if (status) L.push(`- Status BOSS: ${status}${follow?.assignee || t.assignee ? ` · đang giữ: ${follow?.assignee || t.assignee}` : ''}${t.priority || item?.priority ? ` · ${t.priority || item?.priority}` : ''}${t.due ? ` · hạn ${t.due}` : ''}`);
  if (item?.app || t.app) L.push(`- App: ${item?.app || t.app}`);
  if (info?.shop) L.push(`- Store: ${info.shop}${info.customer?.name ? ` (${info.customer.name})` : ''}${info.partnerUrl ? ` · Partner: ${info.partnerUrl}` : ''}${info.crispUrl ? ` · Crisp: ${info.crispUrl}` : ''}`);
  if (item) L.push(`- Trong app: ${STATE[item.state] ?? item.state}${item.skipReason ? ` (${item.skipReason})` : ''}${item.error ? ` · lỗi: ${one(item.error, 200)}` : ''}${item.costUsd != null ? ` · Claude $${Number(item.costUsd).toFixed(2)}` : ''}`);
  L.push(`- Cập nhật: ${vi(new Date().toISOString())}`);

  if (a) {
    L.push('', '## Kết luận');
    L.push(`- Loại: ${a.type ?? '?'} · độ chắc: ${a.confidence ?? '?'}${a.review?.verdict ? ` · Kiểm định: ${a.review.verdict}${a.review.confidence ? ` (${a.review.confidence})` : ''}` : ''}`);
    if (a.summary) L.push(`- Tóm tắt: ${one(a.summary, 600)}`);
    if (a.rootCause) L.push(`- Nguyên nhân: ${one(a.rootCause, 800)}`);
    if (a.reproduced) L.push(`- Tái hiện lỗi: ${typeof a.reproduced === 'string' ? a.reproduced : `${a.reproduced.state ?? '?'}${a.reproduced.how ? ` · ${one(a.reproduced.how, 300)}` : ''}`}`);
    if (a.solution) L.push(`- Cách giải quyết: ${one(a.solution, 800)}`);
    if (a.consults?.length) for (const c of a.consults) L.push(`- Hỏi chéo ${c.app}: ${one(c.question, 200)} → ${one(c.answer, 300)} (${c.confidence ?? '?'})`);
    if (a.needsAccess) L.push(`- Thiếu quyền truy cập: ${a.needsAccess.kind} · ${one(a.needsAccess.why, 200)}`);
    if (a.needs?.length) L.push(`- Cần hỏi / xác minh: ${a.needs.map((x) => one(x, 160)).join('; ')}`);
    if (item?.escalations?.length) L.push(`- Báo bạn: ${item.escalations.map((e) => one(e.text, 200)).join('; ')}`);
  }
  const sh = item?.shadow ?? feedback?.shadow;
  if (sh) {
    const s = sh;
    L.push('', '## Chạy thử tự động');
    L.push(s.wouldAuto ? `- App sẽ tự làm: ${s.action === 'comment+devhub' ? 'thêm code DevHub + đăng comment' : 'đăng comment'}` : `- App sẽ chờ bạn: ${s.block.join('; ')}`);
    if (feedback?.edit || feedback?.skipReason) L.push(`- Bạn đã: ${feedback.skipReason ? `bỏ qua (${feedback.skipReason})` : `${{ auto: 'app tự đăng bản nháp', kept: 'giữ nguyên bản nháp', light: 'sửa nhẹ bản nháp', rewritten: 'viết lại bản nháp', outside: 'tự viết comment ngoài app', none: 'tự viết comment (app không có bản nháp)' }[feedback.edit] ?? feedback.edit}${feedback.similarity != null && !['none'].includes(feedback.edit) ? ` (giống ${Math.round(feedback.similarity * 100)}%)` : ''}`}${feedback.reopened ? ' · task bị mở lại' : ''}`);
  }
  if (item?.comment?.text) {
    L.push('', `## Comment (${COMMENT[item.comment.state] ?? item.comment.state}${item.comment.at ? `, ${vi(item.comment.at)}` : ''})`, '');
    L.push(item.comment.text.trim().split('\n').map((x) => `> ${x}`).join('\n'));
    if (item.comment.attach?.length) L.push('', `Đính kèm: ${item.comment.attach.join(', ')}`);
    if (item.comment.reason || item.comment.error) L.push('', `Ghi chú: ${one(item.comment.reason ?? item.comment.error, 300)}`);
  }
  if (item?.handoff) {
    const h = item.handoff;
    L.push('', '## Sau comment');
    L.push(`- Status: ${h.status?.state === 'moved' ? `${h.status.from} → CS Review` : h.status?.state === 'kept' ? `giữ ${h.status.from}` : h.status?.state === 'off' ? 'không đổi (bạn tự chuyển)' : `lỗi: ${h.status?.error ?? '?'}`}`);
    L.push(`- Log time: ${h.log?.state === 'logged' ? `${h.log.minutes} phút (${h.log.day})` : h.log?.state === 'skipped' ? `không log: ${h.log.reason}` : `lỗi: ${h.log?.error ?? '?'}`}`);
  }
  if (item?.devhub || a?.devhub?.code) {
    const d = item?.devhub ?? {};
    L.push('', '## DevHub');
    L.push(`- Trạng thái: ${d.state ?? 'đề xuất, chưa thêm'}${d.version != null ? ` · version ${d.version}${d.previousVersion != null ? ` (trước ${d.previousVersion})` : ''}` : ''}${d.note ? ` · ${one(d.note, 200)}` : ''}`);
    if (a?.devhub?.purpose) L.push(`- Mục đích: ${one(a.devhub.purpose, 300)}`);
    if (item?.trial?.state) L.push(`- Thử fix: ${item.trial.state}`);
  }
  if (follow) {
    L.push('', '## Sau khi giao CS');
    if (follow.reopened) L.push(`- CS mở lại ${vi(follow.reopened.at)}: ${follow.reopened.from} → ${follow.reopened.to}${follow.reopened.by ? ` · ${follow.reopened.by}: ${one(follow.reopened.text, 200)}` : ''}`);
    if (follow.stale) L.push(`- ${follow.stale} ngày không có hoạt động`);
    if (follow.closedAt) L.push(`- Đã đóng ${vi(follow.closedAt)} (${follow.status})`);
    for (const x of follow.after ?? []) L.push(`- ${vi(x.at)} ${x.author}: ${one(x.text, 240)}${x.worry ? ' ⚠' : ''}`);
    if (!(follow.after ?? []).length) L.push('- Chưa ai comment sau bạn');
  }
  const ev = [...events.filter((e) => e.kind !== 'tool' && !e.quiet), ...actions].sort((x, y) => String(x.at).localeCompare(String(y.at)));
  if (ev.length) {
    L.push('', `## Diễn biến (${ev.length} dòng${ev.length > 60 ? ', 60 dòng mới nhất' : ''}; thao tác tool từng bước ở timeline.jsonl)`, '');
    for (const e of ev.slice(-60)) {
      const who = e.kind === 'talk' ? `${e.from ?? e.who ?? ''} → ${e.to ?? ''}: ` : e.kind === 'decision' ? `${e.by ?? e.who ?? ''}: ` : '';
      L.push(`- ${vi(e.at)} · ${KIND[e.kind] ?? e.kind} · ${who}${one(e.text ?? e.what, 300)}`);
    }
  }
  if (files.length) {
    L.push('', '## File trong hồ sơ', '');
    for (const f of files) L.push(`- ${f}`);
  }
  return `${L.join('\n')}\n`;
}

// write case.md when it changed (the "Cập nhật" line aside)
export async function writeSummary(dir, md) {
  const strip = (s) => s.replace(/^- Cập nhật: .*$/m, '');
  const old = await readFile(join(dir, 'case.md'), 'utf8').catch(() => null);
  if (old != null && strip(old) === strip(md)) return false;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'case.md'), md);
  return true;
}
