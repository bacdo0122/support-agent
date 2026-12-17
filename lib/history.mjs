// "Task của tôi": every BOSS task assigned to you in Todo or In Progress, and the history of each one.
// Each task's timeline (data/tasks/<KEY>/timeline.jsonl) only grows: one line each time the task changes on BOSS (new,
// status, priority, due, left the pool, CS comment, reopened) or moves in the office (queued → a staff member →
// waiting for you → comment / DevHub…). The same file has the office's handoffs and tool calls (lib/taskdir.mjs).

import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { listTasks, readTimeline } from './taskdir.mjs';

export const POOL_STATUSES = ['Todo', 'In Progress'];

// prev/next: Map key → task (toTask shape); known: key → last status seen elsewhere (your recent tasks, any status)
// → [{key, kind:'boss', text}]
export function diffPool(prev, next, known = new Map()) {
  const out = [];
  for (const [key, t] of next) {
    const o = prev.get(key);
    const was = known.get(key);
    const from = !o && was && !POOL_STATUSES.includes(was) ? `Status ${was} → ${t.status}, ` : '';
    if (!o) out.push({ key, kind: 'boss', status: t.status, text: `${from}${from ? 'vào' : 'Vào'} pool của bạn · ${t.status} · ${t.priority || 'không priority'}${t.due ? ` · hạn ${t.due}` : ''}` });
    else {
      if (o.status !== t.status) out.push({ key, kind: 'boss', status: t.status, text: `Status ${o.status} → ${t.status}` });
      if (o.priority !== t.priority) out.push({ key, kind: 'boss', text: `Priority ${o.priority || '—'} → ${t.priority || '—'}` });
      if (o.due !== t.due) out.push({ key, kind: 'boss', text: `Hạn ${o.due || '—'} → ${t.due || '—'}` });
    }
  }
  for (const [key, o] of prev) {
    if (next.has(key)) continue;
    const now = known.get(key);
    out.push({ key, kind: 'boss', ...(now && now !== o.status ? { status: now } : {}), text: now && now !== o.status ? `Status ${o.status} → ${now} (rời pool, xem ở "chờ người khác")` : `Rời pool (không còn Todo/In Progress của bạn; trước đó ${o.status})` });
  }
  return out;
}

const COMMENT = { posting: 'đang đăng comment', posted: 'đã đăng comment', failed: 'đăng comment lỗi' };
const DEVHUB = {
  deploying: 'đang thêm code DevHub', checking: 'đã lưu version DevHub, đang kiểm store', live: 'code DevHub chạy trên store, hết lỗi',
  'live-unverified': 'code DevHub chạy, chưa thấy hết lỗi', 'live-unchecked': 'code DevHub chạy, chưa kiểm tự động', restoring: 'đang khôi phục DevHub',
  reverted: 'đã khôi phục version DevHub cũ', written: 'đã ghi DevHub (dạng comment)', failed: 'ghi DevHub lỗi', skipped: 'không ghi DevHub',
};
const STATE = { queued: 'Xếp hàng chờ phân tích', analyzing: 'Bắt đầu phân tích', review: 'Chờ bạn duyệt', pending: 'Chờ bạn duyệt phân tích', done: 'Xong', failed: 'Lỗi', skipped: 'Bỏ qua' };

// where a pipeline item is now, as one comparable value and the line that describes the change
export function officeMarks(it) {
  const run = it.office?.find((x) => x.state === 'running');
  return [
    ['state', it.state, () => `${STATE[it.state] ?? it.state}${it.state === 'failed' && it.error ? `: ${String(it.error).slice(0, 160)}` : ''}${it.state === 'skipped' && it.skipReason ? `: ${it.skipReason}` : ''}`],
    ['step', run ? run.name : '', () => (run ? `${run.name} bắt đầu làm (${run.model ?? ''})` : '')],
    ['comment', it.comment?.state ?? '', () => (COMMENT[it.comment?.state] ? `Comment: ${COMMENT[it.comment.state]}` : '')],
    ['devhub', it.devhub?.state ?? '', () => (DEVHUB[it.devhub?.state] ? `DevHub: ${DEVHUB[it.devhub.state]}${it.devhub.version != null ? ` (version ${it.devhub.version})` : ''}` : '')],
    ['boss', it.bossStatus?.state === 'moved' ? 'moved' : '', () => (it.bossStatus?.state === 'moved' ? 'App chuyển status sang In Progress' : '')],
  ];
}

