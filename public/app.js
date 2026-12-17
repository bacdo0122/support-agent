// Browser side: one EventSource per machine (this one + PEERS), merged into one view.

import { createOffice } from './office.js';
import { createDemo, isDemoKey, demoShot } from './demo.js';
import { en } from './office-en.js';

const BOSS_URL = 'https://boss.bss-b2b.solutions/tasks/';
const STATUS_CLASS = { Todo: 'st-todo', 'In Progress': 'st-progress', Research: 'st-research', 'CS Review': 'st-review', Resolved: 'st-done', Cancel: 'st-cancel' };
const SESSION_LABEL = { waiting: 'Chờ bạn duyệt', working: 'Đang làm', idle: 'Đang nghỉ', ended: 'Đã đóng' };
const STATUS_EN = { waiting: 'Waiting for you', working: 'Working', idle: 'Resting', ended: 'Closed' }; // the office is in English

// origin ('' = this page's server) → {origin, machine, connected, boss, sessions: Map, feed: []}
const sources = new Map();
const ui = { q: '', feedFilter: 'all', notify: false, view: 'pool' };

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const ictToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const hm = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min}p`);
const ago = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'vừa xong';
  if (s < 3600) return `${Math.floor(s / 60)} phút`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ`;
  return `${Math.floor(s / 86400)} ngày`;
};
const clock = (iso) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

function taskLink(key, cls = 'tag') {
  if (demoKey(key)) return el('span', cls, key); // demo tasks do not exist on BOSS
  const a = el('a', cls, key);
  a.href = BOSS_URL + encodeURIComponent(key);
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}
const chip = (status) => el('span', `chip ${STATUS_CLASS[status] ?? ''}`, status);

// ---------- merged views ----------
// Every machine polls BOSS; show the freshest successful copy.
function bossSource() {
  const all = [...sources.values()].filter((s) => s.boss);
  const ok = all.filter((s) => s.boss.ok).sort((a, b) => String(b.boss.lastPoll).localeCompare(String(a.boss.lastPoll)));
  return ok[0] ?? all[0] ?? null;
}
const boss = () => bossSource()?.boss ?? null;
const multi = () => sources.size > 1;

function allSessions() {
  const out = [];
  for (const src of sources.values()) {
    for (const s of src.sessions.values()) out.push({ ...s, key: `${src.origin}|${s.id}`, machine: multi() ? src.machine : '' });
  }
  return out;
}

function allFeed() {
  const bs = bossSource();
  const out = [];
  for (const src of sources.values()) {
    for (const i of src.feed) {
      if (i.kind === 'boss' && src !== bs) continue;
      out.push({ ...i, key: `${src.origin}|${i.id}`, machine: multi() ? src.machine : '' });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------- header ----------
function renderHeader() {
  const b = boss();
  const pill = $('#boss-pill');
  pill.className = 'pill' + (b?.ok ? ' ok' : b?.error ? ' err' : '');
  $('#boss-text').textContent = b?.ok ? `BOSS · cập nhật ${clock(b.lastPoll)}${b.cut ? ' · bị cắt bớt' : ''}` : b?.error ?? 'Đang kết nối…';
  pill.title = b?.error ?? '';
  const w = b?.worklog;
  $('#st-today').textContent = w ? hm(w.todayMin) : '—';
  $('#st-week').textContent = w ? hm(w.weekMin) : '—';
  $('#st-tasks').textContent = w ? String(w.taskCount) : '—';

  const box = $('#machines');
  box.replaceChildren();
  for (const src of sources.values()) {
    const p = el('span', 'pill' + (src.connected ? ' ok' : ' err'));
    p.append(el('span', 'dot'), el('span', '', `${src.machine ?? src.origin}${src.connected ? '' : ' · offline'}`));
    p.title = src.origin || location.origin;
    box.append(p);
  }
}

// Tokens of the app's Claude runs / all Claude Code use on this machine, last 7 days (ccusage on the server).
const tok = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
function renderUsage(u) {
  const b = $('#st-usage');
  const box = $('#st-usage-box');
  if (!u) return;
  if (!u.app || !u.all) {
    b.textContent = '—';
    box.title = u.error ? `ccusage lỗi: ${u.error}` : 'Đang đọc mức dùng token…';
    return;
  }
  const pct = u.all.tokens ? Math.round((u.app.tokens / u.all.tokens) * 1000) / 10 : 0;
  b.textContent = `${tok(u.app.tokens)} / ${tok(u.all.tokens)}`;
  const line = (name, x) => `${name}: ${x.tokens.toLocaleString('vi-VN')} token (${x.sessions} phiên) · vào ${tok(x.input)}, ra ${tok(x.output)}, đọc cache ${tok(x.cacheRead)}, ghi cache ${tok(x.cacheWrite)} · ≈ $${x.cost.toFixed(2)} giá API`;
  box.title = [`${u.days} ngày gần nhất (ccusage), app chiếm ${pct}% token`, line('App (claude -p của app)', u.app), line('Tổng Claude Code trên máy', u.all),
    `Cập nhật ${u.at ? clock(u.at) : '—'} · 10 phút một lần, hoặc khi bấm Làm mới BOSS${u.error ? ` · lần gần nhất lỗi: ${u.error}` : ''}`].join('\n');
}

// ---------- sessions ----------
function sessionsByTask() {
  const m = new Map();
  for (const s of allSessions()) if (s.task && s.status !== 'ended') m.set(s.task, s);
  return m;
}

function renderSessions() {
  const all = allSessions();
  const by = (st) => all.filter((s) => s.status === st).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const groups = [['waiting', 'Cần bạn duyệt'], ['working', 'Đang làm'], ['idle', 'Đang nghỉ'], ['ended', 'Đã đóng']];
  const waiting = by('waiting').length;
  $('#n-wait').textContent = waiting;
  $('#n-work').textContent = by('working').length;
  $('#n-idle').textContent = by('idle').length;
  $('#sess-summary').textContent = all.length ? `${all.length} phiên đang theo dõi` : 'Chưa có phiên nào gửi sự kiện.';
  $('#sess-hint').hidden = all.length > 0;
  updateTitle(waiting);

  const list = $('#sess-list');
  list.replaceChildren();
  for (const [st, label] of groups) {
    const items = by(st);
    if (!items.length) continue;
    list.append(el('p', 'sess-group', `${label} · ${items.length}`));
    for (const s of items) {
      const card = el('div', `sess ${s.status}`);
      const top = el('div', 'sess-top');
      top.append(el('span', `dot ${s.status}`), el('span', 'sess-name', s.project), el('span', 'sess-time', ago(s.updatedAt)));
      top.title = s.cwd;
      card.append(top);
      const tags = el('div', 'sess-task');
      if (s.machine) tags.append(el('span', 'tag', s.machine));
      if (s.task) tags.append(taskLink(s.task));
      if (s.skill) tags.append(el('span', 'tag', '/' + s.skill));
      if (s.subagents > 0) tags.append(el('span', 'tag', `${s.subagents} trợ lý`));
      if (tags.childElementCount) card.append(tags);
      const line = s.status === 'waiting' ? `Chờ duyệt: ${s.waitingFor}` : s.lastAction || s.prompt || SESSION_LABEL[s.status];
      card.append(el('div', 'sess-action', line));
      list.append(card);
    }
  }
}

// ---------- desks (list view) ----------
// "Assign cho tôi" on the task cards: key → 'busy' | 'done' | error text
let canAssign = false;
const assignState = new Map();
function assignButton(t, mine) {
  const st = assignState.get(t.key);
  if (mine || st === 'done') return el('span', 'assign-done', 'Đã assign cho bạn');
  const b = el('button', 'assign-btn', st === 'busy' ? 'Đang assign…' : 'Assign cho tôi');
  b.type = 'button';
  b.disabled = st === 'busy';
  b.title = `Đổi người xử lý ${t.key} trên BOSS thành bạn (không đổi gì khác)`;
  b.addEventListener('click', async () => {
    assignState.set(t.key, 'busy');
    renderDesks();
    try {
      const r = await fetch(`/api/assign/${t.key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Lỗi ${r.status}`);
      assignState.set(t.key, 'done');
    } catch (e) {
      assignState.set(t.key, String(e.message));
      alertLine(`Assign ${t.key} không được: ${e.message}`);
    }
    renderDesks();
  });
  const wrap = el('div', 'assign-row');
  wrap.append(b);
  if (st && st !== 'busy') wrap.append(el('span', 'assign-err', st));
  return wrap;
}

function renderDesks() {
  const tasks = boss()?.tasks ?? [];
  const mineKeys = new Set((boss()?.assigned ?? []).map((t) => t.key));
  const today = ictToday();
  const q = ui.q.trim().toLowerCase();
  const claude = sessionsByTask();
  const rank = (t) => (claude.has(t.key) ? 0 : t.priority === 'Urgent' ? 1 : 2);

  for (const desk of document.querySelectorAll('.desk')) {
    const app = desk.dataset.app;
    const mine = tasks.filter((t) => t.app === app);
    $('.desk-n', desk).textContent = mine.length;
    const urgent = mine.filter((t) => t.priority === 'Urgent').length;
    $('.desk-urgent', desk).textContent = urgent ? `${urgent} urgent` : '';

    const shown = mine
      .filter((t) => !q || `${t.key} ${t.title} ${t.assignee}`.toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b) || (a.due || '9999').localeCompare(b.due || '9999'));

    const list = $('.desk-list', desk);
    list.replaceChildren();
    if (!shown.length) list.append(el('div', 'empty', boss()?.ok ? (ui.q ? 'Không có task Todo nào khớp.' : 'Không có task Todo.') : 'Chưa có dữ liệu BOSS.'));
    for (const t of shown) {
      const s = claude.get(t.key);
      const card = el('div', 'card' + (s ? ' has-claude' : '') + (s?.status === 'waiting' ? ' claude-waiting' : ''));
      const top = el('div', 'card-top');
      top.append(taskLink(t.key), chip(t.status));
      if (t.priority === 'Urgent') top.append(el('span', 'urgent-tag', 'Urgent'));
      card.append(top, el('div', 'card-title', t.title));
      const meta = el('div', 'card-meta');
      if (t.assignee) meta.append(el('span', '', t.assignee));
      if (t.due) meta.append(el('span', t.due < today ? 'overdue' : '', `hạn ${t.due}`));
      card.append(meta);
      if (s) card.append(el('div', 'claude-badge', `Claude · ${s.project}${s.machine ? ' · ' + s.machine : ''} · ${SESSION_LABEL[s.status]}`));
      if (canAssign) card.append(assignButton(t, mineKeys.has(t.key)));
      list.append(card);
    }
  }
}

// ---------- my worklog ----------
function renderMine() {
  const w = boss()?.worklog;
  const rows = $('#mine-rows');
  rows.replaceChildren();
  $('#mine-note').textContent = w ? `${w.taskCount} task, ${hm(w.totalMin)} trong khoảng đã tải` : '';
  for (const t of w?.recent ?? []) {
    const tr = el('tr');
    const key = el('td', 'nowrap');
    key.append(taskLink(t.key));
    const st = el('td', 'nowrap');
    st.append(chip(t.status));
    tr.append(key, el('td', '', t.title), st, el('td', 'num', String(t.minutes)), el('td', 'nowrap', t.last));
    rows.append(tr);
  }
}

// ---------- feed ----------
function renderFeed() {
  const f = ui.feedFilter;
  const feed = allFeed();
  const items = feed
    .filter((i) => f === 'all' || (f === 'attention' ? i.level === 'attention' : i.kind === f))
    .slice(-150)
    .reverse();
  const attn = feed.filter((i) => i.level === 'attention' && Date.now() - Date.parse(i.at) < 3600000).length;
  const badge = $('#n-attn');
  badge.hidden = attn === 0;
  badge.textContent = attn;
  const tabBadge = $('#n-attn-tab');
  tabBadge.hidden = attn === 0;
  tabBadge.textContent = attn;

  const list = $('#feed-list');
  list.replaceChildren();
  for (const i of items) {
    const fresh = Date.now() - Date.parse(i.at) < 4000;
    const li = el('li', `item ${i.kind} ${i.level}` + (fresh ? ' fresh' : ''));
    const top = el('div', 'item-top');
    const who = i.kind === 'claude' ? (i.session?.project ?? 'Claude') + (i.machine ? ` · ${i.machine}` : '') : i.app ? `BOSS · ${i.app}` : 'BOSS';
    top.append(el('span', 'item-src', who));
    if (i.task) top.append(taskLink(i.task));
    top.append(el('span', 'item-time', clock(i.at)));
    li.append(top, el('div', 'item-title', i.title));
    if (i.detail) li.append(el('div', 'item-detail', i.detail));
    list.append(li);
  }
}

// ---------- office ----------
const popover = $('#popover');
let popKey = null;

function showPopover(s, at) {
  popKey = s?.key ?? null;
  if (!s) {
    popover.hidden = true;
    return;
  }
  popover.replaceChildren();
  const head = el('div', 'pop-head');
  const close = el('button', 'pop-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => {
    showPopover(null);
    office.deselect();
  });
  head.append(el('span', `dot ${s.status}`), el('span', 'pop-name', en(s.project)), close);
  popover.append(head);
  const row = (label, value) => {
    if (!value) return;
    const r = el('div', 'pop-row', label + ': ');
    if (value instanceof Node) r.append(value);
    else r.append(el('b', '', value));
    popover.append(r);
  };
  row('Status', s.staff && s.status === 'idle' ? 'Free' : STATUS_EN[s.status]);
  if (s.staff) {
    row('Role', s.desc);
    row('Model', s.machine);
  } else row('Machine', s.machine);
  row('Task', s.task ? taskLink(s.task) : null);
  row('Skill', s.skill ? '/' + s.skill : null);
  row(s.status === 'waiting' ? 'Waiting for' : 'Last action', en(s.status === 'waiting' ? s.waitingFor : s.lastAction));
  row('Request', s.prompt);
  row('Folder', s.cwd);
  if (s.updatedAt) row('Updated', ago(s.updatedAt) + ' ago');
  if (s.agent || (s.staff && s.task)) {
    const go = el('button', 'pop-go', 'Open in the queue');
    go.type = 'button';
    go.addEventListener('click', () => (showPopover(null), openTask(s.task)));
    popover.append(go);
  }
  popover.hidden = false;
  const wrap = popover.parentElement.getBoundingClientRect();
  const w = popover.offsetWidth;
  const h = popover.offsetHeight;
  popover.style.left = Math.max(8, Math.min(at.x + 12, wrap.width - w - 8)) + 'px';
  popover.style.top = Math.max(8, Math.min(at.y - h / 2, wrap.height - h - 8)) + 'px';
}

// close: the × button, Esc, a click anywhere outside the card, or clicking the same person again
const closePopover = () => {
  if (popover.hidden) return;
  showPopover(null);
  office.deselect();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePopover();
});
document.addEventListener('pointerdown', (e) => {
  if (!popover.hidden && !popover.contains(e.target) && e.target !== $('#office')) closePopover();
}, true);

const office = createOffice($('#office'), {
  onSelect: (s, at) => {
    if (s && s.key === popKey && !popover.hidden) return closePopover();
    showPopover(s, at);
  },
  onView: ({ zoom }) => ($('#oz-level').textContent = `${Math.round(zoom * 100)}%`),
});
$('#oz-fit').addEventListener('click', () => office.fit());
$('#oz-in').addEventListener('click', () => office.zoomBy(1.25));
$('#oz-out').addEventListener('click', () => office.zoomBy(0.8));
$('#oz-shot').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = office.snapshot();
  a.download = `phong-support-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
  a.click();
});

// One agent per approval-queue task on this machine, in the room of the task's app; it leaves when the task is done or skipped.
// With the office on (lib/office.mjs) the queue is staff at fixed desks instead, and each task is a case folder moving
// from desk to desk (officeStaff below).
const APP_ROOMS = ['Solution', 'Quote', 'Lock'];
let serverSettings = {};
function pipelineAgents() {
  const agents = [];
  if (serverSettings.office) return agents;
  for (const it of localPipeline()) {
    if (['done', 'skipped'].includes(it.state) || it.demo) continue; // demo tasks are always shown as case folders
    let status = 'working';
    let lastAction = '';
    let waitingFor = '';
    if (it.state === 'pending') [status, waitingFor] = ['waiting', it.note ? 'no longer Todo, approve to analyze' : 'approve analysis'];
    else if (it.state === 'queued') lastAction = it.bossStatus?.state === 'moving' ? 'Moving the status to In Progress' : 'Waiting for its turn';
    else if (it.state === 'analyzing') {
      const step = it.office?.find((s) => s.state === 'running');
      lastAction = step ? `${step.name} is working` : it.verify?.state === 'running' ? 'Checking each answer' : 'Running /analyze-boss-task';
    }
    else if (it.state === 'failed') [status, waitingFor] = ['waiting', `error: ${it.error ?? ''}`];
    else if (it.state === 'login') [status, waitingFor] = ['waiting', 'you to sign in to the browser'];
    else if (it.comment?.state === 'posting') lastAction = 'Posting the comment';
    else if (it.devhub?.state === 'running') lastAction = 'Writing DevHub';
    else if (it.asking) lastAction = 'Checking again after your question';
    else if (it.trial?.state === 'running') lastAction = 'Trial fix on the store (nothing saved)';
    else if (['enabling', 'checking', 'reverting'].includes(it.devhub?.live?.state)) lastAction = 'Enabling the DevHub code and checking the store';
    else [status, waitingFor] = ['waiting', 'approve solution'];
    const app = APP_ROOMS.includes(it.app) ? it.app : APP_ROOMS.includes(it.analysis?.app) ? it.analysis.app : 'Chung';
    agents.push({
      id: `agent-${it.key}`, key: `agent|${it.key}`, agent: true, project: `Agent #${it.key.split('-').pop()}`, task: it.key, app,
      status, lastAction, waitingFor, prompt: it.title, skill: 'analyze-boss-task', cwd: '', machine: '', subagents: 0, updatedAt: it.updatedAt,
    });
  }
  return agents;
}

// ---- the office: staff with their own desk, case folders, handoff bubbles ----
const STAFF = [
  { role: 'clerk', name: 'Records Clerk', model: 'code', desk: { room: 'Records', i: 0 }, desc: 'Opens the case file: task, comments, Crisp chat and images, read in advance' },
  { role: 'librarian', name: 'Librarian', model: 'sonnet', desk: { room: 'Library', i: 0 }, desc: 'Picks the precedents and lessons that really match, and what to check first' },
  { role: 'receptionist', name: 'Receptionist', model: 'haiku', desk: { room: 'Reception', i: 0 }, desc: 'Sorts the task, flags tasks that involve several apps and missing info' },
  { role: 'reviewer', name: 'Reviewer', model: 'opus', desk: { room: 'Review', i: 0 }, desc: "Checks each claim of the specialist, fixes it or marks it unsure; sends the case back once if it is wrong" },
  { role: 'editor', name: 'Editor', model: 'sonnet', desk: { room: 'Editor', i: 0 }, desc: 'Writes the 4-section comment for CS from the reviewed conclusion' },
  ...APP_ROOMS.map((app) => ({ role: 'analyst', app, name: `${app} Specialist`, model: 'opus', desk: { room: app, i: 0 }, desc: `Analyzes ${app} tasks (/analyze-boss-task + the ${app} knowledge pack); answers questions from other apps; trial fix, follow-up, DevHub` })),
];
// the desk a step is worked at: specialist steps at the app's specialist, the rest at their own role
const deskRole = (st, it) => (['analyst', 'redo', 'followup'].includes(st.role) ? staffKey({ role: 'analyst', app: appOf(it) })
  : st.role === 'consult' ? staffKey({ role: 'analyst', app: st.app }) : st.role === 'review2' ? staffKey({ role: 'reviewer' }) : staffKey({ role: st.role }));
const staffKey = (st) => `staff|${st.role}${st.app ? '|' + st.app : ''}`;
const appOf = (it) => (APP_ROOMS.includes(it.app) ? it.app : APP_ROOMS.includes(it.analysis?.app) ? it.analysis.app : 'Solution');
const NEEDS_YOU = (it) => it.state === 'pending' || it.state === 'failed' || it.state === 'login' || (it.state === 'review' && !busyAfterReview(it));
const busyAfterReview = (it) => it.comment?.state === 'posting' || it.devhub?.state === 'running' || it.asking || it.trial?.state === 'running'
  || ['enabling', 'checking', 'reverting'].includes(it.devhub?.live?.state);

// ?demo=1: three fake tasks go through the whole flow (public/demo.js). Their buttons stay in this tab: act() never
// sends a demo task to the server. ?demo=1&speed=2 to go faster; the banner on top changes the speed or resets.
const DEMO = new URLSearchParams(location.search).has('demo');
// only with ?demo=1: a real task that one day has the same key is never touched
function demoKey(key) {
  return DEMO && isDemoKey(key);
}
let demoQueued = false;
// in the demo the auto-analysis switch drives the demo tasks only (the server's setting is left alone)
let demoAuto = null;
let demoShadowSeen = '[]';
const demo = DEMO ? createDemo({
  speed: Number(new URLSearchParams(location.search).get('speed')) || 1,
  auto: () => demoAuto === true,
  handoff: () => serverSettings.autoHandoff !== false,
  onChange: () => {
    if (demoQueued) return;
    demoQueued = true;
    setTimeout(() => {
      demoQueued = false;
      renderApprovals();
      renderOffice();
      // a finished demo task, or its comparison arriving a moment later
      const sig = JSON.stringify(demo?.shadowLog().map((r) => [r.key, r.at, r.edit]));
      if (sig !== demoShadowSeen) {
        demoShadowSeen = sig;
        renderLearn(true);
      }
    }, 0);
  },
}) : null;
if (demo) {
  const bar = el('div', 'demo-banner');
  bar.append(el('b', '', 'DEMO'), el('span', '', 'Dữ liệu giả cho buổi giới thiệu. Nút của task demo chỉ chạy trong tab này: không gọi Claude, không ghi BOSS, DevHub hay store.'));
  const speeds = el('span', 'seg small');
  for (const v of [0.5, 1, 2, 4]) {
    const b = el('button', '', `${v}×`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(demo.speed() === v));
    b.addEventListener('click', () => {
      demo.setSpeed(v);
      for (const x of speeds.children) x.setAttribute('aria-pressed', String(x === b));
    });
    speeds.append(b);
  }
  const again = el('button', '', 'Đặt lại demo');
  again.type = 'button';
  again.addEventListener('click', () => demo.reset());
  bar.append(el('span', 'muted', 'Tốc độ'), speeds, again);
  document.body.prepend(bar);
}

