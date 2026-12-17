import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBossClient } from './lib/boss.mjs';
import { createAssigner } from './lib/assign.mjs';
import { createUsage } from './lib/usage.mjs';
import { createBus } from './lib/bus.mjs';
import { createClaudeRunner, LOGS } from './lib/claude.mjs';
import { createLoginCheck } from './lib/logins.mjs';
import { createPipeline } from './lib/pipeline.mjs';
import { createLearning } from './lib/learn.mjs';
import { createTeamCases } from './lib/teamcases.mjs';
import { createModuleMap, createPacks } from './lib/knowledge.mjs';
import { richText } from './lib/taskdata.mjs';
import { createPoller } from './lib/poller.mjs';
import { createHistory, actionsFor, caseLog } from './lib/history.mjs';
import { createTaskInfo } from './lib/taskinfo.mjs';
import { linkEvidence, listTasks, readTimeline, summaryMd, writeSummary } from './lib/taskdir.mjs';
import { createFollow, CLOSED } from './lib/follow.mjs';
import { shadowDecision, estimateMinutes, TYPES as TASK_TYPES } from './lib/shadow.mjs';
import { createAccuracy } from './lib/accuracy.mjs';
import { similarity, editLevel } from './lib/learn.mjs';
import { createSessions } from './lib/sessions.mjs';
import { dailyReport, localDay } from './lib/report.mjs';
import { createPlaybooks } from './lib/playbooks.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 4317;
const MAX_HOOK_BODY = 10 * 1024 * 1024;
const list = (v) => (v || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
const MACHINE = process.env.MACHINE_NAME || hostname();
// Other machines' Support Office URLs (e.g. Tailscale serve); the page connects to each of them.
const PEERS = list(process.env.PEERS);
// Origins allowed to read this server's state from the browser: this app on localhost and on the other machines.
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, ...PEERS, ...list(process.env.ALLOWED_ORIGINS)]);

