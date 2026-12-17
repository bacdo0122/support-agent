// "Đã giao CS": the tasks you answered and handed on, followed until they close, whoever holds them now.
// Which tasks: every task you commented on in the last 30 days (actions log: Claude CLI or the app), and every task
// of yours in another status (CS Review, Research…). Every 15 min, one at a time (BOSS rate-limits bursts):
// read_task (status, assignee) + read_task_comments. Kept in data/follow.json.
//
// What it tells you:
//  - a new comment from someone else after your last comment (CS/the customer answered), and whether it sounds like
//    "still broken" (worry) or brings a new image/video;
//  - the task came back to Todo / In Progress (reopened), with the comment that came with it;
//  - the task sits in CS Review with nothing happening for more than 3 days (stale);
//  - closed (Resolved / Cancel…): shown 2 days, then no longer read.
// Only reads BOSS. "Đã xem" on the page marks the new comments / the reopen as seen.

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { POOL_STATUSES } from './history.mjs';
import { richText } from './taskdata.mjs';

export const CLOSED = ['Resolved', 'Cancel', 'Closed', 'Done'];
const DAY = 86400000;
const APPS = { 'bss-b2b-solution': 'Solution', 'bss-b2b-quote': 'Quote', 'bss-b2b-lock': 'Lock' };
// "still broken / not done" in Vietnamese or English, or a new screenshot / video
export const WORRY = /(vẫn|chưa (được|ổn|hết|fix|work|hiện|chạy)|không (được|hoạt động|hiện|chạy|thấy|work)|lại bị|bị lại|vẫn còn|mở lại|still|not work|doesn'?t work|isn'?t|not fixed|again|reopen|same issue|no luck)/i;
const MEDIA = /(<img\b|<video\b|loom\.com|drive\.google\.com|\.mp4|\.mov|youtu)/i;