function officeStaff() {
  if (!serverSettings.office && !DEMO) return { staff: [], files: [], approvals: 0 };
  const items = localPipeline().filter((it) => !['done', 'skipped'].includes(it.state));
  const work = new Map(); // staff key → [{it, text}]
  const say = new Map(); // staff key → {text, until}
  const files = [];
  const give = (key, it, text, st = null) => work.set(key, [...(work.get(key) ?? []), { it, text, st }]);
  const analystKey = (it) => staffKey({ role: 'analyst', app: appOf(it) });
  for (const it of items) {
    let at = 'director';
    const running = it.office?.find((x) => x.state === 'running');
    if (it.state === 'queued' || (it.state === 'analyzing' && !running)) {
      at = staffKey({ role: 'clerk' });
      give(at, it, it.bossStatus?.state === 'moving' ? 'moving the status to In Progress' : 'filing the case for analysis');
    } else if (running) {
      at = deskRole(running, it);
      give(at, it, { clerk: 'opening the case', receptionist: 'sorting', librarian: 'finding precedents', analyst: 'analyzing', consult: `answering the ${appOf(it)} specialist`,
        followup: 'updating from the answer', reviewer: 'reviewing', redo: 'redoing after review', review2: 'second review', editor: 'writing the comment' }[running.role] ?? 'working', running);
    } else if (it.state === 'review' && busyAfterReview(it)) {
      at = it.comment?.state === 'posting' ? staffKey({ role: 'editor' }) : analystKey(it);
      give(at, it, it.comment?.state === 'posting' ? 'posting the comment to the task' : it.devhub?.state === 'running' ? 'writing DevHub'
        : it.asking ? 'answering your question' : it.trial?.state === 'running' ? 'trial fix on the store (nothing saved)' : 'enabling the code and checking the store');
    }
    files.push({ key: it.key, at, urgent: it.priority === 'Urgent' });
    // the last handoff in the last 8 s: the one who finished says it to the next
    for (const st of it.office ?? []) {
      if (st.state !== 'done' || !st.startedAt) continue;
      const end = Date.parse(st.startedAt) + (st.seconds ?? 0) * 1000;
      if (Date.now() - end > 8000) continue;
      say.set(deskRole(st, it), { text: `#${it.key.split('-').pop()} → ${st.to ?? 'next'}: ${st.note ?? 'done'}`, until: end + 8000 });
    }
  }
  const staff = STAFF.map((st) => {
    const key = staffKey(st);
    const w = work.get(key) ?? [];
    return {
      id: key, key, staff: st.role, app: st.app ?? 'Chung', desk: st.desk, project: st.name, machine: st.model, desc: st.desc,
      status: w.length ? 'working' : 'idle', task: w[0]?.it.key ?? null,
      // the map shows the real tool call when there is one, else the job
      lastAction: w[0] ? (w[0].st?.recent?.[0]?.text ?? w[0].text) + (w.length > 1 ? ` (+${w.length - 1})` : '') : '',
      job: w[0]?.text ?? '', live: w[0]?.st ? { startedAt: w[0].st.startedAt, tools: w[0].st.tools ?? 0, recent: w[0].st.recent ?? [] } : null,
      prompt: w.length > 1 ? `${w.length} cases: ${w.map((x) => x.it.key).join(', ')}` : w[0]?.it.title ?? '', waitingFor: '',
      cwd: '', skill: null, subagents: 0, updatedAt: w[0]?.it.updatedAt ?? null, say: say.get(key) ?? null, files: w.length,
    };
  });
  return { staff, files, approvals: items.filter(NEEDS_YOU).length };
}

// Right column card: what each staff member is doing now, and everything waiting for your permission or decision
// (the office's escalations and approvals, plus Claude Code sessions asking for a permission).
const elapsed = (iso) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
let lastStaff = [];
setInterval(() => {
  if (localPipeline().some((it) => it.state === 'analyzing')) renderTeam(lastStaff); // the running clocks
}, 1000);
// The button a decision gets in the Phòng ban card. Sending outside (comment, enabling code) takes two clicks.
const teamArmed = new Map(); // "key|action" → timer
function armed2(id, label, armedLabel, run) {
  const on = teamArmed.has(id);
  const b = el('button', on ? 'danger' : 'primary', on ? armedLabel : label);
  b.type = 'button';
  b.addEventListener('click', () => {
    // used on the right card and on the task cards: redraw both
    const redraw = () => (renderTeam(lastStaff), renderApprovals(true));
    if (!teamArmed.has(id)) {
      teamArmed.set(id, setTimeout(() => (teamArmed.delete(id), redraw()), 5000));
      return redraw();
    }
    clearTimeout(teamArmed.get(id));
    teamArmed.delete(id);
    b.disabled = true;
    run();
  });
  return b;
}
// Storefront password / customer login the specialist could not get past: give the password (sent to the same
// analysis session, not saved by the app) or unlock it in your own Chrome, which the app's browser shares.
const pwDrafts = new Map();
function unlockControl(it, where) {
  const acc = it.analysis?.needsAccess ?? {};
  const wrap = el('div', 'unlock-row');
  if (it.asking) {
    wrap.append(el('span', 'muted', 'Chuyên gia đang kiểm tra lại…'));
    return wrap;
  }
  const send = (password) => act(`/${it.key}/unlock`, password ? { password } : {});
  if (acc.kind === 'storefront-password' || !acc.kind) {
    const inp = el('input', 'unlock-pw');
    inp.type = 'password';
    inp.autocomplete = 'off';
    inp.placeholder = `Password storefront ${acc.store ?? ''}`.trim();
    inp.dataset.keep = `pw-${where}-${it.key}`;
    inp.value = pwDrafts.get(it.key) ?? '';
    inp.addEventListener('input', () => pwDrafts.set(it.key, inp.value));
    const go = () => {
      const v = inp.value.trim();
      if (!v) return inp.focus();
      pwDrafts.delete(it.key);
      send(v);
    };
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    const b = btn('Gửi password', 'primary', go);
    b.title = 'Gửi cho chuyên gia trong cùng phiên phân tích; app không lưu password';
    wrap.append(inp, b);
  }
  const self = btn({ 'customer-login': 'Tôi đã đăng nhập tài khoản khách trong Chrome', 'admin-login': 'Tôi đã đăng nhập admin trong Chrome' }[acc.kind] ?? 'Tôi đã mở khoá trong Chrome', '', () => send(null));
  self.title = 'App dùng chung Chrome với bạn: mở khoá / đăng nhập ở đó rồi bấm để chuyên gia kiểm tra lại';
  wrap.append(self);
  if (acc.url) {
    const open = el('a', 'unlock-open', 'Mở trang');
    open.href = /^https?:\/\//.test(acc.url) ? acc.url : `https://${acc.store}${acc.url.startsWith('/') ? '' : '/'}${acc.url}`;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    wrap.append(open);
  }
  return wrap;
}

function askAction(a) {
  const it = a.it;
  if (!it || !a.action) return null;
  const wrap = el('div', 'team-ask-actions');
  if (a.action === 'approve' || a.action === 'retry') {
    wrap.append(btn(a.action === 'retry' ? 'Thử lại' : 'Duyệt', 'primary', () => act(`/${it.key}/approve`)));
  } else if (a.action === 'comment') {
    const an = it.analysis ?? {};
    const text = drafts.get(it.key) ?? it.comment?.text ?? '';
    const issue = templateIssue(text);
    const withDevhub = false; // DevHub has its own one-click button (code goes live, then the comment can carry the proof)
    if (issue || !text.trim()) {
      wrap.append(el('span', 'appr-warn', `Comment chưa đúng template (${issue || 'trống'}): sửa trong thẻ`));
    } else {
      const files = attachChosen(it);
      const b = armed2(`${it.key}|comment`, `${withDevhub ? 'Duyệt & comment + DevHub' : 'Duyệt & comment'}${files.length ? ` (kèm ${files.length} file)` : ''}`, 'Bấm lần nữa để gửi lên BOSS',
        () => act(`/${it.key}/comment`, { text, code: withDevhub ? codeDrafts.get(it.key) ?? an.devhub.code : undefined, attach: files }));
      b.title = `${text.slice(0, 600)}${files.length ? `\n\nĐính kèm: ${files.map(evidenceLabel).join('; ')} (chọn lại trong thẻ task)` : ''}`;
      wrap.append(b);
    }
  } else if (a.action === 'deploy') {
    const bad = trialNotOk(it, it.analysis?.devhub?.code);
    const withComment = comboPending(it) && it.comment?.state !== 'held';
    wrap.append(armed2(`${it.key}|deploy`, `${bad ? 'Thử fix chưa đạt: vẫn thêm' : 'Thêm code DevHub'}${withComment ? ' + comment' : ''}`, 'Bấm lần nữa: code chạy trên store khách',
      () => act(`/${it.key}/deploy`, { code: codeDrafts.get(it.key) ?? it.analysis.devhub.code, force: bad, ...(withComment ? { comment: { text: drafts.get(it.key) ?? it.comment?.text ?? '', attach: attachChosen(it) } } : {}) })));
  } else if (a.action === 'restore') {
    wrap.append(armed2(`${it.key}|restore`, 'Khôi phục version cũ', 'Bấm lần nữa để khôi phục DevHub', () => act(`/${it.key}/restore`, {})));
  } else if (a.action === 'unlock') {
    wrap.append(unlockControl(it, 'team'));
  } else if (a.action === 'enable') {
    const t = it.trial;
    const d = it.devhub ?? {};
    if (t?.state === 'passed' && d.block && t.code === blockCode(d.block)) {
      wrap.append(armed2(`${it.key}|enable`, 'Bật code', 'Bấm lần nữa để bật trên store', () => act(`/${it.key}/enable`, {})));
    } else wrap.append(el('span', 'muted', 'Chưa thử fix đạt: thử trong thẻ trước khi bật'));
  }
  return wrap.childElementCount ? wrap : null;
}

function renderTeam(staff) {
  lastStaff = staff;
  const active = localPipeline().filter((i) => !['skipped', 'done'].includes(i.state));
  const waitingTasks = decisions(active);
  const asks = [];
  for (const s of allSessions()) {
    if (s.status === 'waiting') asks.push({ key: s.task ?? '', title: `${s.project}${s.machine ? ' · ' + s.machine : ''}`, kind: 'Cấp quyền', text: s.waitingFor || 'chờ bạn cho phép', session: s });
  }
  const badge = $('#n-ask');
  badge.hidden = !(asks.length + waitingTasks.length);
  badge.textContent = asks.length + waitingTasks.length;
  const askBox = $('#team-ask');
  const focused = askBox.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
  if (focused) queueMicrotask(() => {
    const x = askBox.querySelector(`[data-keep="${focused}"]`);
    if (!x) return;
    x.focus();
    if (typeof x.value === 'string') x.setSelectionRange?.(x.value.length, x.value.length);
  });
  const head = [];
  if (waitingTasks.length) {
    const go = el('button', 'team-ask-info team-ask-tasks');
    go.type = 'button';
    go.append(el('span', 'decide-chip', String(waitingTasks.length)), el('span', 'team-ask-title', `task chờ bạn quyết: ${waitingTasks.map(({ it }) => it.key.replace(/^SBCB2BBS-/, '')).join(', ')}`));
    go.title = 'Mở trong Task của tôi';
    go.addEventListener('click', () => (waitingTasks.length === 1 ? openTask(waitingTasks[0].it.key) : (document.querySelector('#tab-pool')?.click(), setPoolFilter('you'))));
    head.push(go);
  }
  if (!asks.length) askBox.replaceChildren(...head, ...(head.length ? [] : [el('p', 'muted', 'Không có việc nào chờ bạn.')]));
  else {
    askBox.replaceChildren(...head, ...asks.map((a) => {
      const row = el('div', 'team-ask-row');
      const info = el('button', 'team-ask-info');
      info.type = 'button';
      info.title = a.go ? 'Mở thẻ task để xem đầy đủ' : '';
      info.append(el('span', `decide-chip${a.kind === 'Duyệt' ? '' : ' warn'}`, a.kind), el('span', 'team-ask-key', a.key), el('span', 'team-ask-title', a.title ?? ''), el('span', 'team-ask-text', a.text));
      info.addEventListener('click', () => {
        if (a.go) document.getElementById(a.go)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else alertLine(`${a.title}: trả lời trong cửa sổ Claude Code của phiên đó`);
      });
      row.append(info);
      const act2 = askAction(a);
      if (act2) row.append(act2);
      return row;
    }));
  }
  renderCaseLog();
}

// ---------- side panel "Đang chạy": one line per running task, its newest log lines ----------
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '');

// the handoffs: the office's own messages, or (demo / older cards) what each finished step passed on
function caseTalk(it) {
  const steps = it.office ?? [];
  const fromStep = (st) => ({ at: st.startedAt ? new Date(Date.parse(st.startedAt) + (st.seconds ?? 0) * 1000).toISOString() : null, from: st.name, to: st.to ?? '', text: st.note ?? 'xong' });
  if (it.talk?.length) {
    const clerk = steps.find((x) => x.role === 'clerk' && x.state === 'done');
    return [...(clerk ? [fromStep(clerk)] : []), ...it.talk];
  }
  // in step order; handed over when the next step started
  return steps.map((x, i) => [x, steps.slice(i + 1).find((y) => y.startedAt)])
    .filter(([x]) => ['done', 'back'].includes(x.state) && x.startedAt && (x.to || x.note))
    .map(([x, next]) => ({ ...fromStep(x), at: next?.startedAt ?? fromStep(x).at }));
}
function caseWhere(it) {
  const run = it.office?.find((x) => x.state === 'running');
  if (run) return `Đang ở: ${run.name}`;
  if (it.state === 'login') return 'Chờ bạn đăng nhập';
  if (it.state === 'queued') return 'Đang xếp hàng';
  if (it.state === 'analyzing') return 'Đang mở hồ sơ';
  if (it.state === 'review') return busyAfterReview(it) ? 'Đang làm việc sau duyệt' : 'Chờ bạn duyệt';
  if (it.state === 'failed') return `Lỗi: ${it.error ?? ''}`;
  if (it.state === 'pending') return 'Chờ bạn duyệt phân tích';
  if (it.state === 'done') return 'Đã xong';
  return '';
}

function renderCaseLog() {
  const box = $('#team-log');
  if (!serverSettings.office && !DEMO) {
    box.replaceChildren(el('p', 'muted', 'Văn phòng nhiều vai đang tắt (OFFICE=0).'));
    $('#team-note').textContent = '';
    return;
  }
  // one line per task being worked on; its steps, handoffs and log are in the task's row (Task của tôi)
  const items = localPipeline().filter((it) => ['analyzing', 'queued'].includes(it.state) || (it.state === 'review' && busyAfterReview(it)))
    .sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')));
  $('#team-note').textContent = items.length ? `${items.length} task` : '';
  if (!items.length) return box.replaceChildren(el('p', 'muted', 'Không có task nào đang chạy.'));
  box.replaceChildren(...items.map((it) => {
    const row = el('button', 'team-run-row');
    row.type = 'button';
    row.title = 'Mở trong Task của tôi';
    row.addEventListener('click', () => openTask(it.key, 'dept'));
    const steps = it.office ?? [];
    const done = steps.filter((x) => x.state === 'done').length;
    const top = el('div', 'team-run-top');
    top.append(el('span', 'team-ask-key', it.key), el('span', 'team-run-title', it.title ?? ''));
    const sub = el('div', 'team-run-sub');
    sub.append(el('span', 'case-where live', caseWhere(it).replace(/^Đang ở: /, '')),
      el('span', 'muted', [steps.length && `${done}/${steps.length} bước`, it.startedAt && elapsed(it.startedAt)].filter(Boolean).join(' · ')));
    row.append(top, sub);
    // the newest lines of the staff member working now (or the last handoff)
    const run = steps.find((x) => x.state === 'running');
    const lines = run?.recent?.length ? run.recent.slice(0, 3).reverse().map((x) => ({ at: x.at, kind: 'tool', text: x.text })) /* oldest first, like the row's log */
      : caseTalk(it).slice(-1).map((m) => ({ at: m.at, kind: 'talk', text: `${m.from}${m.to ? ` → ${m.to}` : ''}: ${m.text}` }));
    if (lines.length) {
      const ol = el('ol', 'team-run-log');
      for (const e of lines) {
        const li = el('li', `dl ${e.kind}`);
        li.append(el('span', 'dl-at', hms(e.at)), el('span', `dl-kind k-${e.kind}`, DEPT_KIND[e.kind]), el('span', 'dl-text', e.text));
        ol.append(li);
      }
      row.append(ol);
    } else if (run) row.append(el('div', 'team-run-log muted', `${run.name} đang đọc hồ sơ…`));
    return row;
  }));
}

function renderOffice() {
  const agents = pipelineAgents();
  const desk = officeStaff();
  const byTask = new Map(agents.map((a) => [a.task, a]));
  // a Claude session reporting through hooks for the same task is that agent: show its live action, not a second person
  const sessions = [];
  for (const s of allSessions()) {
    const a = byTask.get(s.task);
    if (a && s.status !== 'ended') {
      if (a.status === 'working' && s.lastAction) a.lastAction = s.lastAction;
    } else sessions.push(s);
  }
  office.update({ sessions: [...sessions, ...agents, ...desk.staff], tasks: boss()?.tasks ?? [], files: desk.files, approvals: desk.approvals });
  renderTeam(desk.staff);
  // repaint once the handoff bubbles expire
  clearTimeout(renderOffice.timer);
  if (DEMO) renderOffice.timer = setTimeout(renderOffice, 500);
  else if (desk.staff.some((x) => x.say)) renderOffice.timer = setTimeout(renderOffice, 8200);
  if (popKey) {
    const s = allSessions().find((x) => x.key === popKey);
    if (!s && !pipelineAgents().some((x) => x.key === popKey) && !popKey.startsWith('staff|')) showPopover(null);
    else if (s?.status === 'ended') showPopover(null);
  }
}

function renderAll() {
  renderHeader();
  renderSessions();
  renderDesks();
  renderMine();
  renderAssigned();
  renderApprovals();
  renderLearn(true);
  renderFeed();
  renderOffice();
  renderPool();
}