// dir: data/tasks. onWrite(keys): the tasks that got new lines (their case.md is rewritten)
export function createHistory({ dir, now = () => new Date().toISOString(), onWrite = () => {} }) {
  let events = [];
  const marks = new Map(); // key → {state, step, …} last written
  let loaded = null;

  async function load() {
    for (const key of await listTasks(dir)) {
      for (const e of await readTimeline(join(dir, key))) {
        if (!['boss', 'office'].includes(e.kind)) continue; // handoffs and tool calls: caseLog
        e.key ??= key;
        events.push(e);
        if (e.mark) marks.set(e.key, { ...marks.get(e.key), [e.mark]: e.value });
      }
    }
    events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }
  const ready = () => (loaded ??= load());

  async function add(list) {
    await ready();
    if (!list.length) return;
    const lines = list.map((e) => ({ at: e.at ?? now(), ...e }));
    events.push(...lines);
    const by = new Map();
    for (const e of lines) by.set(e.key, [...(by.get(e.key) ?? []), e]);
    for (const [key, ls] of by) {
      await mkdir(join(dir, key), { recursive: true });
      await appendFile(join(dir, key, 'timeline.jsonl'), ls.map((e) => JSON.stringify(e)).join('\n') + '\n');
    }
    onWrite([...by.keys()]);
  }

  // pipeline items → a line for each change since last time (first sight of a task writes its current place)
  async function track(items) {
    await ready();
    const out = [];
    for (const it of items) {
      const first = !marks.has(it.key);
      const m = marks.get(it.key) ?? {};
      // a task already there before history existed: its current place, dated when it last changed
      const at = first ? it.finishedAt ?? it.updatedAt ?? it.createdAt ?? undefined : undefined;
      for (const [mark, value, text] of officeMarks(it)) {
        if ((m[mark] ?? '') === (value ?? '')) continue;
        m[mark] = value;
        const t = text();
        out.push({ ...(at ? { at } : {}), key: it.key, kind: 'office', mark, value, text: t, ...(t ? {} : { quiet: true }) });
      }
      marks.set(it.key, m);
    }
    await add(out);
  }

  return {
    ready,
    add,
    track,
    forKey: async (key) => (await ready(), events.filter((e) => e.key === key && !e.quiet)),
    all: async () => (await ready(), events),
  };
}

// a task's folder (data/tasks/<KEY>): handoffs, decisions and every tool call, oldest first (last `max` lines)
export async function caseLog(dir, max = 600) {
  const out = [];
  for (const m of await readTimeline(dir)) {
    if (m.kind === 'talk') out.push({ at: m.at, kind: 'talk', who: m.from, to: m.to, text: String(m.text ?? '').slice(0, 1200) });
    else if (m.kind === 'decision') out.push({ at: m.at, kind: 'decision', who: m.by, text: String(m.what ?? '').slice(0, 600) });
    else if (m.kind === 'tool') out.push({ at: m.at, kind: 'tool', who: m.step, text: String(m.text ?? '').slice(0, 400) });
  }
  // a folder in the old layout (data/cases before 23/11/2026, eval runs)
  const read = async (name, map) => {
    const text = await readFile(`${dir}/${name}`, 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(map(JSON.parse(line)));
      } catch {
        // skipped
      }
    }
  };
  await read('messages.jsonl', (m) => ({ at: m.at, kind: 'talk', who: m.from, to: m.to, text: String(m.text ?? '').slice(0, 1200) }));
  await read('decisions.jsonl', (m) => ({ at: m.at, kind: 'decision', who: m.by, text: String(m.what ?? '').slice(0, 600) }));
  await read('tools.jsonl', (m) => ({ at: m.at, kind: 'tool', who: m.step, text: String(m.text ?? '').slice(0, 400) }));
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return out.slice(-max);
}

// your actions log (actions.jsonl): writes that name this task (comments, status, DevHub saves…)
const WRITES = /(add_task_comment|update_task_comment|update_task|log_time|devhub_write|request_task_attachment_upload|^devhub:)/;
export async function actionsFor(file, key) {
  const text = await readFile(file, 'utf8').catch(() => '');
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.includes(key)) continue;
    try {
      const a = JSON.parse(line);
      if (!WRITES.test(a.tool ?? '')) continue;
      const tool = String(a.tool).replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
      const at = new Date(String(a.ts).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).toISOString();
      out.push({ at, key, kind: 'action', text: `${a.session === 'support-agent' ? 'App' : 'Claude CLI'}: ${tool}` });
    } catch {
      // skipped
    }
  }
  return out;
}