const cors = (req) => {
  const origin = req.headers.origin;
  return origin && ALLOWED_ORIGINS.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
};
// Hook events must come from this machine, never through a proxy such as tailscale serve.
const viaProxy = (req) => Boolean(req.headers['x-forwarded-for'] || req.headers['tailscale-user-login']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const bus = createBus();
const client = process.env.BOSS_TOKEN
  ? createBossClient({ url: process.env.BOSS_MCP_URL || 'https://boss.bss-b2b.solutions/mcp', token: process.env.BOSS_TOKEN })
  : null;
const pipelineOn = process.env.PIPELINE !== '0';
const runner = createClaudeRunner({
  bin: process.env.CLAUDE_BIN || 'claude',
  cwd: process.env.CLAUDE_CWD || join(ROOT, '..'),
  model: process.env.CLAUDE_MODEL || 'opus',
  timeoutMs: (Number(process.env.ANALYZE_TIMEOUT_MIN) || 30) * 60000,
});
// learning from finished tasks: feedback, lessons (you approve), cases
let autoLessons = false; // data/settings.json; switched from the page
// Tự làm (25/11/2026): the app posts a comment 60 min after the analysis unless you stop it, and adds DevHub code by
// itself when the trial on the real store passed (lib/shadow.mjs autoPlan). Header switch = emergency stop (data/settings.json)
let autoComment = false;
let autoDevhub = false;
// Comment tham khảo (09/12/2026): the app posts its analysis marked "bản tham khảo do AI"; compared with your answer when the task is Resolved (lib/accuracy.mjs)
let autoReference = false;
// Kiểm chứng trên dev store (08/12/2026): off by default; the analysis may write only to dev-bac-dv-store (lib/devstore.mjs)
let devStore = false;
let autoHandoff = true; // after the app posts a comment: worklog 30–60 min (data/settings.json)
// and status → CS Review: off since 26/11/2026 (you move the status yourself); POST {autoStatus:true} turns it back on
let autoStatus = false;
const learn = createLearning({
  autoApprove: () => autoLessons,
  dir: join(ROOT, 'data'),
  runner,
  client,
  lessonModel: process.env.LESSON_MODEL || 'sonnet',
  onChange: (st) => bus.broadcast('learn', st),
});
// the team's Resolved tasks with the TS answer: closest precedents go into every analysis; synced every 6 h
const moduleMap = createModuleMap();
const packs = createPacks();
const teamCases = createTeamCases({ dir: join(ROOT, 'data'), client, log: (m) => console.log(m) });
// one folder per task (data/tasks/<KEY>/, lib/taskdir.mjs): case.md, input.md, report.md, analysis.json, timeline.jsonl
const TASKS = join(ROOT, 'data', 'tasks');
const playbooks = createPlaybooks({ dir: join(ROOT, 'data') });
// Báo cáo cuối ngày (lib/report.mjs): today is built live; at REPORT_AT (default 17:30, Mon–Fri) it is saved to
// data/reports/<day>.md + .json and announced in the office log
const REPORTS = join(ROOT, 'data', 'reports');
const REPORT_AT = /^\d{1,2}:\d{2}$/.test(process.env.REPORT_AT ?? '') ? process.env.REPORT_AT : '17:30';
const LOGS_DIR = process.env.AUTOFIX_LOGS_DIR || LOGS;
// "Task của tôi": status/priority changes of your tasks and their moves in the office (each task's timeline.jsonl)
const history = createHistory({ dir: TASKS, onWrite: (keys) => touchCase(keys) });
const pipeline = createPipeline({
  statePath: join(ROOT, 'data', 'pipeline.json'),
  bus,
  client,
  runner,
  hooks: {
    finished: (it, o) => learn.finished(it, o),
    reopened: (key) => learn.reopened(key),
    context: (it, o = {}) => learn.context(it, o)
      + teamCases.context({ title: it.title, text: richText(o.text ?? ''), app: it.app, exclude: [it.key] })
      + moduleMap.note({ app: it.app, title: it.title }),
  },
  // several staff per task (Thủ thư → Chuyên gia → Kiểm định → Biên tập), one folder per task in data/tasks; OFFICE=0 = one session as before
  office: process.env.OFFICE === '0' ? null : { devStore: () => devStore, checkLogins: process.env.SKIP_LOGIN_CHECK === '1' ? null : createLoginCheck(), sources: { teamCases, learn, packs, moduleMap, playbooks }, caseRoot: TASKS, budgetUsd: Number(process.env.OFFICE_BUDGET_USD) || 6 },
  onChange: (items) => {
    bus.broadcast('pipeline', items);
    bus.broadcast('budget', pipeline.budget());
    history.track(items).catch((err) => console.log(`history: ${err.message}`));
    wantInfo();
    // case.md of the tasks that changed (live tool updates come many times a minute: written at most every few seconds)
    touchCase(items.filter((it) => !it.demo && itemSeen.get(it.key) !== it.updatedAt).map((it) => (itemSeen.set(it.key, it.updatedAt), it.key)));
  },
  autoAnalyze: process.env.AUTO_ANALYZE !== '0',
  dailyBudgetUsd: Number(process.env.DAILY_BUDGET_USD) || 30, // tự phân tích stops for the day past this (settings: dailyBudgetUsd)
  logsDir: process.env.AUTOFIX_LOGS_DIR || LOGS,
  chromeBin: process.env.CHROME_BIN || 'google-chrome',
  handoff: { enabled: () => autoHandoff, status: () => autoStatus, minMinutes: 30, maxMinutes: 60 },
  autopilot: { reference: () => autoReference, referenceDelayMs: (Number(process.env.AUTO_REFERENCE_DELAY_MIN) || 10) * 60000, maxReference: 15, comment: () => autoComment, devhub: () => autoDevhub, delayMs: (Number(process.env.AUTO_COMMENT_DELAY_MIN) || 60) * 60000, maxComments: 5, maxDevhub: 2, recheckMs: 24 * 3600000 },
  devhubApps: (process.env.DEVHUB_APPS ?? 'Lock').split(',').map((x) => x.trim()).filter(Boolean),
});
// Độ chính xác: reference comments the app posted vs what you wrote when the task is Resolved (data/accuracy.json)
const accuracy = createAccuracy({
  client, runner, path: join(ROOT, 'data', 'accuracy.json'), labels: TASK_TYPES,
  items: () => pipeline.list(),
  onChange: (v) => bus.broadcast('accuracy', v),
});
const assigner = createAssigner({ client, userId: process.env.BOSS_USER_ID });
// Task của tôi: customer info, quick links, last time you touched each task (data/taskinfo.json)
const taskInfo = createTaskInfo({
  client,
  path: join(ROOT, 'data', 'taskinfo.json'),
  actionsFile: join(process.env.AUTOFIX_LOGS_DIR || LOGS, 'actions.jsonl'),
  historyEvents: () => history.all(),
  onChange: (v) => {
    bus.broadcast('taskinfo', v);
    touchCase(Object.keys(v));
  },
});
// the tasks the page lists: your pool, the approval queue, yours in another status (last 7 days)
let infoTimer = null;
function wantInfo() {
  clearTimeout(infoTimer);
  infoTimer = setTimeout(() => {
    const b = poller.boss;
    const list = new Map();
    for (const t of [...(b.pool ?? []), ...(b.assigned ?? [])]) list.set(t.key, { key: t.key, updatedAt: t.updatedAt });
    for (const it of pipeline.list()) if (!['skipped', 'done'].includes(it.state) && !list.has(it.key)) list.set(it.key, { key: it.key, updatedAt: null });
    // handed on and still open (Đã giao CS)
    for (const f of Object.values(follow.view())) if (!f.closedAt && !list.has(f.key)) list.set(f.key, { key: f.key, updatedAt: null });
    taskInfo.want([...list.values()]);
  }, 1500);
}
// "Đã giao CS": tasks you answered, followed until they close (data/follow.json, every 15 min, read-only)
const follow = createFollow({
  client,
  path: join(ROOT, 'data', 'follow.json'),
  actionsFile: join(process.env.AUTOFIX_LOGS_DIR || LOGS, 'actions.jsonl'),
  // yours in another status (CS Review, Research…), and tasks whose comment the app posted
  extraKeys: () => [
    ...(poller.boss.assigned ?? []).filter((t) => !['Todo', 'In Progress', ...CLOSED].includes(t.status)).map((t) => t.key),
    ...pipeline.list().filter((it) => !it.demo && it.comment?.state === 'posted').map((it) => it.key),
  ],
  staleDays: Number(process.env.FOLLOW_STALE_DAYS) || 3,
  onChange: (v) => {
    bus.broadcast('follow', v);
    wantInfo();
    touchCase(Object.keys(v));
  },
  onEvents: async (events) => {
    await history.add(events.map(({ level, title, ...e }) => e)).catch((err) => console.log(`history: ${err.message}`));
    for (const e of events) bus.post({ kind: 'boss', level: e.level ?? 'info', title: e.title ?? 'Task đã giao CS', detail: e.text, task: e.key });
  },
});
const poller = createPoller({
  client,
  bus,
  statePath: join(ROOT, 'data', 'state.json'),
  intervalSec: Number(process.env.BOSS_POLL_SECONDS) || 120,
  worklogDays: Number(process.env.WORKLOG_DAYS) || 30,
  assignee: process.env.BOSS_ASSIGNEE || null,
  assignedIntervalSec: Number(process.env.ASSIGNED_POLL_SECONDS) || 30,
  onUpdate: (boss) => {
    bus.broadcast('boss', boss);
    wantInfo();
  },
  onPoolChange: (changes) => history.add(changes).catch((err) => console.log(`history: ${err.message}`)),
  onNewTodo: (task) => {
    if (pipelineOn) pipeline.offer(task);
  },
});
// ---- case.md: one summary per task, rewritten a few seconds after something about it changed ----
const itemSeen = new Map(); // key → updatedAt last summarized
const dirtyCases = new Set();
let caseTimer = null;
function touchCase(keys) {
  for (const k of keys ?? []) if (/^[A-Z0-9]+-\d+$/.test(k) && !/^SBCB2BBS-900\d$/.test(k)) dirtyCases.add(k);
  if (!dirtyCases.size || caseTimer) return;
  caseTimer = setTimeout(async () => {
    const keys2 = [...dirtyCases];
    dirtyCases.clear();
    for (const k of keys2) await writeCase(k).catch((err) => console.log(`case.md ${k}: ${err.message}`));
    caseTimer = null;
    if (dirtyCases.size) touchCase([]);
  }, 4000);
}
async function writeCase(key) {
  const dir = join(TASKS, key);
  const item = pipeline.get(key) ?? null;
  const b = poller.boss;
  const pool = [...(b.pool ?? []), ...(b.assigned ?? []), ...(b.tasks ?? [])].find((t) => t.key === key) ?? null;
  const fol = follow.view()[key] ?? null;
  const events = await readTimeline(dir);
  if (!item && !events.length && !fol) return; // nothing about this task yet
  await linkEvidence(dir, LOGS_DIR, key);
  const actions = await actionsFor(join(LOGS_DIR, 'actions.jsonl'), key);
  const files = (await readdir(dir).catch(() => [])).filter((f) => f !== 'case.md').sort();
  await writeSummary(dir, summaryMd({ key, item, pool, follow: fol, info: taskInfo.view()[key] ?? null, feedback: learn.get(key) ?? null, events, actions, files }));
}

const sessions = createSessions({ bus, onChange: (s) => bus.broadcast('session', s) });

// Settings switched from the page, kept across restarts (data/settings.json). autoAnalyze: AUTO_ANALYZE is only the default.
const SETTINGS_FILE = join(ROOT, 'data', 'settings.json');
const settings = () => ({ autoAnalyze: pipeline.autoAnalyzeOn(), dailyBudgetUsd: pipeline.budget().dailyUsd, autoComment, autoDevhub, autoReference, autoLessons, autoHandoff, autoStatus, devStore, office: process.env.OFFICE !== '0' });
async function loadSettings() {
  const s = JSON.parse(await readFile(SETTINGS_FILE, 'utf8').catch(() => '{}'));
  if (typeof s.autoAnalyze === 'boolean') pipeline.setAutoAnalyze(s.autoAnalyze);
  if (typeof s.dailyBudgetUsd === 'number' && s.dailyBudgetUsd > 0) pipeline.setDailyBudget(s.dailyBudgetUsd);
  if (typeof s.autoLessons === 'boolean') autoLessons = s.autoLessons;
  if (typeof s.autoHandoff === 'boolean') autoHandoff = s.autoHandoff;
  if (typeof s.autoStatus === 'boolean') autoStatus = s.autoStatus;
  if (typeof s.autoComment === 'boolean') autoComment = s.autoComment;
  if (typeof s.autoDevhub === 'boolean') autoDevhub = s.autoDevhub;
  if (typeof s.devStore === 'boolean') devStore = s.devStore;
  if (typeof s.autoReference === 'boolean') autoReference = s.autoReference;
}
async function saveSettings() {
  await mkdir(dirname(SETTINGS_FILE), { recursive: true });
  await writeFile(`${SETTINGS_FILE}.tmp`, JSON.stringify(settings(), null, 1));
  await rename(`${SETTINGS_FILE}.tmp`, SETTINGS_FILE);
}

// tokens of the app's Claude runs vs all Claude Code use on this machine (ccusage, last 7 days)
const usage = createUsage({ cwd: process.env.CLAUDE_CWD || join(ROOT, '..'), onChange: (v) => bus.broadcast('usage', v) });
// Chrome riêng for chrome-devtools (MCP --browserUrl http://127.0.0.1:9333, scripts/chrome-boss.sh): started again when
// it was closed, so an analysis never finds no browser. CHROME_BOSS=0 turns this off.
let chromeDown = false;
async function ensureChrome() {
  if (process.env.CHROME_BOSS === '0') return;
  const up = await fetch(`http://127.0.0.1:${process.env.CHROME_BOSS_PORT || 9333}/json/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  if (up) return void (chromeDown = false);
  execFile(join(ROOT, 'scripts', 'chrome-boss.sh'), (err) => {
    if (err && !chromeDown) bus.post({ kind: 'system', level: 'attention', title: 'Không mở được Chrome riêng cho tự động hoá', detail: String(err.message).slice(0, 200) });
    chromeDown = Boolean(err);
  });
}
function buildReport(day) {
  const L = learn.state();
  return dailyReport({ day, items: pipeline.list(), follow: follow.view(), lessons: L.lessons, shadow: L.shadow, budget: pipeline.budget() });
}
let reportSaved = null;
async function saveReport() {
  const now = new Date();
  const day = localDay(now);
  const [h, m] = REPORT_AT.split(':').map(Number);
  if (reportSaved === day || [0, 6].includes(now.getDay()) || now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
  reportSaved = day;
  const r = buildReport(day);
  await mkdir(REPORTS, { recursive: true });
  await writeFile(join(REPORTS, `${day}.md`), r.md);
  await writeFile(join(REPORTS, `${day}.json`), JSON.stringify(r));
  const c = r.counts;
  bus.post({ kind: 'system', level: 'attention', title: 'Báo cáo cuối ngày', detail: `Tự đăng ${c.autoComments} · tự DevHub ${c.autoDevhub} · chờ bạn ${c.waiting} · CS phản hồi ${c.cs} · $${c.spentUsd.toFixed(2)} (tab Báo cáo)` });
}
const snapshot = () => ({ budget: pipeline.budget(), follow: follow.view(), accuracy: accuracy.view(), taskinfo: taskInfo.view(), usage: usage.view(), settings: settings(), machine: MACHINE, boss: poller.boss, sessions: sessions.list(), pipeline: pipeline.list(), learn: { ...learn.state(), teamCases: teamCases.stats(), moduleMap: moduleMap.state() } });

// ---- LAN access (HOST=0.0.0.0 + LAN_KEY): other machines on the network sign in with the key, then see and act as here.
const LAN_KEY = process.env.LAN_KEY || '';
const loopback = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress ?? '');
// Host names this server answers to (a page on another name, e.g. DNS rebinding, gets nothing).
const OWN_HOSTS = new Set(['127.0.0.1', 'localhost', ...Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4').map((i) => i.address),
  ...list(process.env.LAN_HOSTS)].map((h) => `${h}:${PORT}`));
const COOKIE = 'so_key';
const keyToken = () => createHmac('sha256', LAN_KEY).update('support-office').digest('hex');
const cookieOf = (req) => String(req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
// This machine always; another machine only with the signed-in cookie (and never through a proxy).
const allowed = (req) => !viaProxy(req) && OWN_HOSTS.has(String(req.headers.host)) && (loopback(req) || (LAN_KEY && same(cookieOf(req), keyToken())));
const LOGIN_PAGE = (msg = '') => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phòng Support</title>
<style>body{font:15px system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}form{display:grid;gap:10px;width:min(320px,90vw)}input,button{font:inherit;padding:10px;border-radius:8px;border:1px solid #444;background:#1c1c1c;color:#eee}button{background:#eee;color:#111;cursor:pointer}p{color:#f88;margin:0}</style>
<form method="post" action="/login"><h2>Phòng Support</h2>${msg ? `<p>${msg}</p>` : ''}<input name="key" type="password" placeholder="Mã truy cập" autofocus required><button>Vào</button></form>`;
let loginFails = 0;
// Key that only lets another machine send Claude Code hook events (not open the app): derived from LAN_KEY.
const HOOK_KEY = LAN_KEY ? createHmac('sha256', LAN_KEY).update('hooks').digest('hex').slice(0, 32) : '';

// Pipeline actions run Claude and write to BOSS: only this app's own page may call them (no form posts from other sites).
const trustedAction = (req) => {
  const origin = req.headers.origin;
  return allowed(req) && origin === `http://${req.headers.host}` && String(req.headers['content-type']).startsWith('application/json');
};

async function pipelineAction(req, res, key, action) {
  if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
  const body = JSON.parse((await readBody(req, 1024 * 1024)) || '{}');
  const reply = (code, data) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
  try {
    let item;
    if (action === 'add') {
      const t = poller.boss.assigned.find((x) => x.key === body.key);
      if (!t) return reply(404, { error: 'Task không có trong danh sách giao cho bạn' });
      item = pipeline.offer(t, 'manual');
      if (!item) return reply(409, { error: 'Task đã có trong hàng đợi' });
    } else if (action === 'approve') item = pipeline.approve(key);
    else if (action === 'reanalyze') item = pipeline.reanalyze(key);
    else if (action === 'password') item = pipeline.giveEarlyPassword(key, body.password);
    else if (action === 'skip') item = pipeline.skip(key, typeof body.reason === 'string' ? body.reason : null);
    else if (action === 'cancel') item = pipeline.cancel(key);
    else if (action === 'done') item = pipeline.finish(key);
    else if (action === 'comment') item = pipeline.approveComment(key, body.text, body.code, body.attach).item;
    else if (action === 'devhub') item = pipeline.approveDevhub(key, body.code).item;
    else if (action === 'ask') item = pipeline.ask(key, body.text).item;
    else if (action === 'unlock') item = pipeline.unlock(key, { password: typeof body.password === 'string' ? body.password : null }).item;
    else if (action === 'trial') item = pipeline.tryFix(key, body).item;
    else if (action === 'enable') item = pipeline.enableDevhub(key, { force: body.force === true }).item;
    else if (action === 'deploy') item = pipeline.deployDevhub(key, body.code, { force: body.force === true, comment: body.comment ?? null }).item;
    else if (action === 'restore') item = pipeline.restoreDevhub(key).item;
    else if (action === 'stopauto') item = pipeline.stopAuto(key);
    else if (action === 'refer') item = pipeline.refer(key);
    else if (action === 'logincontinue' || action === 'loginskip') item = await pipeline.loginContinue(key, { skip: action === 'loginskip' });
    else if (action === 'askstop') item = pipeline.stopAsk(key);
    else return reply(404, { error: 'Không có thao tác này' });
    return reply(202, item);
  } catch (err) {
    return reply(err.status ?? 500, { error: err.message });
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(res, path) {
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (file.includes('..') || !TYPES[extname(file)]) return false;
  try {
    const body = await readFile(join(ROOT, 'public', file));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)], 'Cache-Control': 'no-store' });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'POST' && pathname === '/hooks') {
      // this machine; another LAN machine only with the hook key (scripts/install-hooks.mjs --url … --key …)
      const lanHook = !loopback(req) && HOOK_KEY && same(String(req.headers['x-hook-key'] ?? ''), HOOK_KEY);
      if (viaProxy(req) || !(loopback(req) || lanHook)) return res.writeHead(403).end();
      const body = await readBody(req, MAX_HOOK_BODY);
      res.writeHead(204).end();
      try {
        const from = lanHook ? (() => { try { return decodeURIComponent(String(req.headers['x-hook-machine'] ?? '')); } catch { return ''; } })().replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || req.socket.remoteAddress.replace(/^::ffff:/, '') : null;
        sessions.handle(JSON.parse(body), { from });
      } catch {
        // a malformed hook payload must never break anything
      }
      return;
    }
    if (req.method === 'POST' && pathname === '/login' && LAN_KEY && !viaProxy(req)) {
      const key = new URLSearchParams(await readBody(req, 4096)).get('key') ?? '';
      if (loginFails > 20) return res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' }).end(LOGIN_PAGE('Sai quá nhiều lần, khởi động lại server để thử tiếp'));
      if (!same(createHmac('sha256', key).update('x').digest('hex'), createHmac('sha256', LAN_KEY).update('x').digest('hex'))) {
        loginFails++;
        return res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(LOGIN_PAGE('Sai mã truy cập'));
      }
      loginFails = 0;
      return res.writeHead(303, { Location: '/', 'Set-Cookie': `${COOKIE}=${keyToken()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${90 * 86400}` }).end();
    }
    // reads through tailscale serve (only your tailnet reaches it) stay open as before: the other machine's page reads this one
    const tailnetRead = req.method === 'GET' && Boolean(req.headers['tailscale-user-login']);
    // the hook installer holds no secret: another machine downloads it before it has the key
    if (req.method === 'GET' && pathname === '/install-hooks.mjs' && OWN_HOSTS.has(String(req.headers.host))) {
      return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(await readFile(join(ROOT, 'scripts', 'install-hooks.mjs')));
    }
    if (!allowed(req) && !tailnetRead) {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html') && LAN_KEY && OWN_HOSTS.has(String(req.headers.host)) && !viaProxy(req)) {
        return res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(LOGIN_PAGE());
      }
      return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Cần đăng nhập');
    }
    if (req.method === 'GET' && pathname === '/events') return bus.attach(req, res, snapshot, cors(req));
    if (req.method === 'GET' && pathname === '/api/reports') {
      const saved = (await readdir(REPORTS).catch(() => [])).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ today: localDay(Date.now()), saved }));
    }
    if (req.method === 'GET' && pathname === '/api/report') {
      const day = new URL(req.url, 'http://x').searchParams.get('day') || localDay(Date.now());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.writeHead(400).end();
      const saved = day === localDay(Date.now()) ? null : await readFile(join(REPORTS, `${day}.json`), 'utf8').catch(() => null);
      const r = saved ? JSON.parse(saved) : buildReport(day);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(r));
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...cors(req) });
      return res.end(JSON.stringify({ ...snapshot(), feed: bus.feed }));
    }
    if (req.method === 'GET' && pathname === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ machine: MACHINE, peers: PEERS, canAssign: assigner.enabled }));
    }
    if (req.method === 'POST' && pathname === '/api/poll') {
      poller.poll();
      usage.refresh();
      return res.writeHead(202).end();
    }
    // one task's history: BOSS changes, office moves, writes in your actions log
    const hm = /^\/api\/history\/([A-Z0-9]+-\d+)$/.exec(pathname);
    if (req.method === 'GET' && hm) {
      const events = [...(await history.forKey(hm[1])), ...(await actionsFor(join(process.env.AUTOFIX_LOGS_DIR || LOGS, 'actions.jsonl'), hm[1]))]
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ events }));
    }
    // one task's detailed log: who handed what to whom, decisions, every tool call (data/tasks/<KEY>/timeline.jsonl)
    const cl = /^\/api\/cases\/([A-Z0-9]+-\d+)\/log$/.exec(pathname);
    if (req.method === 'GET' && cl) {
      const events = await caseLog(join(TASKS, cl[1]));
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events }));
    }
    // screenshots of the fix trial (customer storefront as a guest)
    const shot = /^\/api\/pipeline\/([A-Z0-9]+-\d+)\/shot\/((?:trial-before|trial-after|live-before|live|step-\d{2}[a-z0-9-]{0,60})\.png|(?:live-before|live-after)\.(?:mp4|gif))$/.exec(pathname);
    if (req.method === 'GET' && shot) {
      const file = await readFile(join(pipeline.shotDir(shot[1]), shot[2])).catch(() => null);
      if (!file) return res.writeHead(404).end();
      const type = shot[2].endsWith('.mp4') ? 'video/mp4' : shot[2].endsWith('.gif') ? 'image/gif' : 'image/png';
      return res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(file);
    }
    // lessons from outside the app (scripts/learn-cli.mjs, migrated memory): proposed by default, deduplicated
    if (req.method === 'POST' && pathname === '/api/learn/lessons') {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const body = JSON.parse((await readBody(req, 256 * 1024)) || '{}');
      const source = /^[a-z-]{2,20}$/.test(body.source ?? '') ? body.source : 'other';
      const r = learn.addLessons(body.lessons, { source, state: body.state === 'approved' ? 'approved' : 'proposed' });
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(r));
    }
    // Quy trình theo loại lỗi: drafts from scripts/playbooks.mjs, approved here
    if (req.method === 'GET' && pathname === '/api/playbooks') {
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ playbooks: await playbooks.load() }));
    }
    const pm = /^\/api\/playbooks\/([a-z0-9-]{2,60})\/(approve|reject|restore|delete)$/.exec(pathname);
    if (req.method === 'POST' && pm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const body = JSON.parse((await readBody(req, 256 * 1024)) || '{}');
      try {
        const p = await playbooks.act(pm[1], pm[2], body.patch ?? null);
        return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(p));
      } catch (err) {
        return res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: err.message }));
      }
    }
    const lm = /^\/api\/learn\/lesson\/([0-9a-f-]{36})\/(approve|reject|delete|restore)$/.exec(pathname);
    if (req.method === 'POST' && lm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const body = JSON.parse((await readBody(req, 64 * 1024)) || '{}');
      try {
        const l = learn.lessonAction(lm[1], lm[2], body.text);
        return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(l));
      } catch (err) {
        return res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: err.message }));
      }
    }
    if (req.method === 'POST' && pathname === '/api/settings') {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const body = JSON.parse((await readBody(req, 4096)) || '{}');
      if (typeof body.autoAnalyze === 'boolean') {
        pipeline.setAutoAnalyze(body.autoAnalyze);
        await saveSettings();
        console.log(`Tự động phân tích task mới: ${body.autoAnalyze ? 'BẬT' : 'TẮT'}`);
      }
      if (typeof body.dailyBudgetUsd === 'number' && body.dailyBudgetUsd > 0 && body.dailyBudgetUsd <= 500) {
        pipeline.setDailyBudget(body.dailyBudgetUsd);
        await saveSettings();
      }
      if (typeof body.autoLessons === 'boolean') {
        autoLessons = body.autoLessons;
        await saveSettings();
        console.log(`Tự duyệt bài học: ${autoLessons ? 'BẬT' : 'TẮT'}`);
        if (autoLessons) learn.autoTick().catch(() => {});
      }
      for (const k of ['autoComment', 'autoDevhub']) if (typeof body[k] === 'boolean') {
        if (k === 'autoComment') autoComment = body[k];
        else autoDevhub = body[k];
        await saveSettings();
        console.log(`${k === 'autoComment' ? 'Tự đăng comment' : 'Tự làm DevHub'}: ${body[k] ? 'BẬT' : 'TẮT'}`);
      }
      if (typeof body.autoReference === 'boolean') {
        autoReference = body.autoReference;
        await saveSettings();
        console.log(`Comment tham khảo (AI): ${autoReference ? 'BẬT' : 'TẮT'}`);
      }
      if (typeof body.devStore === 'boolean') {
        devStore = body.devStore;
        await saveSettings();
        console.log(`Kiểm chứng trên dev store: ${devStore ? 'BẬT' : 'TẮT'}`);
      }
      if (typeof body.autoHandoff === 'boolean') {
        autoHandoff = body.autoHandoff;
        await saveSettings();
        console.log(`Sau comment log time: ${autoHandoff ? 'BẬT' : 'TẮT'}`);
      }
      if (typeof body.autoStatus === 'boolean') {
        autoStatus = body.autoStatus;
        await saveSettings();
        console.log(`Sau comment chuyển CS Review: ${autoStatus ? 'BẬT' : 'TẮT'}`);
      }
      bus.broadcast('settings', settings());
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(settings()));
    }
    // "Assign cho tôi" on a task card: assignee → you, nothing else changes
    const am = /^\/api\/assign\/([A-Z0-9]+-\d+)$/.exec(pathname);
    if (req.method === 'POST' && am) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      try {
        const r = await assigner.assign(am[1]);
        const t = poller.boss.tasks.find((x) => x.key === am[1]);
        bus.post({ kind: 'boss', level: 'info', title: 'Đã assign task cho bạn', detail: t?.title ?? '', task: am[1], app: t?.app });
        console.log(`Assign ${am[1]} cho bạn (${r.via})`);
        poller.poll().catch(() => {});
        return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(r));
      } catch (err) {
        return res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: err.message }));
      }
    }
    // demo tasks (?demo=1): the real shadow rules and worklog estimate for a fake item. Computes only, writes nothing.
    if (req.method === 'POST' && pathname === '/api/shadow/preview') {
      const it = JSON.parse((await readBody(req, 512 * 1024)) || '{}');
      const out = { shadow: shadowDecision(it), minutes: estimateMinutes(it) };
      if (typeof it.posted === 'string') {
        const sim = Math.round(similarity(it.analysis?.comment ?? '', it.posted) * 100) / 100;
        out.edit = { similarity: sim, level: editLevel(sim) };
      }
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(out));
    }
    // Độ chính xác: the board and rows; your ruling on a rating; a reading now
    if (req.method === 'GET' && pathname === '/api/accuracy') return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(accuracy.view()));
    const acm = /^\/api\/accuracy\/([A-Z0-9]+-\d+)\/(override)$/.exec(pathname);
    if (req.method === 'POST' && acm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const body = JSON.parse((await readBody(req, 1024)) || '{}');
      const r = await accuracy.override(acm[1], body.verdict ?? null).catch((err) => ({ error: err.message, status: err.status ?? 500 }));
      if (r?.error) return res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: r.error }));
      return res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: !!r }));
    }
    const rm = /^\/api\/accuracy\/([A-Z0-9]+-\d+)\/remove$/.exec(pathname);
    if (req.method === 'POST' && rm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      try {
        const out = await accuracy.remove(rm[1]);
        return res.writeHead(out ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(out ?? { error: 'Không có dòng này' }));
      } catch (err) { return res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: err.message })); }
    }
    const tm = /^\/api\/accuracy\/([A-Z0-9]+-\d+)\/trial$/.exec(pathname);
    if (req.method === 'POST' && tm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const send = (code, data) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
      try {
        const it = pipeline.list().find((x) => x.key === tm[1]);
        if (!it) return send(404, { error: 'Task chưa có trong Phòng Support: nhập task trước' });
        return send(200, await accuracy.trial(it));
      } catch (err) { return send(err.status ?? 500, { error: err.message }); }
    }
    if (req.method === 'POST' && pathname === '/api/pipeline-import') {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const send = (code, data) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
      try {
        const body = JSON.parse((await readBody(req, 4096)) || '{}');
        if (!/^[A-Z0-9]+-\d+$/.test(String(body.key))) return send(400, { error: 'Mã task không hợp lệ' });
        const t = await client.callTool('read_task', { task_id: body.key, fields: ['name', 'title', 'status', 'priority', 'relatedApp', 'assignee', 'reporter', 'dueDate'] });
        const APPS = { 'bss-b2b-solution': 'Solution', 'bss-b2b-quote': 'Quote', 'bss-b2b-lock': 'Lock' };
        const item = pipeline.offer({ key: t.name, title: t.title, app: APPS[t.relatedApp] ?? 'Khác', priority: t.priority, due: String(t.dueDate ?? '').slice(0, 10) || null, reporter: t.reporter?.name ?? null }, 'manual');
        return item ? send(200, item) : send(409, { error: 'Task đang được xử lý trong Phòng Support' });
      } catch (err) { return send(500, { error: err.message }); }
    }
    if (req.method === 'POST' && pathname === '/api/accuracy/refresh') {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      accuracy.refresh().catch(() => {});
      return res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"ok":true}');
    }
    // "Đã xem" on a followed task: its new comments / reopen are no longer flagged
    const fm = /^\/api\/follow\/([A-Z0-9]+-\d+)\/seen$/.exec(pathname);
    if (req.method === 'POST' && fm) {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      const ok = await follow.seen(fm[1]);
      return res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok }));
    }
    if (req.method === 'POST' && pathname === '/api/follow/refresh') {
      if (!trustedAction(req)) return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chỉ trang Phòng Support trên máy này được thao tác');
      follow.refresh({ force: true }).catch(() => {});
      return res.writeHead(202).end();
    }
    const m = /^\/api\/pipeline(?:\/([A-Z0-9]+-\d+))?\/([a-z]+)$/.exec(pathname);
    if (req.method === 'POST' && m) return pipelineAction(req, res, m[1], m[2]);
    if (req.method === 'GET' && (await serveStatic(res, pathname))) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(err.message));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Support Office "${MACHINE}": http://${HOST}:${PORT}${PEERS.length ? ` · peers: ${PEERS.join(', ')}` : ''}`);
  if (HOOK_KEY && HOST !== '127.0.0.1') console.log(`Hook từ máy khác: node install-hooks.mjs --url http://<IP máy này>:${PORT} --key ${HOOK_KEY}`);
  if (!client) console.log('BOSS_TOKEN chưa có trong .env: chỉ nhận sự kiện Claude Code, chưa tải hàng đợi BOSS.');
  Promise.all([pipeline.load(), learn.load(), teamCases.load(), loadSettings().catch(() => {})]).then(() => {
    poller.start();
    usage.start();
    history.track(pipeline.list()).catch(() => {}); // tasks already in the office get their current place once
    // every task folder gets its case.md once BOSS, follow-up and customer info had a moment to load
    setTimeout(async () => touchCase([...new Set([...(await listTasks(TASKS)), ...pipeline.list().filter((it) => !it.demo).map((it) => it.key)])]), 45000);
    taskInfo.load().then(wantInfo);
    if (client) setTimeout(() => follow.start(), 20000); // after the first BOSS polls: one call at a time
    else follow.load().catch(() => {});
    if (client) setTimeout(() => accuracy.start(), 40000);
    else accuracy.load().catch(() => {});
    ensureChrome();
    setInterval(ensureChrome, 2 * 60000).unref();
    // a report already saved today (restart after REPORT_AT) is not saved again
    readFile(join(REPORTS, `${localDay(Date.now())}.json`)).then(() => (reportSaved = localDay(Date.now())), () => {});
    setInterval(() => saveReport().catch((err) => console.log(`report: ${err.message}`)), 60000).unref();
    setInterval(() => taskInfo.rebuild().catch(() => {}), 60000).unref(); // what you did in Claude CLI meanwhile
    if (client) {
      learn.start();
      const syncCases = () => teamCases.sync().then((r) => r.added && console.log(`Kho tiền lệ: +${r.added} task (tổng ${r.total})`)).catch((e) => console.log(`Kho tiền lệ lỗi: ${e.message}`));
      setTimeout(syncCases, 60000);
      setInterval(syncCases, 6 * 3600000).unref();
      learn.backfill(pipeline.list()).then((n) => n && console.log(`Học từ task: đã đọc lại ${n} task cũ`)).catch(() => {})
        .then(() => {
          const n = learn.backfillShadow(pipeline.list());
          if (n) console.log(`Chạy thử tự động: ghi quyết định cho ${n} task cũ`);
        });
    }
  });
  setInterval(() => sessions.prune(), 60000);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    poller.stop();
    follow.stop();
    server.close();
    process.exit(0);
  });
}