// ---------- Task của tôi: your Todo / In Progress tasks AND the approval queue, in one list ----------
// One row open at a time. It opens into sub-tabs: Duyệt (the approval card) · Đang làm (steps + handoffs) ·
// Nhật ký (every handoff, decision and tool call from data/tasks/<KEY>/timeline.jsonl) · Lịch sử (BOSS + office changes).
const poolUi = { filter: 'all', app: '', q: '', openKey: undefined, sub: new Map(), deptFilter: 'all', stepFlip: new Set(), hist: new Map(), log: new Map(), busy: new Set(), rows: new Map(), empty: null };
const PRIO_RANK = { Urgent: 0, High: 1, Medium: 2, Normal: 2, Low: 3 };
const ACTIVE = (it) => it && !['skipped', 'done'].includes(it.state);
function poolRows() {
  const b = boss();
  const items = localPipeline();
  const today = ictToday();
  const byKey = new Map((b?.pool ?? []).map((t) => [t.key, t]));
  // in the approval queue (newly assigned, being analysed, waiting for you): yours even before BOSS lists it
  for (const it of items) {
    if (ACTIVE(it) && !byKey.has(it.key)) byKey.set(it.key, { key: it.key, title: it.title ?? '', status: it.bossStatus?.state === 'moved' ? 'In Progress' : 'Todo', priority: it.priority || '', app: it.app, due: it.due || '' });
  }
  // handed on (CS Review, Research…, closed in the last 2 days): the tasks you answered, followed until they close
  const fol = follows();
  for (const f of Object.values(fol)) {
    if (!byKey.has(f.key) && !['Todo', 'In Progress'].includes(f.status) && f.status) byKey.set(f.key, { key: f.key, title: f.title, status: f.status, priority: f.priority, app: f.app, due: '', assignee: f.assignee, other: true });
  }
  // yours in another status not followed yet (first look still running)
  for (const t of b?.assigned ?? []) if (!byKey.has(t.key) && !['Todo', 'In Progress'].includes(t.status)) byKey.set(t.key, { ...t, other: true });
  return [...byKey.values()].map((t) => {
    const it = items.find((i) => i.key === t.key) ?? null;
    const why = ACTIVE(it) ? decisions([it])[0]?.why ?? [] : [];
    const cost = it ? (it.costUsd ?? 0) + (it.office ?? []).reduce((n, x) => n + (x.costUsd ?? 0), 0) : 0;
    const info = sources.get('')?.taskinfo?.[t.key] ?? null;
    const live = it?.state === 'analyzing' || it?.state === 'queued';
    const f = fol[t.key] ?? null;
    // CS answered after you / reopened it: shown until you press "Đã xem"
    const cs = !!f && (f.unseen > 0 || !!f.reopened);
    return { t, it, why, cost, info, f, cs, ...ageOf(t, info, live), other: !!t.other, overdue: !t.other && !!t.due && t.due <= today, live };
  }).sort((a, b) => a.other - b.other || (b.why.length > 0) - (a.why.length > 0) || b.cs - a.cs || b.live - a.live || b.overdue - a.overdue || b.stale - a.stale
    || (b.f?.stale ?? 0) - (a.f?.stale ?? 0) || !!a.f?.closedAt - !!b.f?.closedAt
    || (PRIO_RANK[a.t.priority] ?? 9) - (PRIO_RANK[b.t.priority] ?? 9) || String(a.t.due || '9').localeCompare(String(b.t.due || '9')));
}
const follows = () => sources.get('')?.follow ?? {};
async function followSeen(key) {
  try {
    const r = await fetch(`/api/follow/${key}/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!r.ok) alertLine(`Lỗi ${r.status}`);
  } catch (err) {
    alertLine(err.message);
  }
}
// ---- age: how long in this status, and how long since you last did something on it ----
const DAY_MS = 86400000;
const agoVi = (ms) => (ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))} phút` : ms < DAY_MS ? `${Math.round(ms / 3600000)} giờ` : `${Math.round(ms / DAY_MS)} ngày`);
// stale: 0 fine, 1 untouched > 1 day, 2 untouched > 2 days (Todo / In Progress only; nothing to do while it runs)
function ageOf(t, info, live) {
  const now = Date.now();
  const sinceAt = info?.since?.status === t.status ? Date.parse(info.since.at) : t.status === 'Todo' && (info?.createdAt || t.createdAt) ? Date.parse(info?.createdAt || t.createdAt) : null;
  const touched = info?.touched ? Date.parse(info.touched) : null;
  const ref = touched ?? sinceAt ?? (t.createdAt ? Date.parse(t.createdAt) : null);
  const idle = ref ? now - ref : null;
  const stale = t.other || live || idle == null ? 0 : idle > 2 * DAY_MS ? 2 : idle > DAY_MS ? 1 : 0;
  return { inStatus: sinceAt ? now - sinceAt : null, touchedAgo: touched ? now - touched : null, stale };
}
// re-draw every minute so the ages move
setInterval(() => ui.view === 'pool' && renderPool(), 60000);

// ---- the customer: who, which plans, links, earlier tasks ----
function poolCustomer(r) {
  const box = el('div', 'pool-cust');
  const info = r.info;
  const a = (label, href, cls = '') => {
    const x = el('a', `pool-link ${cls}`, label);
    x.href = href;
    x.target = '_blank';
    x.rel = 'noopener noreferrer';
    return x;
  };
  const c = info?.customer;
  const line = el('div', 'pool-cust-line');
  if (c) line.append(el('b', '', c.name || info.shop));
  if (info?.shop) line.append(el('span', 'mono', info.shop));
  for (const x of [c?.country, c?.plan && `Shopify ${c.plan}`, c?.cs && `CS: ${c.cs}`, info?.logged && `đã log ${info.logged >= 60 ? `${Math.floor(info.logged / 60)}h${String(info.logged % 60).padStart(2, '0')}` : `${info.logged} phút`}`]) if (x) line.append(el('span', 'muted', x));
  if (info?.reopen) line.append(el('span', 'appr-warn', `mở lại ${info.reopen} lần`));
  if (r.cost) line.append(el('span', 'muted', `Claude $${r.cost.toFixed(2)}`));
  if (!info) line.append(el('span', 'muted', r.it?.demo ? 'Task demo: không có thông tin khách trên BOSS' : 'Đang tải thông tin khách…'));
  else if (!info.shop) line.append(el('span', 'muted', 'Task không ghi domain store'));
  if (info?.error) line.append(el('span', 'appr-err', `BOSS: ${info.error}`));
  box.append(line);
  if (c?.apps?.length) {
    const apps = el('div', 'pool-apps');
    for (const x of c.apps) {
      const chip2 = el('span', `pool-app${x.app === r.t.app ? ' this' : ''}${x.installed ? (x.active ? ' on' : ' warn') : ' off'}`, `${x.app}${x.plan ? ` ${x.plan}` : ''}`);
      chip2.title = !x.installed ? 'Đã gỡ app' : x.active ? 'Đang cài, gói đang chạy' : 'Đang cài, gói không active';
      apps.append(chip2);
    }
    box.append(apps);
  }
  const links = el('div', 'pool-links');
  if (info?.shop) links.append(a('Storefront', `https://${info.shop}`));
  if (info?.partnerUrl) links.append(a('Shopify admin (Partner → Log in)', info.partnerUrl));
  if (info?.crispUrl) links.append(a('Crisp', info.crispUrl));
  links.append(a('BOSS', `https://boss.bss-b2b.solutions/tasks/${r.t.key}`));
  if (!r.it && r.t.status === 'Todo') links.append(btn('Đưa vào hàng đợi', 'small', () => act('/add', { key: r.t.key })));
  box.append(links);
  const old = c?.tasks;
  if (old?.total) {
    const det = el('details', 'pool-old');
    det.append(el('summary', '', `${old.total} task khác của khách${old.open ? ` · ${old.open} chưa xong` : ''}`));
    const ul = el('ul', '');
    for (const x of old.recent) {
      const li = el('li', '');
      li.append(taskLink(x.key), el('span', '', ` ${x.title} `), chip(x.status), x.at ? el('span', 'muted', ` ${String(x.at).slice(0, 10)}`) : '');
      ul.append(li);
    }
    if (old.total > old.recent.length) ul.append(el('li', 'muted', `… và ${old.total - old.recent.length} task cũ hơn`));
    det.append(ul);
    box.append(det);
  }
  return box;
}

// which row is open: the one you opened (or none after you closed it); until then the one that needs you most
const autoOpen = (rows) => (rows.find((r) => r.why.length) ?? rows.find((r) => r.live))?.t.key ?? null;
const openKeyOf = (rows) => (poolUi.openKey !== undefined ? poolUi.openKey : autoOpen(rows));
function poolWhere(r) {
  if (r.f?.closedAt) return `Đã đóng (${r.t.status})${r.f.assignee ? ` · ${r.f.assignee}` : ''}`;
  if (r.other) return `Chờ ${r.f?.assignee || r.t.assignee || 'người khác'} (${r.t.status})`;
  if (!r.it) return r.t.status === 'Todo' ? 'Chưa vào văn phòng' : 'Ngoài app (bạn tự xử lý)';
  return caseWhere(r.it).replace(/^Đang ở: /, '') || r.it.state;
}
// the sub-tabs a row has, and the one shown first: what needs you → Duyệt, running → Đang làm, else Lịch sử
function poolSubs(r) {
  const subs = [];
  if (ACTIVE(r.it)) subs.push(['appr', r.why.length ? 'Duyệt ●' : 'Thẻ task']);
  if (r.it) subs.push(['dept', r.live ? 'Phòng ban ●' : 'Phòng ban']);
  if (r.f) subs.push(['cs', r.cs ? 'Theo dõi CS ●' : 'Theo dõi CS']);
  subs.push(['hist', 'Lịch sử']);
  return subs;
}
function poolSubOf(r, subs) {
  const chosen = poolUi.sub.get(r.t.key);
  if (chosen && subs.some(([k]) => k === chosen)) return chosen;
  const want = r.why.length ? 'appr' : r.cs ? 'cs' : r.live ? 'dept' : ACTIVE(r.it) ? 'appr' : r.f ? 'cs' : 'hist';
  return subs.some(([k]) => k === want) ? want : subs[0][0];
}

// fetched for the sub-tab you look at; again while the task moves (at most every 3 s)
async function poolFetch(map, key, url, sig) {
  if (poolUi.busy.has(url)) return;
  poolUi.busy.add(url);
  try {
    const r = await fetch(url, { cache: 'no-store' });
    map.set(key, { sig, at: Date.now(), events: r.ok ? (await r.json()).events : null, error: r.ok ? null : `lỗi ${r.status}` });
  } catch (err) {
    map.set(key, { sig, at: Date.now(), events: null, error: err.message });
  } finally {
    poolUi.busy.delete(url);
  }
  renderPool();
}
function poolRefresh(r, sub) {
  const pick = sub === 'dept' ? [poolUi.log, `/api/cases/${r.t.key}/log`] : sub === 'hist' ? [poolUi.hist, `/api/history/${r.t.key}`] : null;
  if (!pick) return;
  const sig = r.it ? JSON.stringify([r.it.state, r.it.office, r.it.comment, r.it.devhub, r.it.escalations]) : r.t.status;
  const [map, url] = pick;
  const h = map.get(r.t.key);
  if (!h || (h.sig !== sig && Date.now() - h.at > 3000)) poolFetch(map, r.t.key, url, sig);
  else if (h.sig !== sig) setTimeout(renderPool, 3100 - (Date.now() - h.at));
}

const HIST_KIND = { boss: 'BOSS', office: 'Văn phòng', action: 'Thao tác' };
const at2 = (iso) => new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit' });
// ---- Phòng ban: one log grouped by staff member (header line per step, its handoffs / decisions / tool calls under it)
const STEP_MARK = { done: ['✔', 'ok'], running: ['●', 'run'], failed: ['✖', 'err'], skipped: ['–', 'skip'], back: ['↩', 'skip'], waiting: ['○', 'wait'] };
const DEPT_KIND = { tool: 'tool', decision: 'quyết', talk: '→' };
const mss = (sec) => (sec == null ? '' : sec >= 60 ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}` : `${Math.round(sec)}s`);
const hms = (iso) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
// what the case folder says, plus what the page already has live (handoffs, the last actions of each step):
// the file can be a few seconds behind, and demo tasks have no folder
function deptEntries(it, fileEvents) {
  const out = [...(fileEvents ?? [])];
  const extra = [];
  for (const m of caseTalk(it)) if (m.at) extra.push({ at: m.at, kind: 'talk', who: m.from, to: m.to, text: m.text });
  for (const st of it.office ?? []) for (const x of st.recent ?? []) extra.push({ at: x.at, kind: 'tool', who: st.name, text: x.text, step: st.id });
  const head = (t) => String(t ?? '').slice(0, 80);
  for (const e of extra) {
    if (!out.some((f) => f.kind === e.kind && head(f.text) === head(e.text) && Math.abs(Date.parse(f.at) - Date.parse(e.at)) < 8000)) out.push(e);
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
// each line → the step it belongs to: same name (the latest run of it that had started), else the step running at that time
function deptGroups(it, entries) {
  const steps = (it.office ?? []).map((st, i) => ({ st, i, lines: [] }));
  const started = steps.filter((g) => g.st.startedAt).sort((a, b) => a.st.startedAt.localeCompare(b.st.startedAt));
  const loose = [];
  for (const e of entries) {
    let g = e.step ? steps.find((x) => x.st.id === e.step) : null;
    if (!g) {
      const named = started.filter((x) => x.st.name === e.who);
      g = named.filter((x) => x.st.startedAt <= new Date(Date.parse(e.at) + 1000).toISOString()).at(-1) ?? named[0];
    }
    g ??= started.filter((x) => x.st.startedAt <= e.at).at(-1);
    (g ? g.lines : loose).push(e);
  }
  return { steps, loose };
}
function deptLine(e, it) {
  const li = el('li', `dl ${e.kind}`);
  const who = e.kind === 'talk' ? (e.to ? `${e.to}: ` : '') : e.kind === 'decision' && e.who && !e.who.startsWith('Chuyên gia') ? `${e.who}: ` : '';
  const text = el('span', 'dl-text', `${who}${e.text}`);
  text.title = 'Bấm để xem đủ';
  text.addEventListener('click', () => text.classList.toggle('full'));
  li.append(el('span', 'dl-at', hms(e.at)), el('span', `dl-kind k-${e.kind}`, DEPT_KIND[e.kind] ?? e.kind), text);
  return li;
}
function deptPane(r) {
  const it = r.it;
  const key = r.t.key;
  const box = el('div', 'pool-pane dept');
  const h = poolUi.log.get(key);
  const entries = deptEntries(it, h?.events).filter((e) => poolUi.deptFilter === 'all' || (poolUi.deptFilter === 'talk' ? e.kind === 'talk' : e.kind !== 'tool'));
  const { steps, loose } = deptGroups(it, entries);
  // the bar: filters, then the totals
  const bar = el('div', 'dept-bar');
  const seg = el('div', 'seg small');
  for (const [f, label] of [['all', 'Tất cả'], ['talk', 'Chỉ trao đổi'], ['notool', 'Ẩn thao tác tool']]) {
    const b = el('button', '', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(poolUi.deptFilter === f));
    b.addEventListener('click', () => ((poolUi.deptFilter = f), renderPool()));
    seg.append(b);
  }
  const office = it.office ?? [];
  const total = office.reduce((n, x) => n + (x.seconds ?? 0), 0) + office.filter((x) => x.state === 'running' && x.startedAt).reduce((n, x) => n + (Date.now() - Date.parse(x.startedAt)) / 1000, 0);
  const cost = office.reduce((n, x) => n + (x.costUsd ?? 0), 0);
  bar.append(seg, el('span', 'muted', [office.length && `${office.length} bước`, total && mss(total), cost && `$${cost.toFixed(2)}`].filter(Boolean).join(' · ')));
  box.append(bar);
  if (h?.error) box.append(el('p', 'appr-err', `Không tải được log trong hồ sơ: ${h.error}`));
  if (!office.length) {
    box.append(el('p', 'muted', it.state === 'queued' ? 'Đang xếp hàng, chưa phòng nào làm.' : it.state === 'pending' ? 'Chưa chạy: chờ bạn duyệt phân tích.' : 'Task này không qua văn phòng nhiều vai.'));
    return box;
  }
  const list = el('ol', 'dept-log');
  for (const e of loose) list.append(deptLine(e, it));
  for (const { st, lines } of steps) {
    const [mark, cls] = STEP_MARK[st.state] ?? ['○', 'wait'];
    const flipKey = `${key}|${st.id ?? st.name}`;
    const defOpen = st.state === 'running' || st.state === 'failed';
    const running = st.state === 'running';
    const open = (lines.length > 0 || running) && defOpen !== poolUi.stepFlip.has(flipKey);
    const li = el('li', `ds ${cls}${open ? ' open' : ''}`);
    const head = el('button', 'ds-head');
    head.type = 'button';
    head.disabled = !lines.length && !running;
    const dur = st.state === 'running' && st.startedAt ? `đang làm ${elapsed(st.startedAt)}` : mss(st.seconds);
    const tools = lines.filter((x) => x.kind === 'tool').length || st.tools;
    head.append(el('span', 'ds-caret', lines.length || running ? (open ? '▾' : '▸') : ''), el('span', `ds-mark ${cls}`, mark), el('span', 'dl-at', hms(st.startedAt)),
      el('b', 'ds-name', st.name), el('span', 'muted', [st.model, dur, st.costUsd != null && `$${Number(st.costUsd).toFixed(2)}`, tools && `${tools} thao tác`, st.subagents?.count && `${st.subagents.count} subagent (${mss(st.subagents.wallSeconds)} chạy, cộng dồn ${mss(st.subagents.sumSeconds)})`].filter(Boolean).join(' · ')));
    if (st.note && !open) head.append(el('span', 'ds-note', st.note));
    head.addEventListener('click', () => {
      poolUi.stepFlip.has(flipKey) ? poolUi.stepFlip.delete(flipKey) : poolUi.stepFlip.add(flipKey);
      renderPool();
    });
    li.append(head);
    if (open) {
      const ol = el('ol', 'ds-lines');
      for (const e of lines) ol.append(deptLine(e, it));
      if (st.state === 'running') ol.append(el('li', 'dl typing', '▌ đang chạy…'));
      li.append(ol);
    }
    list.append(li);
  }
  box.append(list);
  if (r.live) queueMicrotask(() => (list.scrollTop = list.scrollHeight)); // follow the newest line while it runs
  if (!h?.events?.length && !it.demo && it.state !== 'analyzing') box.append(el('p', 'muted dept-foot', 'Hồ sơ chưa có log từng thao tác tool (task phân tích trước 19/11): chỉ có bàn giao và quyết định.'));
  return box;
}
// what happened after you answered: who holds it, the comments that came after yours, reopen, stale
function poolFollow(r) {
  const box = el('div', 'pool-pane pool-follow');
  const f = r.f;
  const head = el('div', 'pool-cust-line');
  head.append(chip(f.status));
  if (f.assignee) head.append(el('span', 'muted', `đang giữ: ${f.assignee}`));
  if (f.myAt) head.append(el('span', 'muted', `bạn comment lần cuối ${at2(f.myAt)}`));
  else head.append(el('span', 'muted', 'chưa thấy comment của bạn trên task'));
  if (f.readAt) head.append(el('span', 'muted', `đọc BOSS lúc ${hhmm(f.readAt)}, mỗi 15 phút`));
  box.append(head);
  if (f.error) box.append(el('p', 'appr-err', `BOSS: ${f.error}`));
  if (f.reopened) box.append(el('p', 'appr-warn', `CS mở lại lúc ${at2(f.reopened.at)}: ${f.reopened.from} → ${f.reopened.to}. Xem comment bên dưới rồi xử lý như task mới (task đã quay lại pool của bạn).`));
  if (f.stale) box.append(el('p', 'appr-warn', `${f.stale} ngày không có comment hay đổi status. Có thể nhắc ${f.assignee || 'CS'} đóng task hoặc hỏi lại khách.`));
  if (f.closedAt) box.append(el('p', 'appr-ok', `Đã đóng (${f.status}) lúc ${at2(f.closedAt)}. Dòng này ẩn sau 2 ngày.`));
  if (f.after.length) {
    const seenFrom = f.after.length - f.unseen;
    box.append(el('div', 'muted', f.myAt ? `Comment của người khác sau comment của bạn (${f.afterCount}${f.afterCount > f.after.length ? `, hiện ${f.after.length} mới nhất` : ''}):` : 'Comment gần nhất của người khác:'));
    const ol = el('ol', 'pool-ev');
    f.after.forEach((x, i) => {
      const li = el('li', `pev boss${i >= seenFrom ? ' unseen' : ''}`);
      li.append(el('span', 'pev-at', at2(x.at)), el('span', 'pev-kind', x.author), el('span', 'pev-text', `${x.worry ? '⚠ ' : ''}${x.media ? '[ảnh/video] ' : ''}${x.text}`));
      ol.append(li);
    });
    box.append(ol);
  } else box.append(el('p', 'muted', f.myAt ? 'Chưa ai comment sau bạn.' : 'Chưa có comment của người khác.'));
  const row = el('div', 'appr-actions');
  if (r.cs) row.append(btn('Đã xem', 'primary', () => followSeen(r.t.key)));
  row.append(btn('Đọc lại BOSS ngay', '', async () => {
    try {
      const r = await fetch('/api/follow/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!r.ok) alertLine(`Lỗi ${r.status}`);
    } catch (err) {
      alertLine(err.message);
    }
  }));
  box.append(row);
  return box;
}
function poolHistory(r) {
  const box = el('div', 'pool-pane');
  const h = poolUi.hist.get(r.t.key);
  if (!h) return box.append(el('p', 'muted', 'Đang tải…')), box;
  if (h.error) return box.append(el('p', 'appr-err', `Không tải được: ${h.error}`)), box;
  const ev = [...h.events];
  if (r.it?.office?.length && !ev.some((e) => e.mark === 'step')) {
    for (const st of r.it.office) if (st.startedAt) ev.push({ at: st.startedAt, kind: 'office', text: `${st.name}${st.state === 'done' ? ' làm xong' : st.state === 'running' ? ' đang làm' : `: ${st.state}`}${st.seconds != null ? ` (${st.seconds}s)` : ''}` });
  }
  ev.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!ev.length) box.append(el('p', 'muted', 'Chưa có lịch sử. Từ giờ mỗi lần status, priority, hạn hay chỗ của task trong văn phòng đổi đều được ghi lại.'));
  const ol = el('ol', 'pool-ev');
  for (const e of ev) {
    const li = el('li', `pev ${e.kind}`);
    li.append(el('span', 'pev-at', at2(e.at)), el('span', 'pev-kind', HIST_KIND[e.kind] ?? e.kind), el('span', 'pev-text', e.text));
    ol.append(li);
  }
  box.append(ol);
  return box;
}
// "In Progress · Urgent · hạn 20/11" in one cell
function poolState(r) {
  const td = el('td', 'pool-state');
  td.append(chip(r.t.status));
  if (r.t.priority) td.append(el('span', `prio-${String(r.t.priority).toLowerCase()}`, ` · ${r.t.priority}`));
  if (r.t.due) td.append(el('span', r.overdue ? 'overdue' : 'muted', ` · hạn ${r.t.due.slice(8, 10)}/${r.t.due.slice(5, 7)}`));
  if (r.other) {
    const f = r.f;
    if (!f) return td;
    const idle = f.lastAt ? Date.now() - Date.parse(f.lastAt) : null;
    const bits = [f.statusAt && !f.closedAt && `${r.t.status} ${agoVi(Date.now() - Date.parse(f.statusAt))}`, !f.closedAt && idle != null && `không hoạt động ${agoVi(idle)}`].filter(Boolean).join(' · ');
    if (bits) {
      const d = el('div', `pool-age${f.stale ? ' stale-2' : ''}`, bits);
      d.title = f.stale ? `Quá ${f.stale} ngày không có comment hay đổi status: nên nhắc CS đóng task hoặc hỏi lại khách` : 'Lần cuối có comment (của bạn hoặc người khác) hoặc đổi status';
      td.append(d);
    }
    return td;
  }
  const age = [r.inStatus != null && `${r.t.status} ${agoVi(r.inStatus)}`, r.touchedAgo != null ? `bạn đụng ${agoVi(r.touchedAgo)} trước` : r.info && 'bạn chưa đụng'].filter(Boolean).join(' · ');
  if (age) {
    const d = el('div', `pool-age${r.stale ? ` stale-${r.stale}` : ''}`, age);
    d.title = r.stale ? `Chưa ai đụng tới quá ${r.stale} ngày (tính từ lần cuối bạn làm trên task trong Claude CLI / app, hoặc lúc task vào status này)` : 'Lần cuối bạn làm gì đó trên task: Claude CLI, comment/DevHub duyệt trong app';
    td.append(d);
  }
  return td;
}
function poolTr(r, open) {
  const st = r.stale || (r.f?.stale ? 2 : 0);
  const tr = el('tr', `pool-row${open ? ' open' : ''}${r.why.length || r.cs ? ' needs' : st ? ` stale-${st}` : ''}${r.f?.closedAt ? ' closed' : ''}`);
  tr.id = `pool-${r.t.key}`;
  tr.tabIndex = 0;
  tr.title = open ? 'Bấm để thu gọn' : 'Bấm để xem chi tiết';
  const toggle = () => {
    poolUi.openKey = open ? null : r.t.key;
    renderPool();
  };
  tr.addEventListener('click', (e) => !e.target.closest('a,button,input,textarea,select') && toggle());
  tr.addEventListener('keydown', (e) => e.target === tr && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle()));
  const key = el('td', 'nowrap');
  key.append(el('span', 'pool-caret', open ? '▾' : '▸'), taskLink(r.t.key));
  if (r.it?.demo) key.append(el('span', 'demo-tag', 'DEMO'));
  const now = el('td', 'pool-now');
  const f = r.f;
  if (f?.reopened) now.append(el('div', 'pool-cs worry', `CS mở lại (${f.reopened.from} → ${f.reopened.to})${f.reopened.by ? ` · ${f.reopened.by}: ${f.reopened.text.slice(0, 140)}` : ''}`));
  if (r.why.length) for (const [label, text] of r.why) now.append(el('div', 'pool-need', `${label}: ${text}`));
  else if (!f?.reopened) now.append(el('div', r.live ? 'pool-where live' : 'pool-where', poolWhere(r)));
  if (f?.unseen && !f.reopened) {
    const x = f.after.at(-1);
    now.append(el('div', `pool-cs${f.worry ? ' worry' : ''}`, `${f.worry ? 'CS phản hồi, có vẻ chưa xong' : 'CS phản hồi'}${f.unseen > 1 ? ` (${f.unseen} comment)` : ''} · ${x.author}: ${x.text.slice(0, 140)}`));
  }
  tr.append(key, el('td', 'pool-title', r.t.title), el('td', 'nowrap', r.t.app), poolState(r), now);
  return tr;
}
function poolDetail(r, c) {
  const subs = poolSubs(r);
  const sub = poolSubOf(r, subs);
  poolRefresh(r, sub);
  // the bar: sub-tabs, then cost and links
  const barSig = JSON.stringify([subs, sub, r.cost, !!r.it, r.t.status, r.info]);
  if (c.barSig !== barSig) {
    const bar = el('div', 'pool-bar');
    const tabs = el('div', 'seg small pool-subs');
    tabs.setAttribute('role', 'tablist');
    for (const [k, label] of subs) {
      const b = el('button', '', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-pressed', String(k === sub));
      b.setAttribute('aria-selected', String(k === sub));
      b.addEventListener('click', () => (poolUi.sub.set(r.t.key, k), renderPool()));
      tabs.append(b);
    }
    bar.append(poolCustomer(r), tabs);
    Object.assign(c, { barSig, bar });
  }
  let pane;
  if (sub === 'appr') pane = apprNode(r.it);
  else if (sub === 'cs') {
    const sig = JSON.stringify([r.f, r.cs]);
    if (c.csSig !== sig) Object.assign(c, { csSig: sig, csNode: poolFollow(r) });
    pane = c.csNode;
  } else if (sub === 'dept') {
    const sig = JSON.stringify([poolUi.log.get(r.t.key)?.at, r.it.state, r.it.office, r.it.talk?.length, poolUi.deptFilter, [...poolUi.stepFlip].filter((k) => k.startsWith(`${r.t.key}|`))]);
    if (c.deptSig !== sig) {
      const old = c.deptNode?.querySelector('.dept-log');
      const keep = old && !r.live ? old.scrollTop : null;
      Object.assign(c, { deptSig: sig, deptNode: deptPane(r) });
      if (keep != null) queueMicrotask(() => { const n = c.deptNode.querySelector('.dept-log'); if (n) n.scrollTop = keep; });
    }
    pane = c.deptNode;
  } else {
    const sig = JSON.stringify([poolUi.hist.get(r.t.key)?.at, r.it?.office?.length]);
    if (c.histSig !== sig) Object.assign(c, { histSig: sig, histNode: poolHistory(r) });
    pane = c.histNode;
  }
  if (!c.det) {
    c.det = el('tr', 'pool-detail');
    const td = el('td', '');
    td.colSpan = 5;
    c.wrap = el('div', 'pool-detail-wrap');
    td.append(c.wrap);
    c.det.append(td);
  }
  const want = [c.bar, pane];
  const now = [...c.wrap.children];
  if (now.length !== want.length || want.some((p, i) => now[i] !== p)) c.wrap.replaceChildren(...want);
  return c.det;
}
const POOL_FILTERS = [['all', 'task'], ['Todo', 'Todo'], ['In Progress', 'In Progress'], ['you', 'chờ bạn'], ['live', 'đang phân tích'], ['overdue', 'quá hạn / hôm nay'], ['stale', 'để quá 1 ngày'], ['cs', 'CS phản hồi / mở lại'], ['other', 'đã giao CS']];
function setPoolFilter(f) {
  poolUi.filter = f;
  for (const x of document.querySelectorAll('#pool-filter button')) x.setAttribute('aria-pressed', String(x.dataset.pool === f));
  renderPool();
}
function renderPool() {
  const b = boss();
  const tab = $('#n-pool-tab');
  if (!tab) return;
  const all = poolRows();
  // "đã giao CS" (followed tasks in CS Review, Research…, closed lately) only under its own count
  const match = { all: (r) => !r.other, other: (r) => r.other, cs: (r) => r.cs, stale: (r) => r.stale > 0 || (r.f?.stale ?? 0) > 0, you: (r) => r.why.length, live: (r) => r.live, overdue: (r) => r.overdue, Todo: (r) => r.t.status === 'Todo', 'In Progress': (r) => r.t.status === 'In Progress' };
  const waiting = all.filter((r) => r.why.length || r.cs).length;
  tab.hidden = !waiting;
  tab.textContent = waiting;
  $('#pool-note').textContent = !b?.assignee ? 'Chưa đặt BOSS_ASSIGNEE trong .env' : b.poolError ? `Lỗi BOSS: ${b.poolError}` : b.poolAt ? `BOSS cập nhật ${hhmm(b.poolAt)}, mỗi 2 phút${b.poolCut ? ' (bị cắt bớt)' : ''}` : 'Đang tải BOSS…';
  // the counts are the filters
  const cls = { you: 'warn', live: 'ok', overdue: 'err', stale: 'warn', cs: 'warn', other: 'dim' };
  const stats = POOL_FILTERS.map(([f, label]) => [f, all.filter(match[f]).length, label]);
  const sigStats = JSON.stringify([stats, poolUi.filter]);
  if ($('#pool-stats').dataset.sig !== sigStats) {
    $('#pool-stats').dataset.sig = sigStats;
    $('#pool-stats').replaceChildren(...stats.map(([f, n, label]) => {
      const d = el('button', `pool-stat ${n && cls[f] ? cls[f] : ''}`);
      d.type = 'button';
      d.setAttribute('aria-pressed', String(poolUi.filter === f));
      d.title = `Lọc: ${label}`;
      d.append(el('b', '', String(n)), el('span', 'muted', label));
      d.addEventListener('click', () => setPoolFilter(poolUi.filter === f ? 'all' : f));
      return d;
    }));
  }
  const q = poolUi.q.trim().toLowerCase();
  const rows = all.filter((r) => match[poolUi.filter](r) && (!poolUi.app || r.t.app === poolUi.app) && (!q || `${r.t.key} ${r.t.title}`.toLowerCase().includes(q)));
  const openKey = openKeyOf(rows);
  const body = $('#pool-rows');
  const nodes = [];
  const keep = new Set();
  for (const r of rows) {
    keep.add(r.t.key);
    const open = r.t.key === openKey;
    const c = poolUi.rows.get(r.t.key) ?? {};
    poolUi.rows.set(r.t.key, c);
    const sig = JSON.stringify([r.t, r.why, r.overdue, r.live, poolWhere(r), open, r.it?.demo, r.stale, r.f, r.f?.lastAt && Math.round((Date.now() - Date.parse(r.f.lastAt)) / 3600000), r.inStatus != null && Math.round(r.inStatus / 60000), r.touchedAgo != null && Math.round(r.touchedAgo / 60000)]);
    if (c.sig !== sig) Object.assign(c, { sig, tr: poolTr(r, open) });
    nodes.push(c.tr);
    if (open) nodes.push(poolDetail(r, c));
  }
  for (const k of poolUi.rows.keys()) if (!keep.has(k)) poolUi.rows.delete(k);
  if (!rows.length) {
    poolUi.empty ??= el('tr');
    const td = el('td', 'muted', poolUi.filter === 'other' ? 'Chưa có task nào đã giao CS: app theo dõi các task bạn đã comment trong 30 ngày qua (lần đọc BOSS đầu tiên chạy ~20 giây sau khi app khởi động).' : poolUi.filter === 'cs' ? 'Không có comment mới hay task bị mở lại.' : all.some((r) => !r.other) ? 'Không có task nào khớp bộ lọc.' : 'Không có task Todo / In Progress nào của bạn, hàng đợi duyệt cũng trống.');
    td.colSpan = 5;
    poolUi.empty.replaceChildren(td);
    nodes.push(poolUi.empty);
  }
  // only touch the table when rows came or went: a card you are typing in stays where it is
  if (nodes.length !== body.children.length || nodes.some((nd, i) => body.children[i] !== nd)) body.replaceChildren(...nodes);
}
setInterval(() => {
  const r = poolRows().find((x) => x.t.key === openKeyOf(poolRows()));
  if (r?.live && ui.view === 'pool' && (poolUi.sub.get(r.t.key) ?? 'dept') === 'dept') {
    const c = poolUi.rows.get(r.t.key);
    if (c) c.deptSig = null;
    renderPool();
  }
}, 5000);

// go to a task (from a toast, the office, the side panel): the tab, that row opened, scrolled to
function openTask(key, sub) {
  if (ui.view !== 'pool') document.querySelector('#tab-pool')?.click();
  poolUi.openKey = key;
  if (sub) poolUi.sub.set(key, sub);
  if (poolUi.filter !== 'all' || poolUi.app || poolUi.q) {
    poolUi.app = '';
    poolUi.q = '';
    $('#pool-app').value = '';
    $('#pool-app').classList.remove('on');
    $('#pool-q').value = '';
    poolUi.filter = 'all';
  }
  // a task waiting on someone else is only listed under its own count
  const target = poolRows().find((x) => x.t.key === key);
  poolUi.filter = target?.other ? (target.cs ? 'cs' : 'other') : ['other', 'cs'].includes(poolUi.filter) ? 'all' : poolUi.filter;
  renderPool();
  requestAnimationFrame(() => document.getElementById(`pool-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}
for (const b of document.querySelectorAll('#pool-filter button')) b.addEventListener('click', () => setPoolFilter(b.dataset.pool));
$('#pool-app').addEventListener('change', (e) => ((poolUi.app = e.target.value), e.target.classList.toggle('on', !!e.target.value), renderPool()));
$('#pool-q').addEventListener('input', (e) => ((poolUi.q = e.target.value), renderPool()));

// ---------- assigned to me ----------
function renderAssigned() {
  const b = boss();
  const rows = $('#assigned-rows');
  if (!rows) return; // the card is gone: these tasks are in Task của tôi ("đã giao CS")
  rows.replaceChildren();
  const list = b?.assigned ?? [];
  $('#assigned-panel').hidden = !b?.assignee;
  $('#assigned-note').textContent = b?.assignedError ? `Lỗi: ${b.assignedError}` : `${list.length} task chưa xong · kiểm tra mỗi ${b.assignedEvery ?? 30} giây`;
  if (!list.length) {
    const tr = el('tr');
    const td = el('td', 'muted', 'Không có task nào đang giao cho bạn.');
    td.colSpan = 6;
    tr.append(td);
    rows.append(tr);
  }
  const today = ictToday();
  for (const t of list) {
    const tr = el('tr');
    const key = el('td', 'nowrap');
    key.append(taskLink(t.key));
    const st = el('td', 'nowrap');
    st.append(chip(t.status));
    const due = el('td', 'nowrap' + (t.due && t.due < today ? ' overdue' : ''), t.due || '');
    const q = el('td', 'nowrap');
    const inQueue = localPipeline().some((i) => i.key === t.key && !['skipped', 'done'].includes(i.state));
    if (t.status === 'Todo' && !inQueue) q.append(btn('Đưa vào hàng đợi', 'small', () => act('/add', { key: t.key })));
    tr.append(key, el('td', '', t.title), el('td', 'nowrap', t.app), st, due, q);
    rows.append(tr);
  }
}

// ---------- approval queue (this machine only: approving runs Claude here) ----------
const APPR_STATE = {
  pending: 'Chờ bạn duyệt phân tích',
  queued: 'Đã duyệt · đang xếp lượt',
  analyzing: 'Claude đang phân tích',
  review: 'Chờ bạn duyệt solution',
  failed: 'Lỗi',
  skipped: 'Đã bỏ qua',
  done: 'Đã xong',
};
const COMMENT_STATE = { posting: 'Đang gửi comment…', posted: 'Đã comment lên task', failed: 'Gửi comment lỗi', unknown: 'Không rõ đã gửi chưa',
  waiting: 'Chờ code DevHub chạy và kiểm store xong: hết lỗi thì tự đăng comment', held: 'Chưa đăng comment' };
// code proposed and not on the store yet: one button adds the code, checks the store, then posts the comment
const comboPending = (it) => Boolean(it.analysis?.devhub?.code) && (!it.devhub || ['proposed', 'failed', 'skipped', 'reverted'].includes(it.devhub.state))
  && !['posting', 'posted', 'waiting'].includes(it.comment?.state);
const DEPLOY_STATE = {
  deploying: ['muted', 'Đang chụp store thật rồi thêm version mới vào DevHub…'], checking: ['muted', 'Đã lưu version mới (code chạy luôn), đang kiểm tra store thật…'],
  restoring: ['appr-warn', 'Đang khôi phục version cũ…'], live: ['appr-ok', 'Code đã chạy trên store, hết lỗi'], 'live-unverified': ['appr-warn', 'Code đã chạy, chưa thấy hết lỗi'],
  'live-unchecked': ['appr-warn', 'Code đã chạy, chưa kiểm tự động'], reverted: ['appr-err', 'Đã khôi phục version cũ'], skipped: ['appr-err', 'Không ghi DevHub'],
  failed: ['appr-err', 'Ghi DevHub lỗi (không lưu gì)'], unknown: ['appr-err', 'Cần kiểm tra lại DevHub'],
};
const DEVHUB_STATE = { running: 'Đang thêm code vào DevHub…', written: 'Đã thêm vào DevHub (code cũ giữ nguyên, block mới đang comment, chờ xác nhận)', skipped: 'Không ghi DevHub', failed: 'Ghi DevHub lỗi', unknown: 'Cần kiểm tra lại DevHub' };
// The comment must have exactly the 4 sections of the team template, in order (lib/claude.mjs COMMENT_SECTIONS).
const SECTIONS = ['Root Cause', 'Solution', 'Result', 'Technical Details'];
function templateIssue(text) {
  const found = String(text).split(/\r?\n/).map((l) => l.trim().match(/^(Root Cause|Solution|Technical Details|Result)\s*:/i)?.[1])
    .filter(Boolean).map((x) => SECTIONS.find((s) => s.toLowerCase() === x.toLowerCase()));
  const missing = SECTIONS.filter((s) => !found.includes(s));
  if (missing.length) return `thiếu ${missing.join(', ')}`;
  if (found.length > SECTIONS.length) return 'có mục bị lặp';
  return found.join() === SECTIONS.join() ? '' : 'sai thứ tự mục';
}
const drafts = new Map(); // key → comment text you are editing
const codeDrafts = new Map();
const chatDrafts = new Map();
const CHAT_FIELDS = { checks: 'phần đã kiểm tra', summary: 'tóm tắt', rootCause: 'nguyên nhân', solution: 'solution', comment: 'bản nháp comment', devhub: 'code DevHub' };
const cardCache = new Map(); // key → {sig, node}
const localPipeline = () => [...(sources.get('')?.pipeline ?? []), ...(demo?.items() ?? [])];

async function act(path, body = {}) {
  // the row you act on stays open (otherwise the list would open the next task that needs you)
  const acted = /^\/(SBCB2BBS-\d+)\//.exec(path)?.[1];
  if (acted && poolUi.openKey === undefined) poolUi.openKey = acted;
  // a demo task never reaches the server
  const dm = /^\/(SBCB2BBS-\d+)\/([a-z]+)$/.exec(path);
  if (dm && demoKey(dm[1])) {
    if (demo) demo.act(dm[1], dm[2], body);
    return renderApprovals(true);
  }
  try {
    const r = await fetch(`/api/pipeline${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      alertLine(j.error || `Lỗi ${r.status}`);
      renderApprovals(true);
    }
  } catch (e) {
    alertLine(e.message);
    renderApprovals(true);
  }
}
function alertLine(msg) {
  const box = el('div', 'toast');
  box.append(el('div', 'toast-title', msg));
  $('#toasts').prepend(box);
  setTimeout(() => box.remove(), 6000);
}

function btn(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', () => {
    b.disabled = true;
    onClick();
  });
  return b;
}

function section(label, text) {
  if (!text) return null;
  const d = el('div', 'appr-sec');
  d.append(el('b', '', label + ': '), el('span', '', text));
  return d;
}

function approvalCard(it) {
  const card = el('div', `appr ${it.state}`);
  card.id = `appr-${it.key}`;
  const top = el('div', 'card-top');
  top.append(taskLink(it.key), el('span', `appr-state s-${it.state}`, APPR_STATE[it.state] ?? it.state));
  if (it.demo) top.append(el('span', 'demo-tag', 'DEMO'));
  if (it.priority === 'Urgent') top.append(el('span', 'urgent-tag', 'Urgent'));
  if (it.app && it.app !== 'Khác') top.append(el('span', 'tag', it.app));
  card.append(top, el('div', 'card-title', it.title));
  const meta = [it.reporter && `từ ${it.reporter}`, it.due && `hạn ${it.due}`, `vào hàng đợi ${clock(it.createdAt)}`].filter(Boolean).join(' · ');
  card.append(el('div', 'card-meta', meta));
  const bs = it.bossStatus;
  if (bs?.state && bs.state !== 'unknown') {
    const text = {
      moving: 'Đang chuyển status trên BOSS sang In Progress…',
      moved: `BOSS: Todo → In Progress${bs.via === 'claude' ? ' (qua Claude)' : ''}`,
      kept: `BOSS: giữ nguyên status ${bs.from ?? ''} (không còn là Todo)`,
      failed: `Không chuyển được status: ${bs.error}`,
    }[bs.state];
    card.append(el('div', bs.state === 'failed' ? 'appr-err' : bs.state === 'moving' ? 'muted' : 'appr-ok', text));
  }
  const actions = el('div', 'appr-actions');

  if (it.state === 'pending') {
    if (it.note) card.append(el('div', 'muted', it.note));
    actions.append(btn('Duyệt: chạy /analyze-boss-task', 'primary', () => act(`/${it.key}/approve`)), skipButton(it));
  } else if (it.state === 'queued' || it.state === 'analyzing') {
    if (it.startedAt) card.append(el('div', 'muted', `Bắt đầu ${clock(it.startedAt)} · thường mất 5–15 phút`));
    if (it.verify?.state === 'running') card.append(el('div', 'muted', 'Đã soạn câu trả lời, đang kiểm chứng lại từng câu bằng một phiên độc lập…'));
    if (it.office) card.append(officeBlock(it) ?? '');
    const early = earlyPasswordControl(it);
    if (early) card.append(early);
    actions.append(btn('Huỷ', '', () => act(`/${it.key}/cancel`)));
  } else if (it.state === 'login') {
    const lg = it.login ?? {};
    card.append(el('div', 'appr-err', lg.paused ? `Chuyên gia đã dừng giữa chừng vì chưa đăng nhập: ${lg.paused.why ?? ''}` : 'Chrome riêng đang bị đăng xuất, chưa phân tích để khỏi tốn tiền.'));
    for (const sv of lg.services ?? []) {
      const row = el('div', 'muted', `${sv.label}: ${sv.reason ?? 'cần đăng nhập'} `);
      if (sv.open) { const a = el('a', '', 'mở trang'); a.href = sv.open; a.target = '_blank'; a.rel = 'noopener'; row.append(a); }
      card.append(row);
    }
    if (lg.stillBlocked?.length) card.append(el('div', 'appr-err', `Kiểm lại lúc ${clock(lg.recheckedAt)}: vẫn chưa đăng nhập ${lg.stillBlocked.join(', ')}`));
    card.append(el('div', 'muted', 'Đăng nhập trong Chrome riêng (profile chrome-boss) rồi bấm "Đã đăng nhập, làm tiếp". Chuyên gia tiếp tục đúng phiên đã dừng.'));
    actions.append(btn('Đã đăng nhập, làm tiếp', 'primary', () => act(`/${it.key}/logincontinue`)), btn('Chạy không cần đăng nhập', '', () => act(`/${it.key}/loginskip`)), skipButton(it));
  } else if (it.state === 'failed') {
    card.append(el('div', 'appr-err', it.error ?? 'Lỗi'));
    actions.append(btn('Thử lại', 'primary', () => act(`/${it.key}/approve`)), skipButton(it));
  } else if (it.state === 'review') {
    const a = it.analysis ?? {};
    if (it.error) card.append(el('div', 'appr-err', it.error));
    for (const s of [
      section('Tóm tắt', a.summary),
      section('Loại', [a.type, a.store, a.confidence && `độ chắc (theo căn cứ): ${a.confidence}${a.confidenceWhy?.length ? ` vì ${a.confidenceWhy.map((x) => x.text).join('; ')}` : ''}`, a.modelConfidence && a.modelConfidence !== a.confidence && `model tự chấm: ${a.modelConfidence}`].filter(Boolean).join(' · ')),
      section('Tái hiện', reproLine(it, a)),
      section('Dev store', devStoreLine(it, a)),
      section('Nguyên nhân', a.rootCause),
      section('Cách giải quyết', a.solution),
      section('Đã kiểm tra', (a.checks ?? []).map((c) => `[${c.what === 'sentry' ? 'Sentry' : c.what === 'store' ? 'Store' : c.what === 'admin' ? 'Admin' : c.what}] ${c.result ?? ''}`).join(' · ')),
      section('Cần xác minh', (a.needs ?? []).join(' · ')),
    ]) if (s) card.append(s);
    if (it.storeShots?.length) card.append(storeShotsBlock(it));
    if (a.questions?.length) card.append(questionsBlock(it, a));
    if (it.office) card.append(officeBlock(it) ?? '');
    const probe = denialsBlock(it.denials, it.images, it.prefetch);
    if (probe) card.append(probe);

    // the whole report of the skill, as in the CLI (open unless you closed it)
    const det = el('details', 'appr-report');
    det.open = true;
    det.append(el('summary', '', `Báo cáo đầy đủ của /analyze-boss-task${it.costUsd ? ` · $${Number(it.costUsd).toFixed(2)}` : ''}`), el('pre', '', it.report || '(trống)'));
    card.append(det);
    card.append(chatBlock(it));

    // comment: edit, then approve
    const c = it.comment ?? {};
    const cbox = el('div', 'appr-block');
    cbox.append(el('div', 'appr-block-head', 'Comment lên task (sửa được trước khi duyệt)'));
    if (it.reference && it.reference.state !== 'none') cbox.append(referenceLine(it));
    if (it.autoPost || it.autoPlan) cbox.append(autoLine(it));
    else if (it.shadow) cbox.append(shadowLine(it.shadow));
    if (['posting', 'posted', 'unknown', 'waiting'].includes(c.state)) {
      cbox.append(el('pre', 'appr-pre', c.text));
      if (c.attach?.length) cbox.append(el('div', 'muted', `Đính kèm: ${c.attach.map(evidenceLabel).join('; ')}`));
      const st = el('div', c.state === 'posted' ? 'appr-ok' : c.state === 'waiting' ? 'muted' : 'appr-err', COMMENT_STATE[c.state] + (c.via === 'claude' ? ' (qua Claude)' : ''));
      cbox.append(st);
      if (c.error) cbox.append(el('div', 'appr-err', c.error));
      if (it.handoff) cbox.append(handoffLine(it.handoff));
    } else {
      const ta = el('textarea', 'appr-text');
      ta.rows = 6;
      ta.value = drafts.get(it.key) ?? c.text ?? '';
      const fmt = el('div', 'appr-warn');
      const checkFmt = () => {
        const msg = templateIssue(ta.value);
        fmt.textContent = msg ? `Chưa đúng template Root Cause / Solution / Result / Technical Details: ${msg}` : '';
        fmt.hidden = !msg;
      };
      ta.addEventListener('input', () => {
        drafts.set(it.key, ta.value);
        checkFmt();
      });
      checkFmt();
      cbox.append(ta, fmt);
      if (it.analysis?.commentFit === 'auto') cbox.append(el('div', 'appr-warn', 'Bản nháp chưa đúng 4 mục nên app đã tự xếp lại từng dòng vào Root Cause / Solution / Result / Technical Details (không đổi chữ). Đọc lại xem mỗi ý có nằm đúng mục không.'));
      if (c.state === 'failed') cbox.append(el('div', 'appr-err', `${COMMENT_STATE.failed}: ${c.error}`));
      if (c.state === 'held') cbox.append(el('div', 'appr-warn', c.reason ?? COMMENT_STATE.held));
      const pick = attachPicker(it);
      if (pick) cbox.append(pick);
      const n = attachChosen(it).length;
      const row = el('div', 'appr-actions');
      const send = () => act(`/${it.key}/comment`, { text: ta.value, attach: attachChosen(it) });
      if (comboPending(it)) {
        // the comment goes out with the code (button in the DevHub block); this one is for "no code after all"
        row.append(el('span', 'muted', 'Comment này sẽ tự đăng sau khi code DevHub chạy trên store và hết lỗi: duyệt bằng nút "thêm code DevHub + comment" ở mục bên dưới.'),
          armed2(`${it.key}|comment-only`, 'Chỉ comment, không thêm code', 'Bấm lần nữa: đăng comment, không ghi DevHub', send));
      } else {
        row.append(btn(`Duyệt & comment lên task${n ? ` (kèm ${n} file)` : ''}`, 'primary', send));
      }
      row.append(btn('Copy', '', () => Promise.resolve(navigator.clipboard?.writeText(ta.value)).catch(() => {}).finally(() => renderApprovals(true))));
      cbox.append(row);
    }
    card.append(cbox);

    // DevHub: only when the analysis proposed code
    if (a.devhub?.code) {
      const d = it.devhub ?? {};
      const dbox = el('div', 'appr-block');
      dbox.append(el('div', 'appr-block-head', `Code DevHub đề xuất${a.devhub.purpose ? ': ' + a.devhub.purpose : ''}`));
      if (a.devhub.notes) dbox.append(el('div', 'muted', a.devhub.notes));
      let codeBox = null;
      const busy = ['deploying', 'checking', 'restoring', 'running'].includes(d.state);
      const onStore = d.mode === 'live' && ['live', 'live-unverified', 'live-unchecked', 'unknown', 'checking'].includes(d.state);
      if (busy || onStore || ['written'].includes(d.state) || (d.state === 'unknown' && d.mode !== 'live')) {
        dbox.append(el('pre', 'appr-pre', a.devhub.code));
      } else {
        const ta = el('textarea', 'appr-text mono');
        codeBox = ta;
        ta.rows = 8;
        ta.value = codeDrafts.get(it.key) ?? a.devhub.code;
        ta.addEventListener('input', () => codeDrafts.set(it.key, ta.value));
        dbox.append(ta);
        dbox.append(deployRow(it, () => ta.value));
      }
      if (d.mode === 'live') dbox.append(deployStatus(it));
      else if (d.state) dbox.append(el('div', d.state === 'written' ? 'appr-ok' : d.state === 'running' ? 'muted' : 'appr-err', [DEVHUB_STATE[d.state], d.detail, d.error].filter(Boolean).join(': ')));
      if (d.state === 'written' || d.state === 'unknown') {
        dbox.append(el('div', 'muted', [d.domain, d.version != null && `version mới ${d.version}`, d.previousVersion != null && `trước đó ${d.previousVersion} (restore được)`].filter(Boolean).join(' · ')));
        if (d.block) {
          const det = el('details', 'appr-report');
          det.append(el('summary', '', 'Block đã thêm'), el('pre', '', d.block));
          dbox.append(det);
        }
      }
      dbox.append(trialBlock(it, a, () => codeBox?.value));
      card.append(dbox);
    }
    actions.append(btn('Xong, ẩn khỏi hàng đợi', '', () => act(`/${it.key}/done`)), btn('Phân tích lại (giữ bản cũ để so)', '', () => act(`/${it.key}/reanalyze`)), skipButton(it));
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

// ---- DevHub, one click: a new version with the code active, checked on the real store, restored when it breaks ----
const trialNotOk = (it, code) => ['failed', 'not-reproduced'].includes(it.trial?.state) && it.trial.code?.trim() === String(code ?? '').trim();
function deployRow(it, getCode) {
  const row = el('div', 'appr-actions');
  const bad = trialNotOk(it, it.analysis?.devhub?.code);
  const withComment = comboPending(it) && it.comment?.state !== 'held';
  const files = withComment ? attachChosen(it) : [];
  const label = `${bad ? 'Thử fix chưa đạt: vẫn thêm code DevHub' : 'Duyệt: thêm code DevHub'}${withComment ? ` + comment${files.length ? ` (kèm ${files.length} file)` : ''}` : ' (chạy luôn)'}`;
  row.append(armed2(`${it.key}|deploy`, label, withComment ? 'Bấm lần nữa: code chạy trên store khách, hết lỗi thì đăng comment' : 'Bấm lần nữa: lưu version mới, code chạy trên store khách',
    () => act(`/${it.key}/deploy`, { code: getCode(), force: bad, ...(withComment ? { comment: { text: drafts.get(it.key) ?? it.comment?.text ?? '', attach: files } } : {}) })));
  row.append(el('span', 'muted', `App chụp + quay store thật trước, lưu version mới (code cũ giữ nguyên, block mới chạy luôn), kiểm tra lại store 4 lần trong ~3,5 phút và quay video. Code gây lỗi console mới hoặc làm hỏng trang → tự khôi phục version cũ. Chưa thấy hết lỗi → báo bạn, có nút Khôi phục.${withComment ? ' Hết lỗi → tự đăng comment ở trên, kèm file bạn chọn + ảnh/video store thật trước/sau. Các trường hợp khác: giữ comment lại, không đăng.' : ''}`));
  return row;
}
const mediaFig = (it, name, caption) => {
  if (!name) return null;
  if (name.endsWith('.mp4')) {
    const fig = el('figure', 'trial-shot');
    const v = document.createElement('video');
    v.src = shotUrl(it.key, name, it.devhub?.at);
    v.controls = true;
    v.muted = true;
    v.preload = 'metadata';
    fig.append(v, el('figcaption', '', caption));
    return fig;
  }
  return shotFig(it.key, name, it.devhub?.at, caption);
};
function deployStatus(it) {
  const d = it.devhub;
  const box = el('div', 'deploy-status');
  const [cls, label] = DEPLOY_STATE[d.state] ?? ['muted', d.state];
  box.append(el('div', cls, [label, d.note, d.detail].filter(Boolean).join(': ')));
  const v = [d.domain, d.version != null && `version mới ${d.version}`, d.previousVersion != null ? `trước đó ${d.previousVersion}` : d.version != null && 'trước đó: chưa có version', d.replaced && 'thay block cũ của task'].filter(Boolean).join(' · ');
  if (v) box.append(el('div', 'muted', v));
  if (d.newErrors?.length) box.append(el('pre', 'appr-pre', d.newErrors.join('\n')));
  const files = new Set(it.liveFiles ?? []);
  const pick = (base) => [`${base}.mp4`, `${base}.gif`].find((n) => files.has(n));
  const row = el('div', 'trial-shots');
  for (const f of [
    files.has('live-before.png') && mediaFig(it, 'live-before.png', 'Store thật trước khi thêm'),
    files.has('live.png') && mediaFig(it, 'live.png', 'Store thật sau khi thêm'),
    mediaFig(it, pick('live-before'), 'Video trước khi thêm'),
    mediaFig(it, pick('live-after'), 'Video sau khi thêm'),
  ]) if (f) row.append(f);
  if (row.childElementCount) box.append(row, proofLine(d.shotsProve ?? d.live?.shotsProve));
  if (d.block) {
    const det = el('details', 'appr-report');
    det.append(el('summary', '', 'Block đã thêm'), el('pre', '', d.block));
    box.append(det);
  }
  if (['live', 'live-unverified', 'live-unchecked', 'unknown'].includes(d.state) && d.domain) {
    const r = el('div', 'appr-actions');
    r.append(armed2(`${it.key}|restore`, `Khôi phục ${d.previousVersion != null ? `version ${d.previousVersion}` : 'code cũ'}`, 'Bấm lần nữa để khôi phục DevHub', () => act(`/${it.key}/restore`, {})));
    box.append(r);
  }
  if (d.state === 'reverted' || d.state === 'failed' || d.state === 'skipped') box.append(deployRow(it, () => codeDrafts.get(it.key) ?? it.analysis?.devhub?.code));
  return box;
}

// "Bỏ qua" asks why (feeds the lessons): one click opens the reasons, one more picks one
const skipOpen = new Set();
const SKIP_REASONS = { wrong: 'Sai nguyên nhân / solution', elsewhere: 'Đã xử lý ở chỗ khác', 'not-needed': 'Không cần xử lý', other: 'Khác' };
function skipButton(it) {
  if (!skipOpen.has(it.key)) {
    const b = el('button', '', 'Bỏ qua');
    b.type = 'button';
    b.addEventListener('click', () => (skipOpen.add(it.key), renderApprovals(true)));
    return b;
  }
  const wrap = el('span', 'skip-reasons');
  wrap.append(el('span', 'muted', 'Vì sao bỏ qua?'));
  for (const [k, label] of Object.entries(SKIP_REASONS)) wrap.append(btn(label, '', () => (skipOpen.delete(it.key), act(`/${it.key}/skip`, { reason: k }))));
  const x = el('button', '', '×');
  x.type = 'button';
  x.title = 'Không bỏ qua nữa';
  x.addEventListener('click', () => (skipOpen.delete(it.key), renderApprovals(true)));
  wrap.append(x);
  return wrap;
}

// ---- learning: lessons waiting for you, approved lessons, recent feedback, cases ----
const EDIT_LABEL = { auto: ['appr-ok', 'App tự đăng'], kept: ['appr-ok', 'Giữ nguyên bản nháp'], light: ['muted', 'Sửa một phần'], rewritten: ['appr-err', 'Viết lại'], outside: ['muted', 'Tự viết ngoài app'], none: ['muted', 'App không có bản nháp'] };
const lessonDrafts = new Map();
let learnSig = '';
async function lessonAct(id, action, body = {}) {
  try {
    const r = await fetch(`/api/learn/lesson/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) alertLine((await r.json().catch(() => ({}))).error || `Lỗi ${r.status}`);
  } catch (e) {
    alertLine(e.message);
  }
}
// a waiting lesson: approved by itself at …, or why it waits for you
const LESSON_SOURCE = { edit: 'bạn sửa bản nháp', mine: 'comment bạn tự viết', wrong: 'phân tích bị đánh giá sai', reopened: 'task bị mở lại', other: 'nhiều tín hiệu (sai, hỏi lại, thử fix…)' };
function autoNote(l) {
  if (!serverSettings.autoLessons) return null;
  if (!['edit', 'mine'].includes(l.source)) return el('div', 'muted', `Chờ bạn duyệt: nguồn "${LESSON_SOURCE[l.source] ?? 'cũ'}" không tự duyệt`);
  if (l.autoAt) return el('div', 'appr-ok', `Tự duyệt lúc ${new Date(l.autoAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} nếu bạn không bỏ (đã soát: ${l.autoCheck?.reason ?? 'ổn'})`);
  if (l.autoCheck && !l.autoCheck.ok) return el('div', 'appr-warn', `${l.restored ? 'Bạn đã khôi phục, chờ bạn duyệt' : 'Không tự duyệt'}: ${l.autoCheck.reason}`);
  return el('div', 'muted', 'Đang chờ soát để tự duyệt…');
}

// ---- Quy trình theo loại lỗi (scripts/playbooks.mjs drafts them; you approve) ----
async function loadPlaybooks() {
  const box = $('#playbooks-body');
  if (!box || DEMO) return;
  let list = [];
  try {
    list = (await (await fetch('/api/playbooks', { cache: 'no-store' })).json()).playbooks ?? [];
  } catch {
    box.replaceChildren(el('p', 'muted', 'Không đọc được danh sách quy trình.'));
    return;
  }
  const n = (s) => list.filter((p) => p.state === s).length;
  $('#playbooks-note').textContent = list.length ? [n('proposed') && `${n('proposed')} chờ duyệt`, `${n('approved')} đang dùng`, n('rejected') && `${n('rejected')} đã bỏ`].filter(Boolean).join(' · ') : 'Chưa có. Dựng bản nháp: node scripts/playbooks.mjs';
  const act = async (p, action) => {
    const r = await fetch(`/api/playbooks/${p.id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!r.ok) alertLine(`Lỗi: ${(await r.json().catch(() => ({}))).error ?? r.status}`);
    loadPlaybooks();
  };
  const order = { proposed: 0, approved: 1, rejected: 2 };
  const nodes = [...list].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || String(a.app).localeCompare(String(b.app))).map((p) => {
    const d = el('details', 'lesson');
    d.dataset.k = `pb-${p.id}`;
    const sum = el('summary', '');
    sum.append(el('span', 'tag', p.app), el('span', 'tag', { proposed: 'chờ duyệt', approved: 'đang dùng', rejected: 'đã bỏ' }[p.state] ?? p.state), el('strong', '', ` ${p.title}`),
      el('span', 'muted', ` · ${(p.checks ?? []).length} bước · ${(p.causes ?? []).length} nguyên nhân · ${(p.lessons ?? []).length} bài học · ${(p.cases ?? []).length} tiền lệ${p.share ? ` · ~${p.share} task` : ''}`));
    d.append(sum, el('div', 'muted', `Triệu chứng: ${p.symptoms ?? ''}`));
    const ol = el('ol', '');
    for (const c of p.checks ?? []) ol.append(el('li', '', `${c.check}${c.how ? ` — ${c.how}` : ''}`));
    d.append(el('div', '', 'Các bước kiểm:'), ol);
    const ul = el('ul', '');
    for (const c of p.causes ?? []) ul.append(el('li', '', `${c.cause}${c.signs ? ` · dấu hiệu: ${c.signs}` : ''}${c.fix ? ` · xử lý: ${c.fix}` : ''}`));
    d.append(el('div', '', 'Nguyên nhân hay gặp:'), ul);
    if (p.escalate?.length) {
      const ue = el('ul', '');
      for (const e of p.escalate) ue.append(el('li', '', e));
      d.append(el('div', '', 'Chuyển người khi:'), ue);
    }
    if (p.cases?.length) d.append(el('div', 'muted', `Tiền lệ: ${p.cases.join(', ')}`));
    const row = el('div', 'actions');
    if (p.state === 'proposed') row.append(btn('Duyệt, dùng khi phân tích', 'primary', () => act(p, 'approve')), btn('Bỏ', '', () => act(p, 'reject')));
    else if (p.state === 'approved') row.append(btn('Ngừng dùng', '', () => act(p, 'restore')), btn('Bỏ', '', () => act(p, 'reject')));
    else row.append(btn('Xem xét lại', '', () => act(p, 'restore')));
    d.append(row);
    return d;
  });
  const open = new Set([...box.querySelectorAll('details[open]')].map((x) => x.dataset.k));
  box.replaceChildren(...nodes);
  for (const x of box.querySelectorAll('details')) if (open.has(x.dataset.k)) x.open = true;
}

function renderLearn(force = false) {
  const L = sources.get('')?.learn;
  const panel = $('#learn-panel');
  if (!L) return void (panel.hidden = true);
  const sig = JSON.stringify(L);
  if (!force && sig === learnSig) return;
  // do not rebuild under your cursor while you edit a lesson
  if (!force && panel.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  learnSig = sig;
  const pending = L.lessons.filter((l) => l.state === 'proposed');
  const approved = L.lessons.filter((l) => l.state === 'approved');
  const tabBadge = $('#n-lessons-tab');
  tabBadge.hidden = !pending.length;
  tabBadge.textContent = pending.length;
  $('#learn-note').textContent = [pending.length && `${pending.length} bài học chờ duyệt`, `${approved.length} đã duyệt`, `${L.casesCount} case của bạn`,
    L.teamCases?.withAnswer && `${L.teamCases.withAnswer} tiền lệ của team`,
    L.moduleMap?.exists && (L.moduleMap.draft ? 'bản đồ tính năng: chờ duyệt' : 'bản đồ tính năng: đang dùng')].filter(Boolean).join(' · ');
  const body = $('#learn-body');
  const open = new Set([...body.querySelectorAll('details[open]')].map((d) => d.dataset.k));
  const nodes = [];

  const lessonCard = (l) => {
    const card = el('div', 'lesson');
    const top = el('div', 'card-top');
    top.append(el('span', 'tag', l.app), l.topic ? el('b', '', l.topic) : '', l.fromTask ? taskLink(l.fromTask) : '');
    const ta = el('textarea', 'appr-text');
    ta.rows = 2;
    ta.value = lessonDrafts.get(l.id) ?? l.text;
    ta.addEventListener('input', () => lessonDrafts.set(l.id, ta.value));
    const row = el('div', 'appr-actions');
    row.append(
      btn('Duyệt bài học', 'primary', () => (lessonDrafts.delete(l.id), lessonAct(l.id, 'approve', { text: ta.value }))),
      btn('Bỏ', '', () => lessonAct(l.id, 'reject')),
    );
    card.append(top, ta);
    if (l.why) card.append(el('div', 'muted', `Từ: ${l.why}`));
    const auto = autoNote(l);
    if (auto) card.append(auto);
    card.append(row);
    return card;
  };
  // a few at a time so the office stays in view; the rest one click away
  const SHOW = 3;
  for (const l of pending.slice(0, SHOW)) nodes.push(lessonCard(l));
  if (pending.length > SHOW) {
    const more = el('details', 'learn-sec');
    more.dataset.k = 'more';
    more.open = open.has('more');
    more.append(el('summary', '', `Còn ${pending.length - SHOW} bài học chờ duyệt`));
    for (const l of pending.slice(SHOW)) more.append(lessonCard(l));
    nodes.push(more);
  }
  if (!pending.length) nodes.push(el('div', 'muted', 'Không có bài học nào chờ duyệt. Bài học mới xuất hiện khi bạn sửa nhiều bản nháp, bỏ qua vì phân tích sai, hoặc task bị mở lại.'));

  const section = (k, title, fill) => {
    const d = el('details', 'learn-sec');
    d.dataset.k = k;
    d.open = open.has(k);
    d.append(el('summary', '', title));
    fill(d);
    nodes.push(d);
  };
  if (DEMO && demo) section('shadow-demo', `Chạy thử tự động · task demo (${demo.shadowLog().length}, không tính vào bảng thật)`, (d) => d.append(demoShadowRows()));
  if (L.shadow) section('shadow', `Chạy thử tự động (${L.shadow.total} task · ${L.shadow.board.filter((b) => b.verdict === 'ready').length} loại đạt ngưỡng)`, (d) => d.append(shadowSection(L.shadow)));
  section('approved', `Bài học đã duyệt (${approved.length}): thêm vào prompt phân tích của đúng app`, (d) => {
    for (const l of approved) {
      const row = el('div', 'learn-row');
      row.append(el('span', 'tag', l.app), ...(l.auto ? [el('span', 'tag auto-tag', 'Tự duyệt')] : []), el('span', 'learn-text', `${l.topic ? l.topic + ': ' : ''}${l.text}`), btn('Xoá', 'small', () => lessonAct(l.id, 'delete')));
      d.append(row);
    }
  });
  const rejected = L.lessons.filter((l) => l.state === 'rejected').sort((a, b) => String(b.rejectedAt ?? b.createdAt).localeCompare(String(a.rejectedAt ?? a.createdAt)));
  section('rejected', `Đã loại (${rejected.length}): app tự loại bài trùng hoặc chỉ đúng một task, và bài bạn bỏ`, (d) => {
    if (!rejected.length) d.append(el('div', 'muted', 'Chưa có bài nào bị loại.'));
    for (const l of rejected) {
      const row = el('div', 'learn-row');
      const why = l.autoDropped ? `App tự loại: ${l.autoCheck?.reason ?? ''}` : 'Bạn đã bỏ';
      row.append(el('span', 'tag', l.app), ...(l.autoDropped ? [el('span', 'tag auto-tag', 'Tự loại')] : []),
        el('span', 'learn-text', `${l.topic ? l.topic + ': ' : ''}${l.text}`), el('span', 'muted learn-text', why),
        btn('Khôi phục', 'small', () => lessonAct(l.id, 'restore')), btn('Xoá', 'small', () => lessonAct(l.id, 'delete')));
      d.append(row);
    }
  });
  section('recent', `Phản hồi gần đây (${L.recent.length})`, (d) => {
    for (const f of L.recent) {
      const row = el('div', 'learn-row');
      const [cls, label] = f.hasMine ? EDIT_LABEL[f.edit] ?? ['muted', f.edit] : ['muted', 'Chưa thấy comment của bạn'];
      const bits = [
        f.state === 'skipped' && `Bỏ qua${f.skipReason ? ': ' + (L.skipReasons[f.skipReason] ?? f.skipReason) : ''}`,
        f.hasMine && f.similarity != null && `giống ${Math.round(f.similarity * 100)}%`,
        f.reopened && 'bị mở lại',
        f.laterOthers && `${f.laterOthers} comment sau đó`,
        f.lesson === 'running' ? 'đang rút bài học…' : f.lesson === 'done' ? 'đã rút bài học' : f.lesson === 'failed' ? 'rút bài học lỗi' : null,
        f.caseSaved && 'đã lưu case',
      ].filter(Boolean).join(' · ');
      row.append(taskLink(f.key), el('span', cls, label), el('span', 'muted learn-text', bits));
      d.append(row);
    }
  });
  section('cases', `Kho case (${L.casesCount}): phân tích lần sau đọc các case giống nhất trước`, (d) => {
    for (const c of L.cases) {
      const row = el('div', 'learn-row');
      row.append(taskLink(c.key), el('span', 'tag', c.app ?? ''), el('span', 'learn-text', c.title ?? ''));
      d.append(row);
    }
  });
  body.replaceChildren(...nodes);
}

// ---- chạy thử tự động: what the app would have done alone, and what happened after the comment ----
const SHADOW_ACTION = { comment: 'tự đăng comment', 'comment+devhub': 'thêm code DevHub + đăng comment', none: 'không làm gì' };
// Tự làm on the card: what the app will do / did by itself, with Chặn while a comment waits
const AUTO_STATE = {
  scheduled: (a) => `sẽ tự đăng comment lúc ${new Date(a.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`,
  posting: () => 'đang tự đăng comment…', posted: () => 'app đã tự đăng comment', blocked: () => 'bạn đã chặn, app không tự làm task này',
  running: () => 'đang tự thêm code DevHub và kiểm store…', live: (a) => `code DevHub đang chạy, hết lỗi; kiểm lại lúc ${new Date(a.recheckAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}`,
  rechecking: () => 'đang kiểm lại code DevHub…', checked: (a) => a.note ?? 'đã kiểm lại', restoring: () => 'đang tự khôi phục DevHub…',
  reverted: (a) => `đã tự khôi phục DevHub${a.note ? `: ${a.note}` : ''}, comment chưa đăng`, limit: (a) => `chờ: ${a.reason}`,
};
// Comment tham khảo (bản AI, đo độ chính xác): what the app will post / posted on the task, with Chặn while it waits
const REF_STATE = {
  scheduled: (r) => `sẽ đăng comment tham khảo (AI) lúc ${new Date(r.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`,
  posting: () => 'đang đăng comment tham khảo…', posted: () => 'đã đăng comment tham khảo (AI); so với comment của bạn khi task Resolved',
  blocked: () => 'bạn đã chặn comment tham khảo', skipped: (r) => `không đăng comment tham khảo: ${r.reason ?? ''}`, off: () => 'comment tham khảo đang tắt', failed: (r) => `đăng comment tham khảo lỗi: ${r.reason ?? ''}`,
};
function referenceLine(it) {
  const r = it.reference;
  const d = el('div', `shadow-line ${['failed', 'skipped', 'off'].includes(r.state) ? 'wait' : 'go'}`);
  d.append(el('b', '', 'Đo độ chính xác: '), el('span', '', (REF_STATE[r.state] ?? (() => r.state))(r)));
  if (r.state === 'scheduled') d.append(' ', btn('Chặn', 'small', () => act(`/${it.key}/stopauto`)));
  return d;
}
function autoLine(it) {
  const a = it.autoPost;
  if (!a) {
    const p = it.autoPlan;
    if (p.action === 'wait') return el('div', 'shadow-line wait', 'Tự làm: chờ thử fix trên store xong…');
    return el('div', 'shadow-line wait', `Tự làm: app chờ bạn (${p.block.join('; ') || 'tự làm đang tắt'})`);
  }
  const bad = ['reverted', 'failed', 'unknown', 'skipped', 'off'].includes(a.state);
  const d = el('div', `shadow-line ${bad ? 'wait' : 'go'}`);
  d.append(el('b', '', 'Tự làm: '), el('span', '', `${(AUTO_STATE[a.state] ?? (() => `${a.state}${a.reason ? `: ${a.reason}` : ''}`))(a)}`));
  if (['scheduled', 'limit'].includes(a.state)) d.append(' ', btn('Chặn', 'small', () => act(`/${it.key}/stopauto`)));
  return d;
}
function shadowLine(sh) {
  const d = el('div', `shadow-line ${sh.wouldAuto ? 'go' : 'wait'}`);
  d.append(el('b', '', 'Chạy thử tự động: '));
  d.append(el('span', '', sh.wouldAuto ? `nếu được tự làm, app sẽ ${SHADOW_ACTION[sh.action] ?? sh.action}.` : `app sẽ chờ bạn: ${sh.block.join('; ')}.`));
  d.title = 'Chỉ ghi lại để đo, không đăng gì. So với việc bạn thực sự làm (giữ nguyên / sửa / viết lại / bỏ qua) và CS có mở lại không, ở tab Bài học → Chạy thử tự động.';
  return d;
}
function handoffLine(h) {
  const st = h.status?.state === 'moved' ? `status ${h.status.from} → CS Review` : h.status?.state === 'kept' ? `giữ status ${h.status.from} (không phải Todo/In Progress)` : h.status?.state === 'off' ? 'không đổi status (bạn tự chuyển)' : h.status ? `chuyển status lỗi: ${h.status.error}` : 'đang chuyển status…';
  const lg = h.log?.state === 'logged' ? `đã log ${h.log.minutes} phút (${h.log.day})` : h.log?.state === 'skipped' ? `không log: ${h.log.reason}` : h.log ? `log time lỗi: ${h.log.error}` : 'đang log time…';
  const bad = h.status?.state === 'failed' || h.log?.state === 'failed';
  return el('div', bad ? 'appr-err' : 'muted', `Sau comment: ${st} · ${lg}`);
}
const VERDICT_BOARD = { ready: ['ok', 'Đạt ngưỡng: có thể cho tự làm'], not: ['err', 'Chưa đạt'], data: ['muted', 'Chưa đủ dữ liệu'] };
const RESULT_LABEL = { auto: 'app tự đăng', kept: 'giữ nguyên', light: 'sửa nhẹ', rewritten: 'viết lại', outside: 'tự viết ngoài app (không tính)', none: 'app không có bản nháp', wrong: 'sai (bỏ qua)', skipped: 'bỏ qua', pending: 'chưa có kết quả' };
const AC_LEVEL = { match: 'khớp', partial: 'một phần', differ: 'khác', unclear: 'không so được', 'as-is': 'dùng nguyên', light: 'sửa nhẹ', rewrite: 'phải viết lại', dangerous: 'nguy hiểm', 'ai-only': 'AI có code, bạn không dùng', 'mine-only': 'bạn dùng code, AI không có' };
const AC_VERDICT = { right: ['appr-ok', 'App đúng'], partial: ['muted', 'Đúng một phần'], wrong: ['shadow-verdict not', 'App sai'] };
async function accuracyAct(path, body) {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
  } catch (e) {
    alertLine(e.message);
  }
}
// tab "Độ chính xác": the board and the rows; badge = tasks waiting for Resolved
function renderAccuracy() {
  const A = sources.get('')?.accuracy;
  if (!A) return;
  const badge = $('#n-acc-tab');
  badge.hidden = !A.pending;
  badge.textContent = A.pending;
  if (ui.view !== 'accuracy') return;
  const judged = A.board.find((b) => b.type === 'all')?.judged ?? 0;
  $('#accuracy-note').textContent = `${judged} task đã chấm · ${A.pending} đang chờ Resolved`;
  const body = $('#accuracy-body');
  const open = new Set([...body.querySelectorAll('details[open]')].map((d) => d.dataset.k));
  body.replaceChildren(accuracySection(A));
  for (const d of body.querySelectorAll('details')) d.open = open.has(d.dataset.k);
}
function accuracySection(A) {
  const box = el('div', 'shadow-board');
  const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '—');
  box.append(el('p', 'muted', `Mỗi comment "bản tham khảo do AI" app đã đăng được so với comment cuối của bạn khi task sang Resolved. Một task tính là ĐÚNG khi nguyên nhân và phương án đều khớp và bản AI dùng được nguyên hoặc sửa nhẹ; SAI khi khác hẳn hoặc có khẳng định nguy hiểm. Một loại cần ít nhất ${A.min} task đã chấm mới đủ mẫu. Bạn đổi được kết quả từng task bằng nút bên dưới.`));
  if (!A.board.length) return box.append(el('p', 'muted', 'Chưa có task nào đã Resolved sau khi bật comment tham khảo.')), box;
  const t = el('table', 'shadow-table');
  const head = el('tr', '');
  for (const h of ['Loại task', 'Đã chấm', 'Đúng', 'Một phần', 'Sai', '% đúng', 'Nguyên nhân khớp', 'Phương án khớp', 'Không so được', 'Code khớp', 'Điểm TB',
    'Dùng được', 'Tự tin (high) mà sai', 'Mẫu']) head.append(el('th', '', h));
  t.append(head);
  for (const b of A.board) {
    const tr = el('tr', b.type === 'all' ? 'ac-total' : '');
    tr.append(el('td', '', b.label), el('td', 'num', String(b.judged)), el('td', 'num', String(b.right)), el('td', 'num', String(b.partial)), el('td', 'num', String(b.wrong)),
      el('td', 'num', b.rate == null ? '—' : `${Math.round(b.rate * 100)}%`), el('td', 'num', pct(b.rootMatch, b.judged)), el('td', 'num', pct(b.solMatch, b.judged)), el('td', 'num', String(b.unratable ?? 0)),
      el('td', 'num', b.codeTasks ? `${pct(b.codeMatch, b.codeTasks)} (${b.codeMatch}/${b.codeTasks})` : '—'),
      el('td', 'num', b.avgScore == null ? '—' : `${b.avgScore}%`), el('td', 'num', pct(b.publishable, b.judged)), el('td', 'num', String(b.overconfident)), el('td', b.enough ? 'appr-ok' : 'muted', b.enough ? 'đủ' : `chưa đủ (${b.judged}/${A.min})`));
    t.append(tr);
  }
  const wrap = el('div', 'shadow-scroll');
  wrap.append(t);
  box.append(wrap);
  const det = el('details', 'learn-sec');
  det.dataset.k = 'accuracy-rows';
  det.append(el('summary', '', `Từng task (${A.rows.length})`));
  for (const r of A.rows) {
    const row = el('div', 'learn-row');
    const j = r.judge;
    const [cls, label0] = r.state === 'done' ? (AC_VERDICT[r.verdict] ?? ['muted', 'Không so được']) : ['muted', r.state === 'waiting' ? `chờ Resolved${r.status ? ` (đang ${r.status})` : ''}` : r.state === 'no-reference' ? 'không có chuẩn để so' : `lỗi chấm: ${r.error ?? ''}`];
    const label = `${label0}${r.score != null ? ` ${r.score}%` : ''}${r.trial ? ' · chấm thử, chưa đăng comment' : ''}`;
    const bits = [TYPE_VI[r.type] ?? r.type, r.confidence && `AI báo ${r.confidence}`, j && `nguyên nhân ${AC_LEVEL[j.rootCause]}`, j && `phương án ${AC_LEVEL[j.solution]}`, j && j.code && j.code !== 'na' && `code ${AC_LEVEL[j.code] ?? j.code}`, r.mineCodeNote && !r.mineCode && r.refCode && `(${r.mineCodeNote})`, j && AC_LEVEL[j.publishable], r.override && `bạn chốt: ${r.override === 'correct' ? 'đúng' : 'sai'}`].filter(Boolean).join(' · ');
    row.append(taskLink(r.key), el('span', cls, label), el('span', 'muted learn-text', `${bits}${j?.note ? ` — ${j.note}` : ''}`));
    if (r.trial) row.append(btn('Bỏ dòng thử', 'small', () => accuracyAct(`/api/accuracy/${r.key}/remove`, {})));
    if (r.state === 'done') {
      row.append(btn('App đúng', 'small', () => accuracyAct(`/api/accuracy/${r.key}/override`, { verdict: 'correct' })), btn('App sai', 'small', () => accuracyAct(`/api/accuracy/${r.key}/override`, { verdict: 'incorrect' })));
      if (r.override) row.append(btn('Bỏ chốt', 'small', () => accuracyAct(`/api/accuracy/${r.key}/override`, { verdict: null })));
    }
    det.append(row);
  }
  box.append(det);
  return box;
}
function shadowSection(S) {
  const box = el('div', 'shadow-board');
  box.append(el('p', 'muted', `Mỗi task phân tích xong, app ghi "nếu được tự làm thì làm gì" rồi so với việc bạn thực sự làm. Một loại task đạt ngưỡng khi app sẽ tự đăng ở ít nhất ${S.min} task đã có kết quả và ≥${Math.round(S.ready * 100)}% trong đó bạn giữ nguyên hoặc sửa nhẹ, CS không mở lại hay báo vẫn lỗi. Không đăng gì cả.`));
  if (!S.board.length) return box.append(el('p', 'muted', 'Chưa có task nào xong kể từ khi bật chạy thử.')), box;
  const t = el('table', 'shadow-table');
  const head = el('tr', '');
  for (const h of ['Loại task', 'Task', 'App sẽ tự đăng', 'Trong đó đúng', 'Sai / mở lại', 'Tỉ lệ đúng', 'Kết luận', 'Lý do chờ hay gặp']) head.append(el('th', '', h));
  t.append(head);
  for (const b of S.board) {
    const tr = el('tr', '');
    const [cls, label] = VERDICT_BOARD[b.verdict];
    tr.append(el('td', '', b.label), el('td', 'num', String(b.total)), el('td', 'num', `${b.would}${b.wouldDone !== b.would ? ` (${b.wouldDone} có kết quả)` : ''}`),
      el('td', 'num', String(b.wouldGood)), el('td', 'num', String(b.wouldBad)), el('td', 'num', b.rate == null ? '—' : `${Math.round(b.rate * 100)}%`),
      el('td', `shadow-verdict ${cls}`, label), el('td', 'muted', b.topBlocks.map(([k, n]) => `${k} (${n})`).join('; ')));
    t.append(tr);
  }
  const wrap = el('div', 'shadow-scroll');
  wrap.append(t);
  box.append(wrap);
  const det = el('details', 'learn-sec');
  det.dataset.k = 'shadow-recent';
  det.append(el('summary', '', `Từng task (${S.recent.length} gần nhất)`));
  for (const r of S.recent) {
    const row = el('div', 'learn-row');
    const o = r.outcome;
    const res = [RESULT_LABEL[o.result] ?? o.result, o.reopened && 'bị mở lại', o.worry && 'CS báo vẫn lỗi'].filter(Boolean).join(' · ');
    row.append(taskLink(r.key), el('span', 'tag', TYPE_VI[r.shadow.type] ?? r.shadow.type), el('span', r.shadow.wouldAuto ? 'appr-ok' : 'muted', r.shadow.wouldAuto ? 'app sẽ tự đăng' : 'app chờ bạn'),
      el('span', 'muted learn-text', `${res}${r.shadow.wouldAuto ? '' : ` · ${r.shadow.block.join('; ')}`}${r.shadow.late ? ' · (ghi lại sau)' : ''}`));
    det.append(row);
  }
  box.append(det);
  return box;
}
// demo tasks you finished in this tab: what the app would have done, and what you did
function demoShadowRows() {
  const box = el('div', 'shadow-board');
  const log = demo.shadowLog();
  if (!log.length) {
    box.append(el('p', 'muted', 'Chưa có task demo nào xong. Mở task demo trong "Task của tôi": dòng "Chạy thử tự động" nằm trên ô comment. Duyệt comment (giữ nguyên hoặc sửa) rồi bấm Xong / Bỏ qua để thấy kết quả ở đây. Tính bằng đúng luật của app, không ghi gì.'));
    return box;
  }
  for (const r of log) {
    const row = el('div', 'learn-row');
    const did = r.edit ? `${RESULT_LABEL[r.edit.level] ?? r.edit.level} (giống ${Math.round(r.edit.similarity * 100)}%)` : r.skipReason ? `bỏ qua (${SKIP_REASONS[r.skipReason] ?? r.skipReason})` : 'xong, chưa đăng comment';
    const right = r.shadow.wouldAuto && r.edit ? (['kept', 'light'].includes(r.edit.level) ? 'app tự đăng sẽ đúng' : 'app tự đăng sẽ sai') : '';
    row.append(taskLink(r.key), el('span', 'tag', TYPE_VI[r.shadow.type] ?? r.shadow.type), el('span', r.shadow.wouldAuto ? 'appr-ok' : 'muted', r.shadow.wouldAuto ? 'app sẽ tự đăng' : 'app chờ bạn'),
      el('span', 'muted learn-text', [did, right, !r.shadow.wouldAuto && r.shadow.block.join('; ')].filter(Boolean).join(' · ')));
    box.append(row);
  }
  return box;
}
const TYPE_VI = { question: 'Câu hỏi', config: 'Cấu hình', conflict: 'Xung đột', bug: 'Bug', custom: 'Custom', install: 'Cài đặt', other: 'Khác' };

// ---- question tasks: each question, the direct answer, and whether an independent check confirmed it ----
const VERDICT = { confirmed: ['ok', '✓ Đã kiểm chứng'], corrected: ['fix', '✎ Đã sửa khi kiểm chứng'], unsure: ['unsure', '? Chưa chắc'] };
function questionsBlock(it, a) {
  const box = el('div', 'appr-block');
  const v = it.verify;
  box.append(el('div', 'appr-block-head', `Câu hỏi (${a.questions.length})`));
  if (v?.state === 'done') {
    const parts = [v.confirmed && `${v.confirmed} đúng`, v.corrected && `${v.corrected} đã sửa`, v.unsure && `${v.unsure} chưa chắc`, v.missed?.length && `${v.missed.length} câu bị sót đã thêm`].filter(Boolean).join(' · ');
    box.append(el('div', v.unsure || v.corrected ? 'appr-err' : 'appr-ok', `Kiểm chứng độc lập: ${parts}${v.costUsd ? ` · $${Number(v.costUsd).toFixed(2)}` : ''}`));
  } else if (v?.state === 'failed') box.append(el('div', 'appr-err', `Chưa kiểm chứng được: ${v.error}. Câu trả lời dưới đây là bản soạn đầu.`));
  a.questions.forEach((q, i) => {
    const row = el('div', 'qa');
    const verdict = VERDICT[q.verdict] ?? (q.verified === false ? VERDICT.unsure : null);
    const head = el('div', 'qa-q', `${i + 1}. ${q.q ?? ''}`);
    if (verdict) head.append(el('span', `qa-badge ${verdict[0]}`, verdict[1]));
    row.append(head, el('div', 'qa-a', q.answer ?? ''));
    if (q.note) row.append(el('div', 'muted', `Kiểm chứng: ${q.note}`));
    if (q.evidence) row.append(el('div', 'qa-ev', `Căn cứ: ${q.evidence}`));
    box.append(row);
  });
  return box;
}

// ---- try the fix on the storefront (local Chrome, nothing saved), then enable it in DevHub ----
const TRIAL_STATE = {
  running: ['muted', 'Đang thử trên store (Chrome riêng, chặn mọi request ghi)…'],
  passed: ['appr-ok', 'Thử fix: ĐẠT'],
  failed: ['appr-err', 'Thử fix: chưa đạt'],
  'not-reproduced': ['appr-err', 'Thử fix: không tái hiện được lỗi'],
  unknown: ['appr-err', 'Thử fix: không có kết quả'],
};
const LIVE_STATE = {
  enabling: ['muted', 'Đang bỏ comment block trong DevHub…'],
  checking: ['muted', 'Đã bật, đang kiểm tra store thật (đợi cache tối đa ~2 phút)…'],
  reverting: ['appr-err', 'Code gây lỗi, đang comment lại block…'],
  live: ['appr-ok', 'Code đang chạy trên store'],
  'live-unverified': ['appr-err', 'Đã bật, chưa xác nhận được trên store'],
  reverted: ['appr-err', 'Đã tắt lại (comment lại block)'],
  failed: ['appr-err', 'Không bật được'],
  unknown: ['appr-err', 'Không rõ trạng thái: xem DevHub'],
};
const trialDrafts = new Map(); // key → {path, check, ready}
const armed = new Set(); // two-click "enable without a passed trial"
// same as lib/claude.mjs blockCode: the code a commented block runs
const blockCode = (block) => block.split('\n').slice(1, -1).map((l) => (l === '//' ? '' : l.replace(/^\/\/ /, ''))).join('\n');
const shotUrl = (key, name, at) => (demoKey(key) ? demoShot(name) : `/api/pipeline/${key}/shot/${name}?t=${encodeURIComponent(at ?? '')}`);

// whether the before/after pictures prove the fix (lib/trial.mjs shotProof): unproven ones are not ticked by default
function proofLine(p) {
  if (p?.ok) return el('div', 'muted', 'Ảnh chứng minh được: trước còn lỗi → sau hết lỗi, phần tử cần xem có viền đỏ trong ảnh sau.');
  return el('div', 'appr-warn', `Ảnh chưa chứng minh được: ${p?.why ?? 'ảnh chụp trước khi có kiểm tra bằng chứng (chỉ là đầu trang)'}. Không tự gửi kèm comment.`);
}
const proven = (it) => ({
  trial: Boolean(it.trial?.proof?.ok),
  live: Boolean((it.devhub?.shotsProve ?? it.devhub?.live?.shotsProve)?.ok),
});
// ---- evidence attached to the comment you approve (screenshots in the task store folder + a GIF of the steps) ----
const STEPS_GIF = 'steps.gif';
const attachSel = new Map(); // key → {touched, set}
function evidenceOptions(it) {
  const shots = [...(it.storeShots ?? []), ...(it.trial?.shots ?? []), ...(it.devhub?.live?.shot ? [it.devhub.live.shot] : []), ...(it.liveFiles ?? [])];
  const list = [...new Set(shots)];
  if ((it.storeShots?.length ?? 0) >= 2) list.unshift(STEPS_GIF);
  return list;
}
function evidenceLabel(n) {
  if (n === STEPS_GIF) return `GIF các bước tái hiện (${n})`;
  if (n === 'trial-before.png') return 'Trước khi sửa (thử fix)';
  if (n === 'trial-after.png') return 'Sau khi sửa (thử fix)';
  if (n === 'live.png') return 'Store thật sau khi thêm code';
  if (n === 'live-before.png') return 'Store thật trước khi thêm code';
  if (/^live-before\.(mp4|gif)$/.test(n)) return `Video trước khi thêm code (${n.split('.').pop()})`;
  if (/^live-after\.(mp4|gif)$/.test(n)) return `Video sau khi thêm code (${n.split('.').pop()})`;
  const m = /^step-(\d+)-?(.*)\.png$/.exec(n);
  return m ? `Bước ${Number(m[1])}${m[2] ? `: ${m[2].replaceAll('-', ' ')}` : ''}` : n;
}
// ticked by default: the GIF (or the first steps when there is no GIF), the trial before/after and the live check
function attachChosen(it) {
  const opts = evidenceOptions(it);
  const s = attachSel.get(it.key);
  if (s?.touched) return opts.filter((n) => s.set.has(n));
  const ok = proven(it);
  const live = ok.live ? opts.filter((n) => /^live/.test(n)) : [];
  // code already on the store: the real before/after (and their videos) say more than the trial; pictures that do not
  // prove the fix (wrong theme, no element, check unchanged) are left for you to tick
  const pick = live.length ? [...live, ...opts.filter((n) => n === STEPS_GIF)]
    : opts.filter((n) => n === STEPS_GIF || (ok.trial && /^(trial-before|trial-after)\.png$/.test(n)));
  if (!opts.includes(STEPS_GIF)) pick.push(...opts.filter((n) => n.startsWith('step-')).slice(0, 4));
  return pick.slice(0, 10);
}
function attachPicker(it) {
  const opts = evidenceOptions(it);
  if (!opts.length) return null;
  const chosen = new Set(attachChosen(it));
  const box = el('div', 'attach-pick');
  box.append(el('div', 'appr-block-head', `Đính kèm vào comment (${chosen.size}/${opts.length}, tối đa 10)`));
  for (const n of opts) {
    const row = el('label', 'attach-row');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = chosen.has(n);
    cb.disabled = !cb.checked && chosen.size >= 10;
    cb.addEventListener('change', () => {
      const set = new Set(attachChosen(it));
      cb.checked ? set.add(n) : set.delete(n);
      attachSel.set(it.key, { touched: true, set });
      renderApprovals(true);
    });
    row.append(cb, el('span', '', evidenceLabel(n)));
    if (n !== STEPS_GIF) {
      const view = el('a', 'attach-view', 'xem');
      view.href = shotUrl(it.key, n, it.finishedAt);
      view.target = '_blank';
      view.rel = 'noopener';
      row.append(view);
    }
    box.append(row);
  }
  box.append(el('div', 'muted', 'App tải ảnh lên BOSS trước rồi mới đăng comment; ảnh nào lỗi thì không đăng. GIF được ghép từ ảnh các bước lúc gửi.'));
  return box;
}

// the specialist's screenshots on the store, step by step (instead of a GIF): open = full size in a new tab
function storeShotsBlock(it) {
  const det = el('details', 'appr-block store-shots');
  det.append(el('summary', '', `Ảnh kiểm store theo từng bước (${it.storeShots.length})`));
  const row = el('div', 'trial-shots');
  for (const n of it.storeShots) row.append(shotFig(it.key, n, it.finishedAt, n.replace(/\.png$/, '').replace(/^step-(\d+)-?/, 'Bước $1: ').replaceAll('-', ' ')));
  det.append(row);
  return det;
}

function shotFig(key, name, at, caption) {
  const fig = el('figure', 'trial-shot');
  const a = document.createElement('a');
  a.href = shotUrl(key, name, at);
  a.target = '_blank';
  a.rel = 'noopener';
  const img = document.createElement('img');
  img.src = a.href;
  img.alt = caption;
  img.loading = 'lazy';
  a.append(img);
  fig.append(a, el('figcaption', '', caption));
  return fig;
}

const checkText = (x) => (x == null ? '' : x.checkError ? `kiểm tra lỗi: ${x.checkError}` : `${x.check === true ? 'hết lỗi' : x.check === false ? 'còn lỗi' : `check=${JSON.stringify(x.check)}`}${x.errors ? ` · ${x.errors} lỗi console` : ''}${x.blocked ? ` · chặn ${x.blocked} request ghi` : ''}`);

function trialBlock(it, a, currentCode) {
  const box = el('div', 'trial');
  const t = it.trial;
  const d = it.devhub ?? {};
  const test = a.devhub.test ?? {};
  const draft = trialDrafts.get(it.key) ?? {};
  box.append(el('div', 'appr-block-head', 'Thử fix trên store trước khi bật (không lưu gì)'));

  // how the trial checks the bug: editable
  const det = el('details', 'trial-spec');
  det.open = !test.check;
  det.append(el('summary', '', `Kiểm tra: ${test.path || '/'}${test.check ? ` → ${test.check}` : ' (chưa có biểu thức)'}`));
  const field = (name, label, ph, mono) => {
    const wrap = el('label', 'trial-field');
    const inp = document.createElement('input');
    inp.className = `appr-input${mono ? ' mono' : ''}`;
    inp.placeholder = ph;
    inp.value = draft[name] ?? test[name] ?? '';
    inp.addEventListener('input', () => trialDrafts.set(it.key, { ...(trialDrafts.get(it.key) ?? {}), [name]: inp.value }));
    wrap.append(el('span', 'muted', label), inp);
    det.append(wrap);
  };
  field('path', 'Trang', '/products/handle', false);
  field('check', 'Biểu thức (true = hết lỗi)', "getComputedStyle(document.querySelector('.price')).display !== 'none'", true);
  field('ready', 'Chờ selector', '.product-form (tuỳ chọn)', true);
  field('shot', 'Phần tử ảnh phải cho thấy', ".product__info .price (bắt buộc để ảnh làm bằng chứng)", true);
  field('themeId', 'Theme id (code chỉ chạy trên 1 theme)', '139296637136 (tuỳ chọn: mở bằng preview_theme_id)', true);
  box.append(det);

  if (t?.state) {
    const [cls, label] = TRIAL_STATE[t.state] ?? ['muted', t.state];
    box.append(el('div', cls, [label, t.note].filter(Boolean).join(': ')));
    if (t.state !== 'running' && t.shots?.length) {
      const row = el('div', 'trial-shots');
      row.append(shotFig(it.key, 'trial-before.png', t.at, `Trước: ${checkText(t.before)}`));
      if (t.shots.includes('trial-after.png')) row.append(shotFig(it.key, 'trial-after.png', t.at, `Sau khi chạy code: ${checkText(t.after)}`));
      box.append(row);
      box.append(proofLine(t.proof));
    }
    if (t.newErrors?.length) box.append(el('pre', 'appr-pre', t.newErrors.join('\n')));
    if (t.url) box.append(el('div', 'muted', `${t.url} · khách vãng lai, Chrome riêng không đăng nhập · code chạy sau khi trang tải xong`));
    if (t.state !== 'running' && d.block && t.code !== blockCode(d.block)) box.append(el('div', 'appr-err', 'Lần thử này dùng code khác với code đang có trong DevHub: bấm Thử lại'));
  }
  const row = el('div', 'appr-actions');
  if (t?.state !== 'running') {
    row.append(btn(t ? 'Thử lại' : 'Thử fix', '', () => {
      const dr = trialDrafts.get(it.key) ?? {};
      act(`/${it.key}/trial`, { ...dr, code: currentCode() });
    }));
  }

  // enable in DevHub: only once the commented block is there
  const live = d.live;
  if (d.state === 'written' && (!live || ['failed', 'reverted'].includes(live.state))) {
    const passed = t?.state === 'passed';
    if (passed && t.code === blockCode(d.block)) row.append(btn('Bật code trên store', 'primary', () => act(`/${it.key}/enable`, {})));
    else {
      const sure = armed.has(it.key);
      const b = btn(sure ? 'Bấm lần nữa để bật dù chưa thử đạt' : 'Bật dù chưa thử đạt', sure ? 'danger' : '', () => {
        if (!armed.has(it.key)) {
          armed.add(it.key);
          setTimeout(() => (armed.delete(it.key), renderApprovals(true)), 5000);
          return renderApprovals(true);
        }
        armed.delete(it.key);
        act(`/${it.key}/enable`, { force: true });
      });
      row.append(b);
    }
  }
  if (row.childElementCount) box.append(row);
  if (live?.state) {
    const [cls, label] = LIVE_STATE[live.state] ?? ['muted', live.state];
    box.append(el('div', cls, [label, live.note].filter(Boolean).join(': ')));
    if (live.newErrors?.length) box.append(el('pre', 'appr-pre', live.newErrors.join('\n')));
    if (live.shot) {
      const r = el('div', 'trial-shots');
      r.append(shotFig(it.key, 'live.png', live.at, 'Store thật sau khi bật'));
      box.append(r);
    }
    const v = [live.version != null && `version ${live.version}`, live.previousVersion != null && `restore được version ${live.previousVersion}`].filter(Boolean).join(' · ');
    if (v) box.append(el('div', 'muted', v));
  }
  return box;
}

// What the session could not do (refused tool calls) and the task images the app downloaded for it.
// The staff who worked on the task (lib/office.mjs) and what the reviewer did not confirm.
const STEP_STATE = { waiting: ['muted', 'chờ'], running: ['muted', 'đang làm…'], done: ['appr-ok', 'xong'], skipped: ['muted', 'bỏ qua'], failed: ['appr-err', 'lỗi'] };
const REVIEW_VERDICT = { ok: ['appr-ok', 'Kiểm định: đúng'], fix: ['appr-warn', 'Kiểm định: đã sửa'], wrong: ['appr-err', 'Kiểm định: sai/thiếu căn cứ, cần bạn xem kỹ'], unchecked: ['appr-err', 'Chưa kiểm định được'], fast: ['appr-warn', 'Làn nhanh: câu hỏi đơn giản có tiền lệ, không qua Kiểm định (xem lại căn cứ từng câu trả lời)'] };
const CLAIM_VERDICT = { corrected: 'đã sửa', unsure: 'chưa chắc', wrong: 'sai', ask: 'khách cần chốt' };
const MODULE_NAMES = { qb: 'Volume Pricing', cp: 'Custom Pricing', pl: 'Price Lists', sr: 'Shipping Rate', ef: 'Extra Fee', amo: 'Order Limits', qi: 'Quantity Increments', nt: 'Net Terms', dc: 'Discount Codes', bogo: 'Buy One Get One', tax_display: 'Tax Display', tax_exempt: 'Tax Exempt', act: 'Auto Tags', form: 'Registration Forms', mo: 'Manual Orders', cart_note: 'Orders Custom Fields', mc: 'Multi-currency', public_api: 'Public API' };
// Tái hiện lỗi: same reading as lib/repro.mjs (questions need none)
const REPRO_LABEL = { yes: 'có, đã thấy lỗi', log: 'xác nhận bằng log', no: 'chưa (đã thử, không thấy lỗi)', blocked: 'chưa (không vào được store/admin)', 'not-needed': 'chưa (ghi là không cần)' };
function reproLine(it, a) {
  if (!a || a.type === 'question') return '';
  const r = a.reproduced;
  const state = (typeof r === 'string' ? r : r?.state) ?? null;
  const how = typeof r === 'object' ? r?.how : null;
  const claim = (a.review?.claims ?? []).find((c) => /tái hiện/i.test(String(c?.claim ?? '')));
  const doubt = claim && claim.verdict !== 'confirmed' ? ` · Kiểm định: ${claim.verdict}${claim.fix ? ` (${claim.fix})` : ''}` : '';
  return `${REPRO_LABEL[state] ?? 'chưa (không ghi)'}${how ? ` · ${how}` : ''}${r?.by ? ` · ghi bởi ${r.by}` : ''}${doubt}`;
}

// Dev store: what the specialist tried there (devStoreChecks), or why it could not
function devStoreLine(it, a) {
  const checks = Array.isArray(a?.devStoreChecks) ? a.devStoreChecks.filter((c) => c && (c.question || c.result)) : [];
  const e = it.devStore;
  if (!checks.length) return e && !e.ok ? `không dùng được: ${(e.problems ?? []).join('; ')}` : '';
  const env = e?.commit ? ` (commit ${e.commit}${e.dirty ? `, ${e.dirty} file sửa dở` : ''})` : '';
  return checks.map((c) => `${c.question ?? ''}${c.result ? ` → ${c.result}` : ''}${c.restored === false ? ' · CHƯA dọn dev store' : ''}`).join('\n') + env;
}

function shopProfileLine(p) {
  if (p.error) return `không đọc được (${p.error})`;
  const s = p.solution;
  return [p.password ? 'có password' : 'công khai', s?.guestNoConfig ? 'Solution bật (khách vãng lai không có cấu hình)' : s ? `Solution v${s.version ?? '?'} · gói ${s.plan ?? '?'}` : 'không thấy Solution',
    s?.on ? `bật: ${s.on.map((c) => MODULE_NAMES[c] ?? c).join(', ')}` : '', p.theme ? `theme ${p.theme.name}` : '',
    p.accounts === 'new' ? 'tài khoản kiểu mới' : p.accounts === 'classic' ? 'tài khoản classic' : '', p.lock ? 'có Lock' : ''].filter(Boolean).join(' · ');
}

// Báo sớm: the storefront has a password and the task/Crisp gives none → type it while the analysis runs (kept in memory,
// sent to the specialist when it asks)
function earlyPasswordControl(it) {
  const a = it.accessEarly;
  if (!a || a.given) return null;
  const wrap = el('div', 'unlock-row');
  if (a.received) {
    wrap.append(el('span', 'muted', `Đã nhận password ${a.store ?? ''}: gửi cho chuyên gia khi cần (app không lưu)`));
    return wrap;
  }
  wrap.append(el('span', 'appr-warn', `Storefront ${a.store ?? ''} đang đặt password, task/Crisp chưa thấy password`));
  const inp = el('input', 'unlock-pw');
  inp.type = 'password';
  inp.autocomplete = 'off';
  inp.placeholder = 'Password storefront';
  inp.dataset.keep = `pw-early-${it.key}`;
  inp.value = pwDrafts.get(it.key) ?? '';
  inp.addEventListener('input', () => pwDrafts.set(it.key, inp.value));
  const go = () => {
    const v = inp.value.trim();
    if (!v) return inp.focus();
    pwDrafts.delete(it.key);
    act(`/${it.key}/password`, { password: v });
  };
  inp.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  wrap.append(inp, btn('Gửi sớm', 'primary', go));
  return wrap;
}

function officeBlock(it) {
  const box = el('div', 'appr-block appr-office');
  box.append(el('div', 'appr-block-head', 'Kiểm định'));
  if (it.shopProfile) box.append(el('div', 'appr-muted', `Hồ sơ store ${it.shopProfile.domain ?? ''}: ${shopProfileLine(it.shopProfile)}`));
  // each step's time and cost: sub-tab "Phòng ban" of the row
  const r = it.analysis?.review;
  if (r) {
    const [cls, label] = REVIEW_VERDICT[r.verdict] ?? ['muted', r.verdict];
    box.append(el('div', cls, label + (r.changed?.length ? ` (${r.changed.join(', ')})` : '')));
    // customer decisions first (questions for CS), then what is not right / not sure
    const order = { ask: 0, wrong: 1, unsure: 2, corrected: 3 };
    const bad = (r.claims ?? []).filter((c) => c.verdict !== 'confirmed').sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9));
    const n = (v) => (r.claims ?? []).filter((c) => c.verdict === v).length;
    if (r.claims?.length) box.append(el('div', 'muted', [`${n('confirmed')}/${r.claims.length} khẳng định đúng`, n('corrected') && `${n('corrected')} đã sửa`, n('ask') && `${n('ask')} khách cần chốt`, n('unsure') && `${n('unsure')} chưa chắc`, n('wrong') && `${n('wrong')} sai`].filter(Boolean).join(' · ')));
    if (bad.length) {
      const ul = el('ul', 'office-claims');
      for (const c of bad) {
        const li = el('li', '', `[${CLAIM_VERDICT[c.verdict] ?? c.verdict}] ${c.claim}`);
        if (c.fix) li.append(el('div', 'muted', `→ ${c.fix}`));
        if (c.evidence) li.append(el('div', 'qa-ev', `Căn cứ: ${c.evidence}`));
        ul.append(li);
      }
      box.append(ul);
    }
  }
  for (const pb of it.analysis?.playbooksUsed ?? []) {
    const st = it.analysis?.playbook?.id === pb.id ? it.analysis.playbook : null;
    const steps = st?.steps ?? [];
    const done = steps.filter((x) => x.done === true).length;
    const na = steps.filter((x) => x.done === 'n/a').length;
    const skipped = steps.filter((x) => x.done === false);
    box.append(el('div', 'appr-muted', `Quy trình: ${pb.title}${st ? ` · ${st.fits === false ? 'chuyên gia thấy KHÔNG khớp' : `làm ${done}/${pb.checks} bước${na ? `, ${na} không áp dụng` : ''}`}` : ' · chuyên gia chưa báo các bước'}`));
    if (skipped.length) box.append(el('div', 'muted', `Bỏ qua: ${skipped.map((x) => `bước ${x.n}${x.result ? ` (${x.result})` : ''}`).join('; ')}`));
  }
  const fc = it.analysis?.factCheck;
  if (fc && (fc.removed?.length || fc.softened?.length)) {
    const ul = el('ul', 'office-claims');
    for (const x of fc.removed ?? []) ul.append(el('li', '', `[soát: bỏ] ${x.text}${x.why ? ` (${x.why})` : ''}`));
    for (const x of fc.softened ?? []) ul.append(el('li', '', `[soát: sửa] ${x.from} → ${x.to}`));
    box.append(el('div', 'muted', 'Soát comment cuối: câu thiếu căn cứ'), ul);
  }
  const intake = it.analysis?.intake;
  if (intake) box.append(el('div', 'appr-muted', `Lễ tân: ${intake.type ?? '?'} · ${(intake.apps ?? []).join(' + ') || it.app}${intake.crossApp ? ` · liên app (${intake.crossWhy ?? ''})` : ''}${intake.summary ? ` · ${intake.summary}` : ''}`));
  for (const c of it.analysis?.consults ?? []) {
    const q = el('div', 'office-consult');
    q.append(el('div', '', `Hỏi chuyên gia ${c.app}: ${c.question}`), el('div', 'muted', `→ (${c.confidence ?? '?'}) ${c.answer}`));
    if (c.evidence) q.append(el('div', 'qa-ev', `Căn cứ: ${c.evidence}`));
    box.append(q);
  }
  for (const e of it.escalations ?? []) {
    box.append(el('div', 'appr-warn', `Cần bạn quyết · ${ESC_KIND[e.kind] ?? e.kind}: ${e.text}`));
    if (e.kind === 'needs-access') box.append(unlockControl(it, 'card'));
  }
  const said = box.childElementCount > 1; // more than the head
  if (it.caseDir) box.append(el('div', 'appr-muted', `Hồ sơ: ${it.caseDir}`));
  return said ? box : null;
}

function denialsBlock(denials, images, prefetch) {
  const n = denials?.length ?? 0;
  if (!n && !images && !prefetch) return null;
  const box = el('div', 'appr-probe');
  if (prefetch) box.append(el('div', 'appr-muted', `Đã đọc sẵn cho Claude: task, ${prefetch.comments ?? '?'} comment${prefetch.crisp != null ? `, ${prefetch.crisp} tin Crisp` : ''}`));
  if (images) box.append(el('div', images.failed ? 'appr-warn' : 'appr-muted',
    images.saved || images.failed ? `Ảnh task: đã tải ${images.saved}${images.failed ? `, lỗi ${images.failed}` : ''}` : 'Ảnh task: không có'));
  if (n) {
    const d = el('details', 'appr-denials');
    d.append(el('summary', 'appr-warn', `⚠ ${n} thao tác bị chặn: kết quả có thể thiếu bằng chứng`));
    for (const x of denials) d.append(el('div', 'appr-muted mono', `${x.tool}: ${x.input}`));
    box.append(d);
  }
  return box;
}

// Ask Claude again in the same analysis session (read only); a changed conclusion updates the card above.
function chatBlock(it) {
  const box = el('div', 'appr-block appr-chat');
  box.append(el('div', 'appr-block-head', 'Hỏi lại Claude về kết quả này'));
  for (const m of it.chat ?? []) {
    const row = el('div', `chat-msg chat-${m.role}`);
    row.append(el('div', 'chat-who', m.role === 'user' ? `Bạn · ${clock(m.at)}` : m.role === 'error' ? `Lỗi · ${clock(m.at)}` : `Claude · ${clock(m.at)}${m.costUsd ? ` · $${Number(m.costUsd).toFixed(2)}` : ''}`));
    row.append(el('div', 'chat-text', m.text || '(trống)'));
    if (m.updated?.length) row.append(el('div', 'appr-ok', `Đã cập nhật: ${m.updated.map((f) => CHAT_FIELDS[f] ?? f).join(', ')}`));
    const dn = denialsBlock(m.denials);
    if (dn) row.append(dn);
    box.append(row);
  }
  if (it.asking) {
    const row = el('div', 'appr-actions');
    row.append(el('span', 'muted', 'Claude đang kiểm tra lại…'), btn('Dừng', '', () => act(`/${it.key}/askstop`)));
    box.append(row);
    return box;
  }
  const ta = el('textarea', 'appr-text');
  ta.rows = 2;
  ta.dataset.keep = 'chat';
  ta.placeholder = 'VD: Kiểm tra lại xem store có bật app embed không? / Solution này có ảnh hưởng tới Quick Order không? (Ctrl+Enter để gửi)';
  ta.value = chatDrafts.get(it.key) ?? '';
  const send = () => {
    if (!ta.value.trim()) return;
    chatDrafts.delete(it.key);
    act(`/${it.key}/ask`, { text: ta.value });
  };
  ta.addEventListener('input', () => chatDrafts.set(it.key, ta.value));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
  });
  const row = el('div', 'appr-actions');
  row.append(btn('Gửi', 'primary', send), el('span', 'muted', 'Cùng phiên phân tích, chỉ đọc. Kết luận thay đổi thì thẻ này tự cập nhật (comment/code chưa gửi).'));
  box.append(ta, row);
  return box;
}

// Everything that waits for you, in one list: approvals, errors, and what the office escalated (lib/office.mjs).
const ESC_KIND = { store: 'Kiểm store', 'needs-access': 'Mở store', budget: 'Ngân sách', 'cross-app': 'Liên app', review: 'Kiểm định', 'needs-info': 'Thiếu thông tin', failed: 'Lỗi' };
function decisions(active) {
  const out = [];
  for (const it of active) {
    const why = [];
    if (it.state === 'pending') why.push(['Duyệt', 'chạy phân tích', 'approve']);
    else if (it.state === 'failed') why.push(['Lỗi', it.error ?? 'phân tích lỗi', 'retry']);
    else if (it.state === 'review') {
      if (it.comment?.state === 'failed') why.push(['Lỗi', `gửi comment: ${it.comment.error ?? ''}`, 'comment']);
      else if (it.comment?.state === 'held') why.push(['Xem', it.comment.reason ?? 'comment chưa đăng', 'comment']);
      else if (comboPending(it) && it.comment?.state !== 'held') why.push(['Duyệt', 'thêm code DevHub + comment', 'deploy']);
      else if (!['posted', 'posting', 'waiting'].includes(it.comment?.state)) why.push(['Duyệt', 'solution và comment', 'comment']);
      if (it.devhub?.state === 'written' && it.devhub.mode !== 'live' && (!it.devhub.live || ['failed', 'reverted'].includes(it.devhub.live.state))) why.push(['Duyệt', 'bật code DevHub (đang comment)', 'enable']);
      if (it.analysis?.devhub?.code && (!it.devhub || ['proposed', 'failed', 'skipped'].includes(it.devhub.state)) && ['posted', 'held'].includes(it.comment?.state)) why.push(['Duyệt', 'thêm code DevHub (chạy luôn)', 'deploy']);
      if (it.devhub?.mode === 'live' && ['live-unverified', 'live-unchecked', 'unknown'].includes(it.devhub.state)) why.push(['Xem', `code DevHub: ${DEPLOY_STATE[it.devhub.state][1].toLowerCase()}`, 'restore']);
      for (const e of it.escalations ?? []) why.push([ESC_KIND[e.kind] ?? e.kind, e.text, e.kind === 'needs-access' ? 'unlock' : undefined]);
    }
    if (why.length) out.push({ it, why });
  }
  return out;
}
function renderDecisions(active) {
  const box = $('#appr-decide');
  if (!box) return; // the list is Task của tôi now (column "Cần bạn", the "chờ bạn" count)
  const list = decisions(active);
  box.hidden = !list.length;
  if (!list.length) return box.replaceChildren();
  box.replaceChildren(el('div', 'appr-block-head', `Cần bạn quyết (${list.length})`));
  for (const { it, why } of list) {
    const row = el('button', 'decide-row');
    row.type = 'button';
    row.addEventListener('click', () => openTask(it.key));
    row.append(el('span', 'decide-key', it.key), el('span', 'decide-title', it.title ?? ''));
    const chips = el('span', 'decide-why');
    for (const [k, t] of why) {
      const c = el('span', `decide-chip${k === 'Duyệt' ? '' : ' warn'}`, k);
      c.title = t;
      chips.append(c, el('span', 'decide-text', t));
    }
    row.append(chips);
    box.append(row);
  }
}

// the approval cards live in the rows of Task của tôi: built here once per change of the task (what you typed is kept)
function apprNode(it, force = false) {
  const sig = JSON.stringify(it);
  let c = cardCache.get(it.key);
  if (force || !c || c.sig !== sig) {
    const wasOpen = c?.node.querySelector('details.appr-report')?.open;
    const focused = c?.node.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
    c = { sig, node: approvalCard(it) };
    const rep = c.node.querySelector('details.appr-report');
    if (rep && wasOpen !== undefined) rep.open = wasOpen;
    if (focused) queueMicrotask(() => c.node.querySelector(`[data-keep="${focused}"]`)?.focus());
    cardCache.set(it.key, c);
  }
  return c.node;
}
function renderApprovals(force = false) {
  const active = localPipeline().filter(ACTIVE);
  renderDecisions(active);
  for (const it of active) apprNode(it, force);
  for (const k of cardCache.keys()) if (!active.some((i) => i.key === k)) cardCache.delete(k);
  renderPool();
}

// ---------- toasts: a task newly assigned to you ----------
let openToasts = 0;
function updateTitle(waiting = allSessions().filter((s) => s.status === 'waiting').length) {
  document.title = (openToasts ? '(Task mới) ' : '') + (waiting ? `(${waiting}) ` : '') + 'Phòng Support';
}

function chime() {
  try {
    const ac = new AudioContext();
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.15, ac.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.6);
    o.connect(g).connect(ac.destination);
    o.start();
    o.stop(ac.currentTime + 0.6);
  } catch {
    // the browser may block sound until the page has been clicked once
  }
}

function showToast(item, src) {
  const box = el('div', 'toast');
  box.setAttribute('role', 'status');
  const head = el('div', 'toast-head');
  const close = el('button', 'toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Đóng');
  head.append(el('b', '', item.title), item.task ? taskLink(item.task) : '', close);
  box.append(head);
  const [title, ...meta] = String(item.detail || '').split(' · ');
  if (title) box.append(el('div', 'toast-title', title));
  const extra = [item.app && item.app !== 'Khác' ? `B2B ${item.app}` : '', ...meta].filter(Boolean).join(' · ');
  if (extra) box.append(el('div', 'toast-meta', extra));
  const actions = el('div', 'toast-actions');
  if (item.task) {
    const open = taskLink(item.task, 'primary');
    open.textContent = 'Mở trên BOSS';
    actions.append(open);
  }
  const queued = localPipeline().find((i) => i.key === item.task);
  if (item.type === 'assigned' && queued && ['queued', 'analyzing'].includes(queued.state) && src === sources.get('')) {
    box.append(el('div', 'toast-meta', 'Đang tự chạy /analyze-boss-task'));
  }
  if (item.type === 'assigned' && queued?.state === 'pending' && src === sources.get('')) {
    actions.prepend(btn('Duyệt phân tích', 'primary', () => {
      act(`/${item.task}/approve`);
      dismiss();
    }));
  }
  if (item.type === 'review') {
    actions.prepend(btn('Xem solution', 'primary', () => {
      openTask(item.task);
      dismiss();
    }));
  }
  const later = el('button', '', 'Để sau');
  later.type = 'button';
  actions.append(later);
  box.append(actions);
  function dismiss() {
    box.remove();
    openToasts = Math.max(0, openToasts - 1);
    updateTitle();
  }
  close.addEventListener('click', dismiss);
  later.addEventListener('click', dismiss);
  actions.querySelector('a')?.addEventListener('click', dismiss);
  $('#toasts').prepend(box);
  openToasts += 1;
  updateTitle();
  chime();
}

// ---------- notifications ----------
function notify(item, src) {
  if (!ui.notify || item.level !== 'attention' || !('Notification' in window)) return;
  if (item.kind === 'boss' && src !== bossSource()) return;
  const who = item.kind === 'claude' ? `${item.session?.project ?? 'Claude'}${multi() ? ' · ' + src.machine : ''}` : 'BOSS';
  const n = new Notification(`${who}: ${item.title}`, { body: [item.task, item.detail].filter(Boolean).join(' · '), tag: `so-${src.origin}-${item.id}`, requireInteraction: item.type === 'assigned' });
  n.onclick = () => window.focus();
}

const NOTIFY_KEY = 'support-office:notify';
function setNotify(on) {
  ui.notify = on;
  $('#btn-notify').textContent = on ? 'Tắt thông báo' : 'Bật thông báo';
  try {
    localStorage.setItem(NOTIFY_KEY, on ? '1' : '0');
  } catch {
    // private window: the choice lasts until the page is closed
  }
}
$('#btn-notify').addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  setNotify(ui.notify ? false : (await Notification.requestPermission()) === 'granted');
});
try {
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) === '1') setNotify(true);
} catch {
  // storage unavailable: notifications start off
}

// ---------- controls ----------
// Auto-analysis of new tasks assigned to you (this machine's server only)
let autoOn = null;
function renderAutoLessons(s) {
  if (typeof s?.autoLessons !== 'boolean') return;
  const b = $('#btn-lessons');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(s.autoLessons));
  b.textContent = `Tự duyệt bài học: ${s.autoLessons ? 'Bật' : 'Tắt'}`;
}
$('#btn-lessons').addEventListener('click', async () => {
  const b = $('#btn-lessons');
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoLessons: !serverSettings.autoLessons }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
function renderPilot(s) {
  if (typeof s?.autoComment !== 'boolean') return;
  const on = s.autoComment || s.autoDevhub;
  const b = $('#btn-pilot');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(on));
  b.textContent = `Tự làm: ${on ? [s.autoComment && 'comment', s.autoDevhub && 'DevHub'].filter(Boolean).join(' + ') : 'Tắt'}`;
}
$('#btn-pilot').addEventListener('click', async () => {
  const b = $('#btn-pilot');
  const on = !(serverSettings.autoComment || serverSettings.autoDevhub);
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoComment: on, autoDevhub: on }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
function renderAutoHandoff(s) {
  if (typeof s?.autoHandoff !== 'boolean') return;
  const b = $('#btn-handoff');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(s.autoHandoff));
  b.textContent = `Sau comment: log time: ${s.autoHandoff ? 'Bật' : 'Tắt'}`;
}
$('#btn-handoff').addEventListener('click', async () => {
  const b = $('#btn-handoff');
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoHandoff: !serverSettings.autoHandoff }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
function renderReference(s) {
  if (typeof s?.autoReference !== 'boolean') return;
  const b = $('#btn-reference');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(s.autoReference));
  b.textContent = `Comment tham khảo: ${s.autoReference ? 'Bật' : 'Tắt'}`;
}
$('#btn-reference').addEventListener('click', async () => {
  const b = $('#btn-reference');
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoReference: !serverSettings.autoReference }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
function renderDevStore(s) {
  if (typeof s?.devStore !== 'boolean') return;
  const b = $('#btn-devstore');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(s.devStore));
  b.textContent = `Dev store: ${s.devStore ? 'Bật' : 'Tắt'}`;
}
$('#btn-devstore').addEventListener('click', async () => {
  const b = $('#btn-devstore');
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ devStore: !serverSettings.devStore }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
let budget = null; // {dailyUsd, spentUsd}: what the app's Claude runs cost today, and the limit for tasks started on their own
function renderAuto(s) {
  if (s && typeof s === 'object') serverSettings = s;
  renderAutoLessons(s);
  renderAutoHandoff(s);
  renderDevStore(s);
  renderReference(s);
  renderPilot(s);
  renderLearn(true);
  if (typeof s?.autoAnalyze !== 'boolean') return;
  autoOn = s.autoAnalyze;
  if (DEMO) {
    demoAuto ??= autoOn; // the demo starts like the server, then has its own switch
    return renderDemoAuto();
  }
  const b = $('#btn-auto');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(autoOn));
  const lim = budget?.dailyUsd;
  b.textContent = `Tự động phân tích: ${autoOn ? 'Bật' : 'Tắt'}${autoOn && lim ? ` · $${(budget.spentUsd ?? 0).toFixed(2)}/$${lim}` : ''}`;
  b.title = lim ? `Task mới tự chạy phân tích, lần lượt từng task, task ưu tiên cao / sắp hết hạn trước. Hôm nay app đã dùng $${(budget.spentUsd ?? 0).toFixed(2)} (mọi lần phân tích và chat bắt đầu hôm nay). Quá $${lim} thì task mới chờ tới ngày mai; bạn bấm Duyệt thì vẫn chạy ngay.` : '';
}
function renderDemoAuto() {
  const b = $('#btn-auto');
  b.hidden = false;
  b.disabled = false;
  b.setAttribute('aria-pressed', String(demoAuto));
  b.textContent = `Tự động phân tích (demo): ${demoAuto ? 'Bật' : 'Tắt'}`;
  b.title = 'Chế độ demo: chỉ bật/tắt cho task demo trong tab này, không đổi cài đặt thật của server. Bật: task demo tự chạy phân tích; tắt: chờ bạn bấm Duyệt.';
}
$('#btn-auto').addEventListener('click', async () => {
  if (DEMO) {
    demoAuto = !demoAuto;
    renderDemoAuto();
    return renderApprovals(true);
  }
  if (autoOn === null) return;
  const b = $('#btn-auto');
  b.disabled = true;
  try {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoAnalyze: !autoOn }) });
    if (!r.ok) throw new Error(await r.text() || `Lỗi ${r.status}`);
    renderAuto(await r.json());
  } catch (e) {
    b.disabled = false;
    alertLine(e.message);
  }
});
$('#btn-poll').addEventListener('click', () => {
  for (const src of sources.values()) fetch(`${src.origin}/api/poll`, { method: 'POST' }).catch(() => {});
});
$('#q').addEventListener('input', (e) => {
  ui.q = e.target.value;
  renderDesks();
});
for (const b of document.querySelectorAll('#feed-filter button')) {
  b.addEventListener('click', () => {
    ui.feedFilter = b.dataset.feed;
    for (const x of document.querySelectorAll('#feed-filter button')) x.setAttribute('aria-pressed', String(x === b));
    renderFeed();
  });
}
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    ui.view = b.dataset.view;
    for (const x of document.querySelectorAll('.tabs button')) {
      x.setAttribute('aria-pressed', String(x === b));
      x.setAttribute('aria-selected', String(x === b));
    }
    $('#view-office').hidden = ui.view !== 'office';
    $('#view-list').hidden = ui.view !== 'list';
    $('#view-feed').hidden = ui.view !== 'feed';
    $('#view-learn').hidden = ui.view !== 'learn';
    $('#view-report').hidden = ui.view !== 'report';
    $('#view-accuracy').hidden = ui.view !== 'accuracy';
    if (ui.view === 'report') loadReport();
    if (ui.view === 'accuracy') renderAccuracy();
    if (ui.view === 'learn') loadPlaybooks();
    $('#view-pool').hidden = ui.view !== 'pool';
    showPopover(null);
  });
}
// ---- Báo cáo cuối ngày (lib/report.mjs): today live, saved days (17:30 Mon–Fri) from data/reports ----
async function loadReport() {
  const sel = $('#report-day');
  try {
    const list = await (await fetch('/api/reports')).json();
    const days = [list.today, ...list.saved.filter((d) => d !== list.today)];
    const keep = sel.value || list.today;
    sel.replaceChildren(...days.map((d) => {
      const o = el('option', '', d === list.today ? `Hôm nay (${d})` : d);
      o.value = d;
      return o;
    }));
    sel.value = days.includes(keep) ? keep : list.today;
    renderReport(await (await fetch(`/api/report?day=${sel.value}`)).json());
  } catch (e) {
    $('#report-note').textContent = `Không tải được báo cáo: ${e.message}`;
  }
}
$('#report-day').addEventListener('change', loadReport);
setInterval(() => ui.view === 'report' && loadReport(), 120000);
const REPORT_LEVEL = { bad: 'appr-err', wait: 'appr-warn', soon: 'appr-warn', muted: 'muted', info: '' };
function renderReport(r) {
  const c = r.counts;
  $('#report-note').textContent = `Cập nhật ${new Date(r.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
  const body = $('#report-body');
  const sum = el('div', 'report-sum');
  const tile = (n, label, cls = '') => {
    const t = el('div', `report-tile ${cls}`);
    t.append(el('b', '', String(n)), el('span', 'muted', label));
    return t;
  };
  sum.append(tile(c.analysed, 'task phân tích'), tile(`$${Number(c.spentUsd ?? 0).toFixed(2)}`, c.dailyUsd ? `/ $${c.dailyUsd} hôm nay` : 'đã dùng'),
    tile(c.autoComments, 'app tự đăng'), tile(c.autoDevhub, 'app tự DevHub'), tile(c.mine, 'bạn đăng'),
    tile(c.waiting, 'chờ bạn', c.waiting ? 'warn' : ''), tile(c.cs, 'CS phản hồi'));
  const nodes = [sum];
  for (const s of r.sections) {
    const d = el('details', 'learn-sec');
    d.open = s.rows.length > 0 && !['shadow', 'lessons', 'stale'].includes(s.id);
    d.append(el('summary', '', `${s.title} (${s.rows.length})`));
    if (!s.rows.length) d.append(el('div', 'muted', s.empty));
    for (const x of s.rows) {
      const row = el('div', 'learn-row');
      if (x.key) row.append(taskLink(x.key));
      if (x.app) row.append(el('span', 'tag', x.app));
      if (x.title) row.append(el('span', 'learn-text', x.title));
      row.append(el('span', `learn-text ${REPORT_LEVEL[x.level] ?? ''}`, x.text));
      d.append(row);
    }
    nodes.push(d);
  }
  body.replaceChildren(...nodes);
}
$('#btn-full').addEventListener('click', async () => {
  const wrap = $('#view-office');
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await wrap.requestFullscreen();
  } catch {
    // fullscreen refused (e.g. iframe or phone browser): stay inline
  }
});
document.addEventListener('fullscreenchange', () => {
  $('#btn-full').title = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    showPopover(null);
    office.deselect();
  }
});

// ---------- live connections ----------
function connect(origin, machine) {
  const src = { origin, machine, connected: false, boss: null, sessions: new Map(), feed: [], pipeline: [] };
  sources.set(origin, src);
  const es = new EventSource(`${origin}/events`);
  es.onopen = () => {
    src.connected = true;
    renderHeader();
  };
  es.onerror = () => {
    src.connected = false;
    renderHeader();
  };
  es.addEventListener('snapshot', (e) => {
    const d = JSON.parse(e.data);
    src.machine = d.machine ?? src.machine;
    src.boss = d.boss;
    src.sessions = new Map(d.sessions.map((s) => [s.id, s]));
    src.feed = d.feed;
    src.pipeline = d.pipeline ?? [];
    src.learn = d.learn ?? null;
    src.taskinfo = d.taskinfo ?? {};
    src.follow = d.follow ?? {};
    src.accuracy = d.accuracy ?? null;
    renderAccuracy();
    if (origin === '') {
      budget = d.budget ?? null;
      renderAuto(d.settings);
      renderUsage(d.usage);
    }
    renderAll();
  });
  if (origin === '') es.addEventListener('usage', (e) => renderUsage(JSON.parse(e.data)));
  es.addEventListener('boss', (e) => {
    src.boss = JSON.parse(e.data);
    renderHeader();
    renderDesks();
    renderMine();
    renderAssigned();
    renderOffice();
    renderPool();
  });
  es.addEventListener('pipeline', (e) => {
    src.pipeline = JSON.parse(e.data);
    if (origin === '') {
      renderApprovals();
      renderAssigned();
      renderOffice();
      renderPool();
    }
  });
  if (origin === '') es.addEventListener('settings', (e) => renderAuto(JSON.parse(e.data)));
  if (origin === '') es.addEventListener('budget', (e) => {
    budget = JSON.parse(e.data);
    renderAuto(serverSettings);
  });
  if (origin === '') es.addEventListener('accuracy', (e) => {
    src.accuracy = JSON.parse(e.data);
    renderAccuracy();
  });
  if (origin === '') es.addEventListener('follow', (e) => {
    src.follow = JSON.parse(e.data);
    renderPool();
  });
  if (origin === '') es.addEventListener('taskinfo', (e) => {
    src.taskinfo = JSON.parse(e.data);
    renderPool();
  });
  es.addEventListener('learn', (e) => {
    src.learn = JSON.parse(e.data);
    if (origin === '') renderLearn();
  });
  es.addEventListener('session', (e) => {
    const s = JSON.parse(e.data);
    if (s.removed) src.sessions.delete(s.id);
    else src.sessions.set(s.id, s);
    renderSessions();
    renderDesks();
    renderOffice();
  });
  es.addEventListener('feed', (e) => {
    const item = JSON.parse(e.data);
    src.feed.push(item);
    if (src.feed.length > 300) src.feed.shift();
    renderFeed();
    if (item.type === 'assigned' && src === bossSource()) showToast(item, src);
    if (item.type === 'review' && src === sources.get('')) showToast(item, src);
    notify(item, src);
  });
}

async function start() {
  let cfg = { machine: 'Máy này', peers: [] };
  try {
    cfg = await (await fetch('/api/config')).json();
  } catch {
    // older server: no peers
  }
  canAssign = cfg.canAssign === true;
  connect('', cfg.machine);
  for (const p of cfg.peers) if (p !== location.origin) connect(p, new URL(p).hostname.split('.')[0]);
}

start();
const tick = () => ($('#clock').textContent = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }));
tick();
setInterval(() => {
  tick();
  renderSessions();
}, 30000);