const at = (x) => {
  const n = Date.parse(x ?? '');
  return Number.isNaN(n) ? null : n;
};
export const excerpt = (html, n = 240) => {
  const s = richText(html).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// actions log (JSON lines) → key → last time you added a comment to it (ms)
export function commentedKeys(text, sinceMs = 0) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    if (!line.includes('add_task_comment')) continue;
    try {
      const a = JSON.parse(line);
      if (!String(a.tool ?? '').endsWith('add_task_comment')) continue;
      const key = String(a.input?.task ?? a.input?.task_name ?? a.input?.task_id ?? '').match(/[A-Z0-9]+-\d+/)?.[0];
      const t = at(String(a.ts ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      if (!key || t == null || t < sinceMs) continue;
      if (t > (out.get(key) ?? 0)) out.set(key, t);
    } catch {
      // a broken line is skipped
    }
  }
  return out;
}

// comments (oldest first or not) → your last comment, and what others wrote after it
export function readComments(items = []) {
  const list = [...items].map((c) => ({ ...c, t: at(c.createdAt) })).filter((c) => c.t != null).sort((a, b) => a.t - b.t);
  const mine = list.filter((c) => c.isMine);
  const myAt = mine.length ? mine.at(-1).t : null;
  const others = list.filter((c) => !c.isMine);
  const after = others.filter((c) => myAt == null || c.t > myAt);
  const last = others.at(-1) ?? null;
  return {
    myAt,
    lastOtherAt: last?.t ?? null,
    after: after.map((c) => ({ author: c.author ?? '', at: new Date(c.t).toISOString(), text: excerpt(c.body), worry: WORRY.test(richText(c.body)), media: MEDIA.test(String(c.body ?? '')) })).slice(-5),
    afterCount: after.length,
  };
}

// one task's state after a new look → events (history lines / feed) and the new record
export function step(prev, task, comments, nowMs) {
  const status = task.status ?? prev?.status ?? '';
  const c = readComments(comments);
  const rec = {
    key: task.name ?? prev?.key,
    title: task.title ?? prev?.title ?? '',
    app: APPS[task.relatedApp] ?? prev?.app ?? 'Khác',
    priority: task.priority ?? prev?.priority ?? '',
    assignee: task.assignee?.name ?? prev?.assignee ?? '',
    status,
    // when it entered this status: seen by us, else BOSS' last update (first sight)
    statusAt: prev && prev.status === status ? prev.statusAt : prev ? nowMs : at(task.updatedAt) ?? nowMs,
    reopenCount: Number(task.reopen) || 0,
    myAt: c.myAt ?? prev?.myAt ?? null,
    lastOtherAt: c.lastOtherAt,
    after: c.after,
    afterCount: c.afterCount,
    // first sight: what is already there is not news
    seenAt: prev?.seenAt ?? nowMs,
    reopened: prev?.reopened ?? null,
    // closed before we first looked: when BOSS says it was resolved
    closedAt: CLOSED.includes(status) ? prev?.closedAt ?? (prev ? nowMs : at(task.resolvedAt) ?? at(task.updatedAt) ?? nowMs) : null,
    readAt: nowMs,
    error: null,
  };
  const events = [];
  if (!prev) return { rec, events };
  const k = rec.key;
  // new comments from others since the last look
  const fresh = c.after.filter((x) => at(x.at) > (prev.lastOtherAt ?? 0));
  for (const x of fresh) {
    events.push({ key: k, kind: 'boss', text: `Comment mới của ${x.author}${x.worry ? ' (có vẻ chưa xong)' : ''}${x.media ? ' (có ảnh/video)' : ''}: ${x.text.slice(0, 160)}`, level: x.worry || x.media ? 'attention' : 'info', title: `${x.author || 'Người khác'} comment sau bạn` });
  }
  const back = POOL_STATUSES.includes(status) && prev.status && !POOL_STATUSES.includes(prev.status);
  const counted = rec.reopenCount > (prev.reopenCount ?? 0);
  if (back || (counted && !CLOSED.includes(status))) {
    const why = c.after.at(-1) ?? null;
    rec.reopened = { at: new Date(nowMs).toISOString(), from: prev.status, to: status, by: why?.author ?? '', text: why?.text ?? '' };
    events.push({ key: k, kind: 'boss', level: 'attention', title: 'CS mở lại task', text: `CS mở lại: ${prev.status} → ${status}${why ? ` · ${why.author}: ${why.text.slice(0, 160)}` : ''}` });
  }
  if (rec.closedAt && !prev.closedAt) events.push({ key: k, kind: 'boss', level: 'info', title: `Đã đóng (${status})`, text: `Đã đóng: ${prev.status} → ${status}${rec.assignee ? ` (${rec.assignee})` : ''}` });
  return { rec, events };
}

// the record → what the page shows
export function viewOf(r, nowMs, staleDays = 3) {
  const unseen = r.after.filter((x) => at(x.at) > Math.max(r.seenAt ?? 0, r.myAt ?? 0));
  const waiting = !POOL_STATUSES.includes(r.status) && !r.closedAt;
  const lastAct = Math.max(r.statusAt ?? 0, r.lastOtherAt ?? 0, r.myAt ?? 0) || null;
  const idle = lastAct ? nowMs - lastAct : null;
  const reopened = r.reopened && at(r.reopened.at) > (r.seenAt ?? 0) && POOL_STATUSES.includes(r.status) ? r.reopened : null;
  return {
    key: r.key, title: r.title, app: r.app, priority: r.priority, assignee: r.assignee, status: r.status,
    statusAt: r.statusAt ? new Date(r.statusAt).toISOString() : null,
    myAt: r.myAt ? new Date(r.myAt).toISOString() : null,
    lastAt: lastAct ? new Date(lastAct).toISOString() : null,
    after: r.after, afterCount: r.afterCount,
    unseen: unseen.length, worry: unseen.some((x) => x.worry || x.media),
    reopened,
    waiting,
    stale: waiting && idle != null && idle > staleDays * DAY ? Math.floor(idle / DAY) : 0,
    closedAt: r.closedAt ? new Date(r.closedAt).toISOString() : null,
    readAt: r.readAt ? new Date(r.readAt).toISOString() : null,
    error: r.error ?? null,
  };
}

export function createFollow({
  client, path, actionsFile, extraKeys = () => [], onChange = () => {}, onEvents = () => {},
  now = () => Date.now(), everyMs = 15 * 60000, staleDays = 3, windowDays = 30, gapMs = 1500, sleep = (ms) => new Promise((res) => setTimeout(res, ms)),
}) {
  let state = { tasks: {} };
  let loaded = null;
  let running = false;
  let view = {};
  let timer = null;

  const load = () => (loaded ??= readFile(path, 'utf8').then((t) => { state = { tasks: {}, ...JSON.parse(t) }; }).catch(() => {}));
  async function save() {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(state));
    await rename(`${path}.tmp`, path);
  }

  // what to follow: commented by you lately, given by the server (yours in another status, comments posted by the app)
  async function candidates() {
    const t = now();
    const keys = new Set(commentedKeys(await readFile(actionsFile, 'utf8').catch(() => ''), t - windowDays * DAY).keys());
    for (const k of extraKeys()) keys.add(k);
    for (const [k, r] of Object.entries(state.tasks)) {
      if (r.closedAt) continue;
      const last = Math.max(r.myAt ?? 0, r.lastOtherAt ?? 0, r.statusAt ?? 0);
      if (last > t - windowDays * DAY) keys.add(k); // still moving: keep following though your comment got old
    }
    // closed for 2 days: no more reads
    return [...keys].filter((k) => !(state.tasks[k]?.closedAt && t - state.tasks[k].closedAt > 2 * DAY));
  }

  async function refresh({ force = false } = {}) {
    if (!client || running) return;
    running = true;
    await load();
    let changed = false;
    const events = [];
    try {
      const keys = await candidates();
      for (const key of keys) {
        const prev = state.tasks[key];
        if (!force && prev?.readAt && now() - prev.readAt < everyMs - 30000) continue;
        try {
          if (changed) await sleep(gapMs); // BOSS rate-limits bursts
          const task = await client.callTool('read_task', { task_id: key, fields: ['name', 'title', 'status', 'priority', 'relatedApp', 'assignee', 'updatedAt', 'reopen', 'resolvedAt'] });
          if (!task?.name) throw new Error('không đọc được task');
          await sleep(gapMs);
          const cm = await client.callTool('read_task_comments', { task_id: key, fields: ['author', 'body', 'isMine', 'createdAt'] });
          const { rec, events: ev } = step(prev, task, cm?.items ?? [], now());
          state.tasks[key] = rec;
          events.push(...ev);
        } catch (err) {
          // too many calls: stop this round, the rest are read on the next minute
          if (/429|rate/i.test(err.message)) {
            changed = true;
            break;
          }
          if (prev) state.tasks[key] = { ...prev, readAt: now(), error: err.message };
          else state.tasks[key] = { key, title: '', app: 'Khác', status: '', after: [], afterCount: 0, readAt: now(), seenAt: now(), error: err.message };
        }
        changed = true;
      }
      // forget what closed / went quiet long ago
      for (const [k, r] of Object.entries(state.tasks)) {
        const last = Math.max(r.closedAt ?? 0, r.myAt ?? 0, r.lastOtherAt ?? 0, r.statusAt ?? 0, r.readAt ?? 0);
        if (now() - last > 2 * windowDays * DAY) delete state.tasks[k];
      }
      if (changed) await save();
    } finally {
      running = false;
    }
    if (events.length) await onEvents(events);
    rebuild();
  }

  function rebuild() {
    const t = now();
    const next = {};
    for (const [k, r] of Object.entries(state.tasks)) {
      if (r.closedAt && t - r.closedAt > 2 * DAY) continue;
      if (!r.status) continue; // never read yet
      next[k] = viewOf(r, t, staleDays);
    }
    if (JSON.stringify(next) !== JSON.stringify(view)) {
      view = next;
      onChange(view);
    }
  }

  async function seen(key) {
    await load();
    const r = state.tasks[key];
    if (!r) return false;
    r.seenAt = now();
    await save();
    rebuild();
    return true;
  }

  return {
    load: async () => (await load(), rebuild()),
    refresh,
    rebuild,
    seen,
    view: () => view,
    start() {
      load().then(() => (rebuild(), refresh())).catch(() => {});
      timer = setInterval(() => refresh().catch(() => {}), 60000); // each task is read again once its 15 min are up
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
  };
}
