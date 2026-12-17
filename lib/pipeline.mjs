// Approval pipeline for tasks newly assigned to you in Todo:
// pending (you approve) → analyzing (/analyze-boss-task, read only) → review (you approve again)
// → comment posted on BOSS and/or DevHub code written (commented out, autofix-boss rules).

import { appendFile, readFile, readdir, writeFile, mkdir, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { probePage, trialFix, shotProof } from './trial.mjs';
import { imagesNote } from './images.mjs';
import { loadTaskData, taskDataNote } from './taskdata.mjs';
import { runOffice } from './office.mjs';
import { readShopProfile } from './shopprofile.mjs';
import { checkDevEnv, DEV_ENV } from './devstore.mjs';
import { serviceOfKind } from './logins.mjs';
import { scoreAnalysis } from './confidence.mjs';
import { parseTask } from './taskinfo.mjs';
import { deployBlock, liveBlock, restoreBlock } from './devhub.mjs';
import { EVIDENCE, MAX_ATTACH, STEPS_GIF, evidenceLabel, makeStepsGif, uploadEvidence } from './attach.mjs';
import { shadowDecision, autoPlan, estimateMinutes as estimateFor } from './shadow.mjs';
import { disclaimerHtml, referenceText, referenceBlock, referenceInfo, referenceCode, codeHtml, referenceDevhub } from './reference.mjs';
import { isDirectTask, fitCommentTemplate, analyzeRules, askRules, INSTALL_TASK, QUESTION_TASK, VERIFY_RULES, verifyPrompt, APP_HANDLES, appendBlock, blockCode, devhubBlock, devhubPrompt, devhubReplacePrompt, enableBlock, extractJson, unlockPrompt } from './claude.mjs';

const KEEP = 100; // finished items kept in the file
const ACTIVE = ['pending', 'queued', 'analyzing', 'login', 'review', 'failed'];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// The draft always has the 4 sections of the team template: a comment that misses it gets its lines put under them
// (analysis.commentFit = 'auto', shown on the card and counted as a reason to wait in chạy thử).
function draftOf(data) {
  if (!data?.comment) return '';
  if (data.commentStyle === 'direct') return data.comment; // Question (Mattermost): answered straight, no template
  const fit = fitCommentTemplate(data.comment, data);
  if (fit.fitted) Object.assign(data, { comment: fit.text, commentFit: 'auto' });
  else if (data.commentFit) delete data.commentFit;
  return data.comment;
}
const LABEL = /^(Root Cause|Solution|Technical Details|Result|Tóm tắt|Câu hỏi \d+|Trả lời|Hướng dẫn gửi khách \(EN\)|Nguồn)\s*:\s*/i;

// Plain text comment (one item per line) → the HTML BOSS stores: <p><strong>Label:</strong> …</p>, links clickable.
export function commentHtml(text) {
  const link = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a target="_blank" rel="noopener noreferrer" href="${u}">${u}</a>`);
  const out = [];
  let list = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^[-*•]\s+/.test(line)) {
      list ??= [];
      list.push(`<li>${link(line.replace(/^[-*•]\s+/, ''))}</li>`);
      continue;
    }
    if (list) {
      out.push(`<ul>${list.join('')}</ul>`);
      list = null;
    }
    if (!line) continue;
    const m = LABEL.exec(line);
    out.push(m ? `<p><strong>${esc(m[1])}:</strong> ${link(line.slice(m[0].length))}</p>` : `<p>${link(line)}</p>`);
  }
  if (list) out.push(`<ul>${list.join('')}</ul>`);
  return out.join('');
}

// autoAnalyze: a newly offered task starts on its own (no first approval), one at a time, most urgent first.
// dailyBudgetUsd: it starts only while the app's Claude runs started today (local day, every task, chat included) cost
// less than this; the others wait in 'pending' (wantAuto) and start the next day. null = no daily limit. Tasks you
// approve by hand always start.
// logsDir: where the analysis saves images, Sentry snapshots and store screenshots; <dir>/<kind>/<KEY>/ is created before each run.
// devhubApps: apps whose DevHub save is known not to write the customer's theme (see autofix-boss 3B step 2a).
// probeStore(domain) → 'v2' | 'legacy' | 'unknown': Lock shops on the old version get snippets pushed into the theme on save.
// Before the analysis: which of your past comments to show as the model (install / question / unknown).
export const guessType = (title, description = '') => {
  const t = `${title}\n${String(description ?? '').replace(/<[^>]+>/g, ' ')}`;
  return INSTALL_TASK.test(t) ? 'install' : QUESTION_TASK.test(title) ? 'question' : null;
};

export function createPipeline({ statePath, bus, runner, client, onChange, concurrency = 1, autoAnalyze = false, dailyBudgetUsd = null, autoEveryMs = 10 * 60000, logsDir = null, loadTask = loadTaskData,
  devhubApps = ['Lock'], probeStore = probeLockStore, today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }),
  chromeBin = 'google-chrome', trial = trialFix, probe = probePage, liveDelays = [20000, 40000, 60000, 90000],
  hooks = {}, office = null, makeGif = makeStepsGif, uploadFetch = fetch,
  // after the app posts your comment: a worklog of 30–60 min (handoff.enabled()), and status → CS Review only when
  // handoff.status() (off by default since 26/11/2026: you move the status yourself)
  handoff = { enabled: () => false, status: () => false, minMinutes: 30, maxMinutes: 60 },
  // Tự làm (lib/shadow.mjs autoPlan): comment posted after delayMs unless you stop it; DevHub at once when the trial
  // passed; at most maxComments / maxDevhub a day; the live code is checked again after recheckMs
  autopilot = { comment: () => false, devhub: () => false, delayMs: 60 * 60000, maxComments: 5, maxDevhub: 2, recheckMs: 24 * 3600000 },
  autopilotEveryMs = 60000 }) { // office: {sources:{teamCases, learn, packs, moduleMap}, caseRoot} → several staff per task (lib/office.mjs) // hooks: {finished(item, {reason}), reopened(key), context(item) → text added to the analysis prompt}
  const items = new Map();
  const queue = [];
  const running = new Map(); // key → AbortController
  const liveTimers = new Map(); // key → pending live-progress update
  let auto = autoAnalyze; // switched from the page (setAutoAnalyze); off: new tasks wait in 'pending' for your approval
  let daily = dailyBudgetUsd;
  let saving = Promise.resolve();

  const now = () => new Date().toISOString();
  const list = () => [...items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const post = (e) => bus.post({ kind: 'boss', ...e });

  function changed(item) {
    if (item) item.updatedAt = now();
    const all = list();
    const done = all.filter((i) => !ACTIVE.includes(i.state));
    for (const old of done.slice(KEEP)) items.delete(old.key);
    saving = saving.then(async () => {
      await mkdir(dirname(statePath), { recursive: true });
      await writeFile(statePath + '.tmp', JSON.stringify(list(), null, 1));
      await rename(statePath + '.tmp', statePath); // a reader never sees half a file
    }).catch(() => {});
    onChange?.(list());
  }

  async function load() {
    try {
      for (const it of JSON.parse(await readFile(statePath, 'utf8'))) {
        // work that was running when the server stopped did not finish
        if (it.state === 'queued' || it.state === 'analyzing') Object.assign(it, { state: 'failed', error: 'Server đã dừng giữa chừng, bấm Thử lại' });
        if (it.bossStatus?.state === 'moving') it.bossStatus = { state: 'unknown' }; // retry re-reads the status first
        if (it.state === 'review' && it.analysis) scoreAnalysis(it.analysis, { storefront: !!it.analysis.intake?.storefront, shots: it.storeShots?.length ?? 0 }); // độ chắc theo căn cứ, also for cards from before 30/11
        if (it.comment?.state === 'posting') Object.assign(it.comment, { state: 'unknown', error: 'Server dừng khi đang gửi: xem task trên BOSS trước khi gửi lại' });
        if (it.asking) {
          it.asking = false;
          it.chat = [...(it.chat ?? []), { role: 'error', text: 'Server dừng khi Claude đang trả lời: gửi lại câu hỏi', at: new Date().toISOString() }];
        }
        if (it.verify?.state === 'running') it.verify = { state: 'failed', error: 'Server dừng giữa chừng' };
        if (it.trial?.state === 'running') it.trial = { state: 'unknown', note: 'Server dừng khi đang thử: bấm Thử lại' };
        if (['enabling', 'checking', 'reverting'].includes(it.devhub?.live?.state)) it.devhub.live = { state: 'unknown', note: 'Server dừng giữa chừng: xem DevHub trước khi làm lại' };
        if (it.devhub?.state === 'running') Object.assign(it.devhub, { state: 'unknown', error: 'Server dừng khi đang ghi: xem DevHub và nhật ký autofix trước khi chạy lại' });
        if (['deploying', 'checking', 'restoring'].includes(it.devhub?.state)) Object.assign(it.devhub, { state: 'unknown', detail: 'Server dừng giữa lúc thêm/kiểm tra/khôi phục: xem DevHub, sai thì bấm Khôi phục' });
        if (it.comment?.state === 'waiting') Object.assign(it.comment, { state: 'held', reason: 'Server dừng trước khi code DevHub kiểm xong: chưa đăng comment' });
        if (it.autoPost?.state === 'rechecking') it.autoPost.state = 'live'; // checked again at the next tick
        else if (['posting', 'running', 'restoring'].includes(it.autoPost?.state)) Object.assign(it.autoPost, { state: 'unknown', reason: 'Server dừng giữa lúc app đang tự làm: xem task trên BOSS và DevHub' });
        items.set(it.key, it);
      }
    } catch {
      // no file yet
    }
    autoStart();
  }

  // A task newly assigned to you in Todo (or reopened into Todo). Returns the item or null when already in progress.
  function offer(task, source = 'auto') {
    const old = items.get(task.key);
    if (old && ACTIVE.includes(old.state)) return null;
    if (old?.state === 'done' || old?.state === 'skipped') hooks.reopened?.(task.key);
    const item = {
      key: task.key, title: task.title, app: task.app, priority: task.priority, due: task.due, reporter: task.reporter,
      source, state: 'pending', createdAt: now(), updatedAt: now(),
      analysis: null, report: '', sessionId: null, costUsd: null, error: null, startedAt: null, finishedAt: null,
      comment: null, devhub: null, bossStatus: null, auto,
    };
    items.set(task.key, item);
    if (auto) item.wantAuto = true;
    changed(item);
    autoStart();
    return item;
  }

  // ---- tasks that start on their own, within the daily budget ----
  const pad = (n) => String(n).padStart(2, '0');
  const localDay = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  function spentToday() {
    const day = localDay(now());
    let sum = 0;
    for (const it of items.values()) if (it.startedAt && localDay(it.startedAt) === day) sum += it.costUsd ?? 0;
    return Math.round(sum * 100) / 100;
  }
  const PRIO = { Urgent: 0, Highest: 0, High: 1, Medium: 2, Normal: 2, Low: 3, Lowest: 4 }; // BOSS uses Urgent/High/Medium|Normal/Low
  function autoStart() {
    if (!auto) return;
    if ([...items.values()].some((x) => x.auto && ['queued', 'analyzing'].includes(x.state))) return; // one at a time
    const waiting = [...items.values()].filter((x) => x.state === 'pending' && x.wantAuto)
      .sort((a, b) => (PRIO[a.priority] ?? 9) - (PRIO[b.priority] ?? 9) || String(a.due || '9').localeCompare(String(b.due || '9')) || a.createdAt.localeCompare(b.createdAt));
    if (!waiting.length) return;
    if (daily != null && spentToday() >= daily) {
      const note = `Hôm nay app đã dùng hết $${daily} tự phân tích: task tự chạy vào ngày mai, hoặc bạn bấm Duyệt để chạy ngay`;
      for (const x of waiting) if (x.note !== note) {
        x.note = note;
        changed(x);
      }
      return;
    }
    const it = waiting[0];
    Object.assign(it, { wantAuto: false, note: null });
    approve(it.key, { auto: true });
  }
  const autoTimer = setInterval(autoStart, autoEveryMs); // a new day frees the budget
  autoTimer.unref?.();

  // ---- Tự làm: comment after a window you can stop, DevHub when the trial passed, a check of the live code a day later ----
  const firedToday = (kind) => [...items.values()].filter((x) => x.autoPost?.kind === kind && x.autoPost.firedAt && localDay(x.autoPost.firedAt) === localDay(now())).length;
  const hhmm = (iso) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  // Comment tham khảo (lib/reference.mjs): after the window you can stop, the app posts its analysis marked "bản tham khảo do AI"
  // so the accuracy page can compare it with what you finally write. Independent of the comment flow above (it.comment untouched).
  function scheduleReference(it) {
    if (!autopilot.reference?.() || (it.reference && it.reference.state !== 'none')) return;
    const block = referenceBlock(it);
    if (block.length) {
      it.reference = { state: 'none', reason: block.join('; '), at: now() };
      return;
    }
    const at = new Date(Date.now() + (autopilot.referenceDelayMs ?? 600000)).toISOString();
    it.reference = { state: 'scheduled', at, createdAt: now() };
    post({ level: 'attention', title: `Sẽ đăng comment tham khảo lúc ${hhmm(at)}`, detail: 'Bấm Chặn trên thẻ task nếu không muốn', task: it.key, app: it.app });
  }
  const referenceToday = () => [...items.values()].filter((x) => x.reference?.at && x.reference.state === 'posted' && localDay(x.reference.at) === localDay(now())).length;
  async function fireReference(it) {
    const rf = it.reference;
    if (!autopilot.reference?.()) return void Object.assign(rf, { state: 'off', reason: 'đăng comment tham khảo đã tắt' });
    if (it.state !== 'review' || ['posting', 'posted'].includes(it.comment?.state)) return void Object.assign(rf, { state: 'skipped', reason: 'bạn đã xử lý task' });
    const block = referenceBlock(it);
    if (block.length) return void Object.assign(rf, { state: 'none', reason: block.join('; ') });
    if (referenceToday() >= (autopilot.maxReference ?? 15)) return; // tomorrow
    Object.assign(rf, { state: 'posting' });
    changed(it);
    const body = referenceText(it);
    try {
      if (!client) throw new Error('Chưa có BOSS_TOKEN');
      const info = referenceInfo(it);
      const code = referenceCode(it);
      const url = (await client.callTool('add_task_comment', { task: it.key, content: disclaimerHtml(it) + commentHtml(body) + codeHtml(code, it.analysis?.devhub?.purpose) }))?.webUrl ?? null;
      Object.assign(rf, { state: 'posted', at: now(), url, text: body, code: code || null, devhub: referenceDevhub(it, APP_HANDLES), confidence: info.confidence, type: info.type, reason: null });
      post({ title: 'Đã đăng comment tham khảo (AI)', detail: `độ chắc ${info.confidence ?? '?'}`, task: it.key, app: it.app });
    } catch (err) {
      Object.assign(rf, { state: 'failed', reason: err.message });
      post({ level: 'attention', title: 'Đăng comment tham khảo lỗi', detail: err.message, task: it.key, app: it.app });
    }
    changed(it);
  }
  function considerAuto(it) {
    if (it.demo || it.state !== 'review' || ['posting', 'posted', 'waiting'].includes(it.comment?.state)) return;
    scheduleReference(it);
    if (it.autoPost) return;
    const plan = autoPlan(it, { devhub: autopilot.devhub() });
    it.autoPlan = { ...plan, at: now() };
    if (plan.action === 'comment' && autopilot.comment()) {
      const at = new Date(Date.now() + autopilot.delayMs).toISOString();
      it.autoPost = { kind: 'comment', state: 'scheduled', at, createdAt: now() };
      post({ level: 'attention', title: `Sẽ tự đăng comment lúc ${hhmm(at)}`, detail: 'Bấm Chặn trên thẻ task nếu không muốn', task: it.key, app: it.app });
    } else if (plan.action === 'devhub' && autopilot.devhub()) {
      if (it.trial?.code !== codeToRun(it)) return void (it.autoPlan.block = ['code đã đổi sau lần thử fix']);
      if (firedToday('devhub') >= autopilot.maxDevhub) it.autoPost = { kind: 'devhub', state: 'limit', reason: `đã tự làm ${autopilot.maxDevhub} lần DevHub hôm nay`, createdAt: now() };
      else fireDevhub(it);
    }
    changed(it);
  }
  function fireDevhub(it) {
    const key = it.key;
    it.autoPost = { kind: 'devhub', state: 'running', firedAt: now() };
    let r;
    try {
      r = deployDevhub(key, undefined, { comment: { text: it.comment?.text ?? '', attach: [] } });
    } catch (err) {
      return void Object.assign(it.autoPost, { state: 'failed', reason: err.message });
    }
    post({ level: 'attention', title: 'App tự thêm code DevHub (thử fix đã đạt)', detail: it.analysis?.devhub?.purpose ?? '', task: key, app: it.app });
    r.done.then(async () => {
      const st = it.devhub?.state;
      if (st === 'live') {
        Object.assign(it.autoPost, { state: 'live', recheckAt: new Date(Date.now() + autopilot.recheckMs).toISOString() });
        if (it.comment?.state === 'posted') finishAuto(it);
      } else if (['live-unverified', 'live-unchecked'].includes(st)) {
        // nobody is watching: code that is not shown to work does not stay on the customer's store
        Object.assign(it.autoPost, { state: 'restoring' });
        changed(it);
        await restoreDevhub(key, { by: 'auto', why: st === 'live-unchecked' ? 'chưa kiểm tự động được' : 'store thật chưa thấy hết lỗi' }).done;
        Object.assign(it.autoPost, { state: 'reverted' });
      } else Object.assign(it.autoPost, { state: st ?? 'unknown' });
      changed(it);
    }).catch((err) => Object.assign(it.autoPost, { state: 'failed', reason: err.message }));
  }
  // a day later: the code still fixes the page and adds no console error, or it goes away
  async function recheckLive(it) {
    const d = it.devhub;
    const test = it.analysis?.devhub?.test ?? {};
    it.autoPost.state = 'rechecking';
    changed(it);
    const url = testUrl(it, d.domain, test);
    const r = await probe({ url, check: test.check, ready: test.ready, chromeBin, shotPath: join(shotDir(it.key), 'recheck.png'), ...shotOpts(it, test, 'KIỂM LẠI sau 24 giờ', url) })
      .catch((e) => ({ loaded: false, error: e.message, errors: [] }));
    const known = new Set(it.trial?.beforeErrors ?? []);
    const fresh = [...new Set((r.errors ?? []).filter((e) => !known.has(e)))];
    if (r.password) Object.assign(it.autoPost, { state: 'checked', note: 'store có mật khẩu: không kiểm lại được' });
    else if (r.loaded === false || r.check !== true || fresh.length) {
      const why = r.loaded === false ? 'kiểm lại sau 24 giờ: trang không mở được' : fresh.length ? `kiểm lại sau 24 giờ: ${fresh.length} lỗi console mới` : 'kiểm lại sau 24 giờ: lỗi quay lại';
      await restoreDevhub(it.key, { by: 'auto', why }).done;
      Object.assign(it.autoPost, { state: 'reverted', note: why });
    } else Object.assign(it.autoPost, { state: 'checked', note: 'kiểm lại sau 24 giờ: vẫn hết lỗi, không có lỗi console mới' });
    it.autoPost.checkedAt = now();
    changed(it);
  }
  function finishAuto(it) {
    if (it.state !== 'review') return;
    it.state = 'done';
    changed(it);
    hooks.finished?.(it, {});
  }
  async function autopilotTick() {
    for (const it of [...items.values()]) {
      if (it.reference?.state === 'scheduled' && Date.parse(it.reference.at) <= Date.now()) await fireReference(it).catch((err) => Object.assign(it.reference, { state: 'failed', reason: err.message }));
      const a = it.autoPost;
      if (!a) continue;
      if (a.kind === 'comment' && a.state === 'scheduled' && Date.parse(a.at) <= Date.now()) {
        const plan = autoPlan(it, { devhub: false });
        if (!autopilot.comment()) Object.assign(a, { state: 'off', reason: 'tự đăng đã tắt' });
        else if (it.state !== 'review' || it.comment?.state !== 'draft' && it.comment?.state != null) Object.assign(a, { state: 'skipped', reason: 'bạn đã xử lý task' });
        else if (plan.action !== 'comment') Object.assign(a, { state: 'skipped', reason: plan.block.join('; ') || 'không còn đủ điều kiện' });
        else if (firedToday('comment') >= autopilot.maxComments) continue; // tomorrow
        else {
          Object.assign(a, { state: 'posting', firedAt: now() });
          try {
            await approveComment(it.key, it.comment.text, undefined, []).done;
            Object.assign(a, { state: it.comment?.state === 'posted' ? 'posted' : 'failed', reason: it.comment?.error ?? null });
            if (a.state === 'posted') finishAuto(it);
          } catch (err) {
            Object.assign(a, { state: 'failed', reason: err.message });
          }
        }
        changed(it);
      } else if (a.kind === 'devhub' && a.state === 'live' && a.recheckAt && Date.parse(a.recheckAt) <= Date.now()) await recheckLive(it).catch(() => {});
      else if (a.kind === 'devhub' && a.state === 'limit' && firedToday('devhub') < autopilot.maxDevhub && it.state === 'review') {
        delete it.autoPost;
        considerAuto(it);
      }
    }
  }
  const pilotTimer = setInterval(() => autopilotTick().catch(() => {}), autopilotEveryMs);
  pilotTimer.unref?.();
  // you stop a scheduled comment (or the app's next step on this task)
  // Schedule the reference comment of a task analyzed while the setting was off (or whose reference ended off/failed/none)
  function refer(key) {
    const it = need(key, 'review');
    if (!autopilot.reference?.()) throw Object.assign(new Error('Comment tham khảo đang tắt'), { status: 409 });
    if (['scheduled', 'posting', 'posted'].includes(it.reference?.state)) throw Object.assign(new Error('Comment tham khảo đã được lên lịch hoặc đã đăng'), { status: 409 });
    it.reference = null;
    scheduleReference(it);
    changed(it);
    return it;
  }

  function stopAuto(key) {
    const it = need(key);
    if (it.reference?.state === 'scheduled') {
      Object.assign(it.reference, { state: 'blocked', reason: 'bạn đã chặn', at: now() });
      changed(it);
      return it;
    }
    if (!it.autoPost || !['scheduled', 'limit'].includes(it.autoPost.state)) throw Object.assign(new Error('Không có việc tự làm nào đang chờ'), { status: 409 });
    Object.assign(it.autoPost, { state: 'blocked', reason: 'bạn đã chặn', at: now() });
    changed(it);
    return it;
  }

  // Analyze again from scratch (after the rules changed): a fresh item, the earlier result kept in "previous" to compare.
  // Not a reopen (no lesson drawn), and the BOSS status is not touched. Not while a comment/DevHub write is under way.
  function reanalyze(key) {
    const old = need(key, 'review', 'failed', 'done', 'skipped');
    if (old.comment?.state === 'posting' || ['writing', 'deploying'].includes(old.devhub?.state)) throw Object.assign(new Error('Đang ghi comment/DevHub, chờ xong rồi phân tích lại'), { status: 409 });
    const prev = { at: now(), state: old.state, costUsd: old.costUsd, finishedAt: old.finishedAt, comment: old.analysis?.comment ?? old.comment?.text ?? '', review: old.analysis?.review ?? null, confidence: old.analysis?.confidence ?? null };
    const item = {
      key: old.key, title: old.title, app: old.app, priority: old.priority, due: old.due, reporter: old.reporter,
      source: old.source, state: 'queued', createdAt: old.createdAt, updatedAt: now(),
      analysis: null, report: '', sessionId: null, costUsd: null, error: null, startedAt: null, finishedAt: null,
      comment: old.comment?.state === 'posted' ? old.comment : null, reference: ['posted', 'blocked'].includes(old.reference?.state) ? old.reference : null, devhub: null, bossStatus: null, auto: false, wantAuto: false,
      previous: [prev, ...(old.previous ?? [])].slice(0, 3),
    };
    items.set(key, item);
    changed(item);
    queue.push(key);
    pump();
    return item;
  }

  function need(key, ...states) {
    const it = items.get(key);
    if (!it) throw Object.assign(new Error('Không có task này trong hàng đợi'), { status: 404 });
    if (states.length && !states.includes(it.state)) throw Object.assign(new Error(`Task đang ở trạng thái ${it.state}`), { status: 409 });
    return it;
  }

  function pump() {
    while (running.size < concurrency && queue.length) {
      const key = queue.shift();
      const it = items.get(key);
      if (it?.state === 'queued') analyze(it);
    }
  }

  // the read-only session cannot run mkdir itself
  const prepareLogs = (key) => logsDir
    ? Promise.all(['img', 'sentry', 'store'].map((k) => mkdir(join(logsDir, k, key), { recursive: true }))).catch(() => {})
    : Promise.resolve();

  // Question tasks: a fresh read-only session re-checks every drafted answer before you see it.
  // Corrected answers and the rewritten comment replace the draft; a failed check keeps the draft and says so.
  async function verifyAnswers(it, data, signal) {
    it.verify = { state: 'running', startedAt: now() };
    changed(it);
    try {
      const r = await runner.run({ prompt: verifyPrompt(it.key, data), profile: 'analyze', appendSystem: VERIFY_RULES, signal });
      const { data: v } = extractJson(r.text);
      if (!Array.isArray(v?.questions) || !v.questions.length) throw new Error('Không đọc được kết quả kiểm chứng');
      const count = (k) => v.questions.filter((q) => q.verdict === k).length;
      data.questions = v.questions.map((q) => ({ ...q, verified: q.verdict !== 'unsure' }));
      if (typeof v.comment === 'string' && v.comment.trim()) data.comment = v.comment;
      it.verify = { state: 'done', confirmed: count('confirmed'), corrected: count('corrected'), unsure: count('unsure'),
        missed: Array.isArray(v.missed) ? v.missed : [], costUsd: r.costUsd ?? null, at: now() };
    } catch (err) {
      if (signal?.aborted) throw err;
      it.verify = { state: 'failed', error: err.message, at: now() };
    }
  }

  async function analyze(it) {
    const resume = it.resume ?? null;
    it.resume = null;
    const ac = new AbortController();
    running.set(it.key, ac);
    Object.assign(it, { state: 'analyzing', startedAt: now(), error: null, verify: null, escalations: [], office: null, talk: [] });
    changed(it);
    post({ title: 'Bắt đầu phân tích', detail: it.title, task: it.key, app: it.app });
    try {
      await prepareLogs(it.key);
      // task, comments, Crisp and images read once here, as text: fewer turns and no HTML for Claude to re-read
      const d = await loadTask({ client, key: it.key, imgDir: logsDir ? join(logsDir, 'img', it.key) : null }).catch(() => null);
      const images = d?.images ?? [];
      it.images = { saved: images.filter((x) => x.file).length, failed: images.filter((x) => !x.file).length };
      it.prefetch = d?.task ? { comments: d.comments?.length ?? null, crisp: d.crisp?.length ?? null } : null;
      const rules = analyzeRules({ title: d?.task?.title ?? it.title, description: d?.task?.description });
      if (office) {
        // Báo sớm đăng nhập: the app's Chrome signed out of Sentry / Gmail / Shopify Partners → wait for you before spending anything
        if (office.checkLogins && !it.loginSkip && !resume) {
          const lc = await office.checkLogins().catch(() => null);
          if (lc?.blocked?.length) return parkForLogin(it, { services: lc.blocked, paused: null });
        }
        // Hồ sơ store: one GET of the storefront, before anyone starts (facts the specialist would otherwise guess or re-check)
        const shop = parseTask(d?.task ?? {}).shop;
        it.shopProfile = shop ? await (office.readProfile ?? readShopProfile)(shop).catch((err) => ({ domain: shop, at: now(), error: err.message })) : null;
        earlyAccess(it, d);
        // Dev store (setting): check the dev environment first; only a working one gets the guard flag and the prompt block
        it.devStore = office.devStore?.() ? await (office.checkDevEnv ?? checkDevEnv)().catch((err) => ({ ok: false, at: now(), problems: [err.message] })) : null;
        const o = await runOffice({
          env: it.devStore?.ok ? DEV_ENV : undefined,
          it: { key: it.key, app: it.app, title: d?.task?.title ?? it.title }, d, runner, rules, imagesText: imagesNote(images),
          sources: office.sources, opts: { exclude: [it.key], type: guessType(d?.task?.title ?? it.title, d?.task?.description), shopProfile: it.shopProfile, devStore: it.devStore, resume, noLoginStop: Boolean(it.loginSkip), splitReview: office.splitReview !== false },
          caseDir: office.caseRoot ? join(office.caseRoot, it.key) : null, signal: ac.signal, budgetUsd: office.budgetUsd ?? 6,
          // live tool calls arrive many times a minute: at most one update (and state write) per second for those
          onMessage: (talk) => {
            it.talk = talk;
            changed(it);
          },
          onStep: (steps, { live = false } = {}) => {
            it.office = steps.map((x) => ({ ...x, recent: x.recent ? [...x.recent] : undefined }));
            if (!live) {
              clearTimeout(liveTimers.get(it.key));
              liveTimers.delete(it.key);
              return changed(it);
            }
            if (!liveTimers.has(it.key)) liveTimers.set(it.key, setTimeout(() => {
              liveTimers.delete(it.key);
              changed(it);
            }, 1000));
          },
        });
        if (o.paused) {
          const sv = serviceOfKind(o.paused.kind);
          it.priorCostUsd = o.costUsd ?? null;
          it.sessionId = o.sessionId ?? it.sessionId;
          return parkForLogin(it, { services: [{ key: sv?.key ?? o.paused.kind, label: sv?.label ?? o.paused.kind, open: sv?.open ?? o.paused.url ?? null, kind: o.paused.kind, reason: o.paused.why ?? 'đang bị chặn' }], paused: o.paused, sessionId: o.sessionId });
        }
        it.denials = o.denials ?? [];
        it.verify = o.verify;
        it.escalations = o.escalations ?? [];
        it.caseDir = office.caseRoot ? join(office.caseRoot, it.key) : null;
        const data = o.data;
        if (data && isDirectTask(d?.task?.title ?? it.title)) data.commentStyle = 'direct';
        scoreAnalysis(data, { storefront: !!data?.intake?.storefront });
        Object.assign(it, {
          state: 'review', analysis: data, report: o.report, sessionId: o.sessionId, costUsd: o.costUsd == null && !it.priorCostUsd ? o.costUsd : (o.costUsd ?? 0) + (it.priorCostUsd ?? 0), priorCostUsd: null, login: null, finishedAt: now(),
          error: data ? null : (o.error ?? 'Không đọc được khối JSON cuối báo cáo: xem báo cáo đầy đủ'),
          comment: { state: 'draft', text: draftOf(data) },
          devhub: data?.devhub?.code ? { state: 'proposed' } : null,
        });
        accessEscalation(it);
        it.shadow = shadowDecision(it); // what the app would have done on its own (chạy thử, nothing posted)
        useEarlyPassword(it);
        await storeShots(it);
        post({ level: 'attention', type: 'review', title: 'Phân tích xong, chờ bạn duyệt', detail: data?.summary ?? it.title, task: it.key, app: it.app });
        autoTrial(it);
        considerAuto(it);
        return;
      }
      const r = await runner.run({ prompt: `/analyze-boss-task ${it.key}`, profile: 'analyze', appendSystem: rules + taskDataNote(d) + imagesNote(images) + (hooks.context?.(it, { text: d?.task?.description ?? '', type: guessType(d?.task?.title ?? it.title, d?.task?.description) }) ?? ''), signal: ac.signal });
      it.denials = r.denials ?? [];
      const { data, report } = extractJson(r.text);
      if (data && isDirectTask(d?.task?.title ?? it.title)) data.commentStyle = 'direct';
      if (data?.questions?.length) await verifyAnswers(it, data, ac.signal);
      scoreAnalysis(data);
      Object.assign(it, {
        state: 'review', analysis: data, report, sessionId: r.sessionId, costUsd: r.costUsd == null && it.verify?.costUsd == null ? null : (r.costUsd ?? 0) + (it.verify?.costUsd ?? 0), finishedAt: now(),
        error: data ? null : 'Không đọc được khối JSON cuối báo cáo: xem báo cáo đầy đủ',
        comment: { state: 'draft', text: draftOf(data) },
        devhub: data?.devhub?.code ? { state: 'proposed' } : null,
      });
      accessEscalation(it);
      it.shadow = shadowDecision(it);
      await storeShots(it);
      post({ level: 'attention', type: 'review', title: 'Phân tích xong, chờ bạn duyệt', detail: data?.summary ?? it.title, task: it.key, app: it.app });
      autoTrial(it);
      considerAuto(it);
    } catch (err) {
      Object.assign(it, { state: 'failed', error: err.message, finishedAt: now() });
      post({ level: 'attention', title: 'Phân tích lỗi', detail: err.message, task: it.key, app: it.app });
    } finally {
      running.delete(it.key);
      changed(it);
      pump();
      autoStart();
    }
  }

  // Parked until you sign in: nothing runs, nothing is spent; the card has "Đã đăng nhập, làm tiếp" and "Chạy không cần".
  function parkForLogin(it, login) {
    Object.assign(it, { state: 'login', startedAt: null, login: { ...login, at: now() } });
    const names = login.services.map((x) => x.label).join(', ');
    post({ level: 'attention', type: 'login', title: `Cần bạn đăng nhập ${names}`, detail: login.paused ? `Chuyên gia dừng giữa chừng: ${login.paused.why ?? ''}` : 'Chrome riêng đang bị đăng xuất; đăng nhập xong bấm "Đã đăng nhập, làm tiếp" trên thẻ task', task: it.key, app: it.app });
  }

  // "Đã đăng nhập, làm tiếp": check again, then go on (same session when the specialist stopped mid-way); skip = go on without it
  async function loginContinue(key, { skip = false } = {}) {
    const it = need(key, 'login');
    const lg = it.login ?? {};
    if (!skip && office?.checkLogins) {
      const lc = await office.checkLogins({ force: true });
      const still = lg.paused ? lc.blocked.filter((b) => b.kind === lg.paused.kind) : lc.blocked;
      if (still.length) {
        it.login = { ...lg, services: lg.paused ? lg.services : still, recheckedAt: now(), stillBlocked: still.map((x) => x.label) };
        changed(it);
        return it;
      }
    }
    if (skip) it.loginSkip = true;
    if (lg.paused && lg.sessionId) {
      const label = lg.services?.[0]?.label ?? lg.paused.kind;
      it.resume = { sessionId: lg.sessionId, prompt: skip
        ? `User không đăng nhập ${label} lúc này. Kết luận phần còn lại bằng những gì đã có, ghi rõ trong "checks" và "needs" phần nào chưa kiểm được vì thiếu ${label}; "needsAccess" ghi lại như cũ. Cuối câu trả lời LUÔN thêm ĐÚNG MỘT khối json đầy đủ như lần đầu.`
        : unlockPrompt(lg.paused) };
    }
    Object.assign(it, { state: 'queued', login: null, error: null });
    changed(it);
    queue.push(it.key);
    pump();
    return it;
  }

  // Your approval queues /analyze-boss-task. The BOSS status is never changed by the analysis (the task stays in Todo).
  function approve(key, { auto = false } = {}) {
    const it = need(key, 'pending', 'failed');
    Object.assign(it, { state: 'queued', error: null, note: null, auto, wantAuto: false });
    changed(it);
    queue.push(it.key);
    pump();
    return it;
  }

  function skip(key, reason) {
    const it = need(key, 'pending', 'failed', 'review', 'login');
    asks.get(key)?.abort();
    it.state = 'skipped';
    it.skipReason = reason ?? null;
    changed(it);
    hooks.finished?.(it, { reason: it.skipReason });
    return it;
  }

  function cancel(key) {
    const it = need(key, 'queued', 'analyzing');
    const i = queue.indexOf(key);
    if (i >= 0) queue.splice(i, 1);
    running.get(key)?.abort();
    if (it.state === 'queued') {
      Object.assign(it, { state: 'failed', error: 'Đã huỷ' });
      changed(it);
    }
    return it;
  }

  function finish(key) {
    const it = need(key, 'review');
    asks.get(key)?.abort();
    it.state = 'done';
    changed(it);
    hooks.finished?.(it, {});
    return it;
  }

  // Second approval: post exactly the text you approved.
  // Checks run before returning; the posting itself continues in the background (done: the returned promise).
  // attach: names of evidence files to send with the comment (screenshots in the task store folder, or steps.gif)
  // the comment you approve: text and evidence names checked (shared by the comment button and "code + comment")
  function checkComment(it, text, attach, { allowWaiting = false } = {}) {
    if (['posting', 'posted'].includes(it.comment?.state) || (!allowWaiting && it.comment?.state === 'waiting')) {
      throw Object.assign(new Error(it.comment.state === 'waiting' ? 'Comment đang chờ code DevHub kiểm xong' : 'Comment đã gửi hoặc đang gửi'), { status: 409 });
    }
    const body = String(text ?? '').trim();
    if (!body) throw Object.assign(new Error('Comment trống'), { status: 400 });
    const files = [...new Set(Array.isArray(attach) ? attach : [])].filter((n) => typeof n === 'string' && (EVIDENCE.test(n) || n === STEPS_GIF));
    if (files.length > MAX_ATTACH) throw Object.assign(new Error(`Tối đa ${MAX_ATTACH} file đính kèm`), { status: 400 });
    if (files.includes(STEPS_GIF) && (it.storeShots?.length ?? 0) < 2) throw Object.assign(new Error('Cần ít nhất 2 ảnh từng bước để ghép GIF'), { status: 400 });
    return { body, files };
  }

  function approveComment(key, text, code, attach = [], { fromDeploy = false } = {}) {
    const it = need(key, 'review');
    const { body, files } = checkComment(it, text, attach, { allowWaiting: fromDeploy });
    const html = commentHtml(body) + (files.length ? `<p><em>Đính kèm: ${files.map((f) => esc(evidenceLabel(f))).join('; ')}.</em></p>` : '');
    it.comment = { state: 'posting', text: body, html, attach: files };
    changed(it);
    // a comment never writes DevHub: the code goes live with its own button ("thêm code DevHub + comment")
    return { item: it, done: postComment(it, key, html) };
  }

  async function postComment(it, key, html) {
    const via = 'token';
    try {
      if (!client) throw new Error('Chưa có BOSS_TOKEN');
      // evidence first: if one upload fails nothing is posted, so the comment never goes out without what you ticked
      let attachments;
      const names = it.comment.attach ?? [];
      if (names.length) {
        const dir = shotDir(key);
        if (names.includes(STEPS_GIF)) await makeGif(dir, it.storeShots ?? []);
        const files = names.map((n) => ({ name: n, path: join(dir, n), mime: n.endsWith('.gif') ? 'image/gif' : n.endsWith('.mp4') ? 'video/mp4' : 'image/png' }));
        attachments = await uploadEvidence({ client, key, files, fetchImpl: uploadFetch });
      }
      const url = (await client.callTool('add_task_comment', { task: key, content: html, ...(attachments ? { attachments } : {}) }))?.webUrl ?? null;
      Object.assign(it.comment, { state: 'posted', via, url, at: now() });
      post({ title: 'Đã comment lên task', detail: names.length ? `kèm ${names.length} file` : '', task: key, app: it.app });
      if (handoff.enabled?.()) {
        changed(it);
        await handOff(it, key);
      }
    } catch (err) {
      Object.assign(it.comment, { state: 'failed', error: err.message });
      post({ level: 'attention', title: 'Comment lên task lỗi', detail: err.message, task: key, app: it.app });
    }
    changed(it);
    return it;
  }

  // ---- after the comment: the task goes to CS Review, your time is logged (30–60 min, once a day per task) ----
  const estimateMinutes = (it) => estimateFor(it, handoff.minMinutes ?? 30, handoff.maxMinutes ?? 60);
  async function handOff(it, key) {
    const h = { at: now() };
    it.handoff = h;
    // status: only from Todo / In Progress (Research, Add Backlog… set by someone are left alone)
    try {
      if (!handoff.status?.()) throw Object.assign(new Error('off'), { off: true });
      const { status } = await client.callTool('read_task', { task_id: key, fields: ['status'] });
      if (['Todo', 'In Progress'].includes(status)) {
        await client.callTool('update_task', { task: key, status: 'CS Review' });
        h.status = { state: 'moved', from: status };
        await auditBoss('update_task', { task: key, status: 'CS Review' });
      } else h.status = { state: 'kept', from: status };
    } catch (err) {
      h.status = err.off ? { state: 'off' } : { state: 'failed', error: err.message };
    }
    // worklog: not when you already logged on this task today (by hand or an earlier comment)
    try {
      const day = today();
      const [w, c] = await Promise.all([
        client.callTool('read_task_worklog', { task_id: key }),
        client.callTool('read_task_comments', { task_id: key, fields: ['author', 'isMine'] }),
      ]);
      const me = (c?.items ?? []).find((x) => x.isMine)?.author ?? null;
      const mineToday = (w?.items ?? []).filter((x) => me && x.author === me && String(x.loggedAt).slice(0, 10) === day);
      if (!me) h.log = { state: 'skipped', reason: 'không xác định được tên bạn trên BOSS' };
      else if (mineToday.length) h.log = { state: 'skipped', reason: `hôm nay bạn đã log ${mineToday.reduce((n, x) => n + (Number(x.minutes) || 0), 0)} phút cho task này` };
      else {
        const minutes = estimateMinutes(it);
        await client.callTool('log_time', { task: key, minutes, logged_date: day });
        h.log = { state: 'logged', minutes, day };
        await auditBoss('log_time', { task: key, minutes, logged_date: day });
      }
    } catch (err) {
      h.log = { state: 'failed', error: err.message };
    }
    const bits = [h.status?.state === 'moved' ? `${h.status.from} → CS Review` : h.status?.state === 'kept' ? `giữ status ${h.status.from}` : h.status?.state === 'off' ? 'không đổi status (bạn tự chuyển)' : `chuyển status lỗi: ${h.status?.error}`,
      h.log?.state === 'logged' ? `log ${h.log.minutes} phút` : h.log?.state === 'skipped' ? `không log: ${h.log.reason}` : `log time lỗi: ${h.log?.error}`];
    post({ level: [h.status?.state, h.log?.state].includes('failed') ? 'attention' : 'info', title: 'Sau comment', detail: bits.join(' · '), task: key, app: it.app });
    changed(it);
  }
  // the app's own BOSS writes go to the same actions log as Claude's (history, "bạn đụng", follow)
  async function auditBoss(tool, input) {
    if (!logsDir) return;
    await appendFile(join(logsDir, 'actions.jsonl'), `${JSON.stringify({ ts: now(), session: 'support-agent', tool: `mcp__claude_ai_BOSS-SBC__${tool}`, input })}\n`).catch(() => {});
  }

  // ---- one click "Duyệt & thêm code DevHub": a new DevHub version with the code active, checked on the real store,
  // restored to the previous version when it breaks the page. Your click is the confirmation (no commented step).
  const audit = async (what, data) => {
    if (!logsDir) return;
    await appendFile(join(logsDir, 'actions.jsonl'), `${JSON.stringify({ ts: now(), session: 'support-agent', tool: `devhub:${what}`, input: data })}\n`).catch(() => {});
  };
  // comment: {text, attach} → "Duyệt: thêm code DevHub + comment": the comment goes out by itself only when the code
  // is on the store and the real-store check says the bug is gone; any other outcome keeps it (held) for you
  function deployDevhub(key, code, { force = false, comment = null } = {}) {
    const it = need(key, 'review');
    const withComment = comment && typeof comment === 'object' ? checkComment(it, comment.text, comment.attach) : null;
    const dh = it.analysis?.devhub;
    if (!dh?.code) throw Object.assign(new Error('Phân tích không đề xuất code DevHub'), { status: 400 });
    if (['running', 'deploying', 'checking', 'restoring'].includes(it.devhub?.state)) throw Object.assign(new Error('Đang ghi DevHub'), { status: 409 });
    if (['live', 'live-unverified', 'live-unchecked'].includes(it.devhub?.state) && !force) throw Object.assign(new Error('Code đã chạy trên store: khôi phục trước nếu muốn thêm lại'), { status: 409 });
    if (typeof code === 'string' && code.trim()) dh.code = code;
    if (['failed', 'not-reproduced'].includes(it.trial?.state) && it.trial.code === norm(dh.code) && !force) {
      throw Object.assign(new Error(`Thử fix chưa đạt (${it.trial.note ?? it.trial.state}): bấm "Vẫn thêm" nếu chắc`), { status: 409, needsForce: true });
    }
    it.devhub = { state: 'deploying', mode: 'live', startedAt: now() };
    if (withComment) it.comment = { state: 'waiting', text: withComment.body, attach: withComment.files };
    changed(it);
    const done = deployLive(it, key).then(async () => {
      if (!withComment || it.comment?.state !== 'waiting') return it;
      const d = it.devhub ?? {};
      if (d.state === 'live') {
        // your evidence + the real store before/after (screenshots and videos), at most MAX_ATTACH files
        const live = d.shotsProve?.ok ? (it.liveFiles ?? []).filter((n) => EVIDENCE.test(n)) : [];
        const attach = [...new Set([...withComment.files, ...live])].slice(0, MAX_ATTACH);
        try {
          return await approveComment(key, withComment.body, undefined, attach, { fromDeploy: true }).done;
        } catch (err) {
          Object.assign(it.comment, { state: 'held', reason: `Không đăng được comment: ${err.message}` });
        }
      } else {
        const why = { 'live-unverified': 'code đã chạy nhưng store thật chưa thấy hết lỗi', 'live-unchecked': 'code đã chạy nhưng chưa kiểm tự động được',
          reverted: 'code gây lỗi trên store thật nên đã khôi phục version cũ', failed: 'ghi DevHub lỗi', skipped: 'không ghi DevHub', unknown: 'chưa rõ DevHub đã lưu chưa' }[d.state] ?? `DevHub ${d.state}`;
        Object.assign(it.comment, { state: 'held', reason: `Chưa đăng comment: ${why}. Xem lại (sửa comment nếu cần) rồi tự đăng.` });
        post({ level: 'attention', title: 'Chưa đăng comment', detail: why, task: key, app: it.app });
      }
      changed(it);
      return it;
    });
    return { item: it, done };
  }

  async function deployLive(it, key) {
    const dh = it.analysis.devhub;
    const d = it.devhub;
    try {
      const gate = await devhubBlocker(it);
      if (gate.reason) {
        Object.assign(d, { state: 'skipped', detail: gate.reason, at: now() });
        post({ level: 'attention', title: 'Không ghi DevHub', detail: gate.reason, task: key, app: it.app });
        return it;
      }
      const app = APP_HANDLES[gate.app];
      const test = dh.test ?? {};
      const url = testUrl(it, gate.domain, test);
      const dir = shotDir(key);
      await mkdir(dir, { recursive: true });
      // 1. the real store before: screenshot + video + the check (still wrong = the bug is there)
      const look = (name, video, label) => probe({ url, check: test.check || null, ready: test.ready, chromeBin, shotPath: join(dir, `${name}.png`), videoBase: join(dir, video), ...shotOpts(it, test, label, url) })
        .catch((e) => ({ loaded: false, error: e.message, errors: [], check: null }));
      const before = await look('live-before', 'live-before', 'STORE THẬT TRƯỚC khi thêm code');
      // 2. the new version, code active
      const block = liveBlock(key, dh.purpose, dh.code, today());
      post({ title: 'Đang thêm code vào DevHub (chạy luôn)', detail: gate.domain, task: key, app: it.app });
      let saved;
      try {
        saved = await deployBlock({ client, app, domain: gate.domain, key, block, message: `[${key}] support-agent: ${String(dh.purpose ?? 'fix').slice(0, 120)}` });
      } catch (err) {
        if (err.saved) Object.assign(d, { state: 'unknown', detail: err.message, previousVersion: err.previousVersion ?? null, at: now() });
        else Object.assign(d, { state: 'failed', detail: err.message, at: now() });
        if (typeof err.old === 'string') await writeFile(join(dir, 'devhub-before.js'), err.old).catch(() => {});
        post({ level: 'attention', title: 'Ghi DevHub lỗi', detail: err.message, task: key, app: it.app });
        return it;
      }
      await writeFile(join(dir, 'devhub-before.js'), saved.old);
      await audit('save', { domain: gate.domain, app, task: key, previousVersion: saved.previousVersion, version: saved.version, replaced: saved.replaced });
      Object.assign(d, { state: 'checking', domain: gate.domain, app, block, previousVersion: saved.previousVersion, version: saved.version, replaced: saved.replaced,
        before: { check: before.check ?? null, errors: before.errors?.length ?? 0, password: !!before.password, video: before.video?.path ? basename(before.video.path) : null } });
      changed(it);
      // 3. the real store after, a few times (DevHub reaches the store through the app/CDN)
      const checkable = Boolean(test.check) && !before.password && before.loaded !== false;
      const known = new Set([...(before.errors ?? []), ...(it.trial?.beforeErrors ?? [])]);
      let after = null;
      for (const wait of checkable ? liveDelays : liveDelays.slice(0, 1)) {
        await new Promise((r) => setTimeout(r, wait));
        after = await look('live', 'live-after', 'STORE THẬT SAU khi thêm code');
        if (!checkable || after.check === true) break;
      }
      const fresh = [...new Set((after?.errors ?? []).filter((e) => !known.has(e)))];
      const broken = !after || after.loaded === false || (checkable && after.checkError && !before.checkError);
      const proof = { after: { check: after?.check ?? null, errors: fresh.length, video: after?.video?.path ? basename(after.video.path) : null },
        shotsProve: shotProof(before, after, test) };
      if (fresh.length || broken) {
        // 4. it breaks the page: back to the previous version right away
        Object.assign(d, { state: 'restoring', ...proof, newErrors: fresh });
        changed(it);
        const r = await restoreBlock({ client, app, domain: gate.domain, previousVersion: saved.previousVersion, old: saved.old });
        await audit('restore', { domain: gate.domain, app, task: key, to: saved.previousVersion, verified: r.verified });
        Object.assign(d, { state: 'reverted', note: `${broken ? 'Trang không mở/kiểm tra được' : `Code gây ${fresh.length} lỗi console mới`} trên store thật: đã khôi phục ${saved.previousVersion != null ? `version ${saved.previousVersion}` : 'code cũ'}${r.verified === false ? ' (đọc lại chưa khớp: xem DevHub)' : ''}`, at: now() });
        post({ level: 'attention', title: 'Đã khôi phục DevHub vì code gây lỗi', detail: fresh[0] ?? d.note, task: key, app: it.app });
      } else if (!checkable) {
        Object.assign(d, { state: 'live-unchecked', ...proof, note: before.password ? 'Store có mật khẩu: không kiểm tự động được, xem lại rồi bấm Khôi phục nếu sai' : 'Không có bài kiểm tra tự động: xem ảnh/video, sai thì bấm Khôi phục', at: now() });
        post({ level: 'attention', title: 'Đã thêm code DevHub, chưa kiểm tự động', task: key, app: it.app });
      } else if (after.check === true) {
        Object.assign(d, { state: 'live', ...proof, note: `Store thật: ${before.check === true ? 'trước khi thêm cũng đã đúng (không tái hiện được lỗi); ' : ''}hết lỗi, không có lỗi console mới`, at: now() });
        post({ title: 'Code DevHub đã chạy trên store, hết lỗi', task: key, app: it.app });
      } else {
        Object.assign(d, { state: 'live-unverified', ...proof, note: `Sau ${liveDelays.length} lần kiểm tra store thật vẫn chưa thấy hết lỗi (có thể cache): xem lại, sai thì bấm Khôi phục`, at: now() });
        post({ level: 'attention', title: 'Đã thêm code DevHub nhưng chưa thấy hết lỗi', task: key, app: it.app });
      }
    } catch (err) {
      Object.assign(d, { state: d.version != null ? 'unknown' : 'failed', detail: err.message, at: now() });
      post({ level: 'attention', title: 'Thêm code DevHub lỗi', detail: err.message, task: key, app: it.app });
    } finally {
      await storeShots(it);
      changed(it);
    }
    return it;
  }

  // back to the version before your approval (button on the card)
  function restoreDevhub(key, { by = 'user', why = null } = {}) {
    const it = by === 'user' ? need(key, 'review') : items.get(key);
    const d = it.devhub;
    if (d?.mode !== 'live' || !['live', 'live-unverified', 'live-unchecked', 'unknown'].includes(d.state) || !d.domain) throw Object.assign(new Error('Không có code vừa thêm để khôi phục'), { status: 409 });
    d.state = 'restoring';
    changed(it);
    const done = (async () => {
      try {
        const old = await readFile(join(shotDir(key), 'devhub-before.js'), 'utf8').catch(() => null);
        if (d.previousVersion == null && old == null) throw new Error('Không còn bản code cũ để khôi phục: xem DevHub');
        const r = await restoreBlock({ client, app: d.app, domain: d.domain, previousVersion: d.previousVersion, old });
        await audit('restore', { domain: d.domain, app: d.app, task: key, to: d.previousVersion, verified: r.verified, by });
        Object.assign(d, { state: 'reverted', note: `${by === 'user' ? 'Bạn đã khôi phục' : `App tự khôi phục (${why ?? 'kiểm lại không đạt'})`} ${d.previousVersion != null ? `version ${d.previousVersion}` : 'code cũ'}${r.verified === false ? ' (đọc lại chưa khớp: xem DevHub)' : ''}`, at: now() });
        post({ level: by === 'user' ? 'info' : 'attention', title: by === 'user' ? 'Đã khôi phục DevHub' : 'App đã tự khôi phục DevHub', detail: why ?? '', task: key, app: it.app });
      } catch (err) {
        Object.assign(d, { state: 'unknown', detail: `Khôi phục lỗi: ${err.message}`, at: now() });
        post({ level: 'attention', title: 'Khôi phục DevHub lỗi', detail: err.message, task: key, app: it.app });
      }
      changed(it);
      return it;
    })();
    return { item: it, done };
  }

  // Append the proposed code to DevHub, commented out (CHỜ XÁC NHẬN); the existing code is kept as is.
  function approveDevhub(key, code) {
    const it = need(key, 'review');
    if (!it.analysis?.devhub) throw Object.assign(new Error('Phân tích không đề xuất code DevHub'), { status: 400 });
    if (['running', 'written'].includes(it.devhub?.state)) throw Object.assign(new Error('DevHub đã ghi hoặc đang ghi'), { status: 409 });
    if (typeof code === 'string' && code.trim()) it.analysis.devhub.code = code;
    it.devhub = { state: 'running', startedAt: now() };
    changed(it);
    return { item: it, done: writeDevhub(it, key) };
  }

  // Why DevHub must not be written for this task, or null.
  async function devhubBlocker(it) {
    const app = APP_HANDLES[it.app] ? it.app : it.analysis?.app;
    const domain = String(it.analysis?.store ?? '').trim().toLowerCase();
    if (!APP_HANDLES[app]) return { reason: 'Không rõ task thuộc app nào' };
    if (!devhubApps.includes(app)) return { reason: `Chưa bật ghi DevHub cho ${app}: chưa xác minh lưu DevHub của app này không ghi vào theme khách (DEVHUB_APPS)` };
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) return { reason: 'Phân tích không có domain .myshopify.com của store' };
    if (app === 'Lock') {
      const v = await probeStore(domain).catch(() => 'unknown');
      if (v === 'legacy') return { reason: 'Store dùng Lock bản cũ: lưu DevHub sẽ làm app ghi snippet vào theme khách' };
      if (v !== 'v2') return { reason: 'Không xác định được Lock bản v2 (storefront không mở được hoặc có mật khẩu)' };
    }
    return { app, domain };
  }

  async function writeDevhub(it, key) {
    try {
      const gate = await devhubBlocker(it);
      if (gate.reason) {
        it.devhub = { state: 'skipped', detail: gate.reason, at: now() };
        post({ level: 'attention', title: 'Không ghi DevHub', detail: gate.reason, task: key, app: it.app });
        return it;
      }
      const block = devhubBlock(key, it.analysis.devhub.purpose, it.analysis.devhub.code, today());
      post({ title: 'Đang thêm code vào DevHub (dạng comment)', detail: gate.domain, task: key, app: it.app });
      const r = await runner.run({ prompt: devhubPrompt({ key, appHandle: APP_HANDLES[gate.app], domain: gate.domain, block }), profile: 'devhub' });
      const { data, report } = extractJson(r.text);
      let state = ['written', 'skipped'].includes(data?.status) ? data.status : 'failed';
      let detail = data?.detail ?? '';
      if (state === 'written' && data.verified !== true) {
        state = 'unknown';
        detail = `Đã lưu nhưng không xác nhận được code cũ còn nguyên: xem DevHub${data.previousVersion != null ? `, khôi phục được version ${data.previousVersion}` : ''}. ${detail}`;
      }
      it.devhub = { state, detail, block, domain: gate.domain, previousVersion: data?.previousVersion ?? null, version: data?.version ?? null, report, at: now() };
      post({ level: state === 'written' ? 'info' : 'attention', title: state === 'written' ? 'Đã thêm code DevHub, chờ xác nhận bỏ comment' : 'Không ghi DevHub', detail, task: key, app: it.app });
      if (state === 'written' && it.trial?.code !== blockCode(block)) autoTrial(it); // you edited the code: try what DevHub now holds
    } catch (err) {
      it.devhub = { state: 'failed', error: err.message, at: now() };
      post({ level: 'attention', title: 'Ghi DevHub lỗi', detail: err.message, task: key, app: it.app });
    } finally {
      changed(it);
    }
    return it;
  }

  // ---- try the fix on the storefront (nothing saved), then enable it for real ----
  const storeOf = (it) => {
    const d = String(it.analysis?.store ?? it.devhub?.domain ?? '').trim().toLowerCase();
    return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(d) ? d : null;
  };
  const shotDir = (key) => join(logsDir ?? join(tmpdir(), 'support-agent-trials'), 'store', key);
  // themeId: the code only runs on that theme (unpublished theme → preview_theme_id, so the picture shows the code)
  const pageUrl = (domain, path, themeId = null) => {
    const p = String(path ?? '/').trim() || '/';
    if (!p.startsWith('/') || p.startsWith('//')) throw Object.assign(new Error('Đường dẫn phải bắt đầu bằng / (chỉ path, không có domain)'), { status: 400 });
    const u = `https://${domain}${p}`;
    return themeId ? `${u}${u.includes('?') ? '&' : '?'}preview_theme_id=${themeId}` : u;
  };
  // the theme the code is written for: test.themeId, or the id the code itself checks (Shopify.theme.id !== 123…)
  const THEME_IN_CODE = /Shopify\.theme\.id\s*[!=]==?\s*['"]?(\d{6,})|['"]?(\d{6,})['"]?\s*[!=]==?\s*(?:window\.)?Shopify\.theme\.id/;
  const themeOf = (it, test = it.analysis?.devhub?.test ?? {}) => {
    const t = String(test.themeId ?? '').trim();
    if (/^\d{6,}$/.test(t)) return t;
    const m = THEME_IN_CODE.exec(String(it.analysis?.devhub?.code ?? ''));
    return m ? m[1] ?? m[2] : null;
  };
  const testUrl = (it, domain, test) => pageUrl(domain, test.path || '/', themeOf(it, test));
  // what every probe of a task gets: the element to show, the steps before it, the caption written on the picture
  const shotOpts = (it, test, label, url) => ({
    shot: typeof test.shot === 'string' && test.shot.trim() ? test.shot.trim() : null,
    steps: Array.isArray(test.steps) ? test.steps.slice(0, 6) : null,
    caption: `${label} · ${it.key} · ${new URL(url).pathname} · theme ${themeOf(it, test) ?? 'đang live'}`,
  });
  // the code that would run: what DevHub holds once written, otherwise the proposal
  const norm = (code) => blockCode(devhubBlock('K', '', code, ''));
  const codeToRun = (it) => (it.devhub?.block && it.devhub.mode !== 'live' ? blockCode(it.devhub.block) : norm(it.analysis?.devhub?.code ?? ''));

  function autoTrial(it) {
    if (it.state !== 'review' || !it.analysis?.devhub?.code || !it.analysis.devhub.test?.check || !storeOf(it)) return;
    try {
      tryFix(it.key, {});
    } catch {
      // a manual try will show the reason
    }
  }

  // edits: {code, path, check, ready} from the card; code only while DevHub is not written yet
  function tryFix(key, edits = {}) {
    const it = need(key, 'review');
    const dh = it.analysis?.devhub;
    if (!dh) throw Object.assign(new Error('Phân tích không đề xuất code DevHub'), { status: 400 });
    if (it.trial?.state === 'running') throw Object.assign(new Error('Đang thử'), { status: 409 });
    const domain = storeOf(it);
    if (!domain) throw Object.assign(new Error('Phân tích không có domain .myshopify.com của store'), { status: 400 });
    if (typeof edits.code === 'string' && edits.code.trim() && !it.devhub?.block) dh.code = edits.code;
    const test = { ...(dh.test ?? {}) };
    for (const f of ['path', 'check', 'ready', 'shot', 'themeId']) if (typeof edits[f] === 'string') test[f] = edits[f].trim() || null;
    if (!test.check) throw Object.assign(new Error('Chưa có biểu thức kiểm tra (true = hết lỗi)'), { status: 400 });
    const url = testUrl(it, domain, test);
    dh.test = test;
    const code = codeToRun(it);
    it.trial = { state: 'running', url, code, startedAt: now() };
    changed(it);
    const done = (async () => {
      try {
        // Solution prints DevHub code inside script#bss-b2b-customize before the app starts (installation hooks
        // must be there), so the code is tried at that spot; other apps: run after the page loads
        const injectAt = (APP_HANDLES[it.app] ? it.app : it.analysis?.app) === 'Solution' ? 'hook' : 'after';
        const { shot, steps } = shotOpts(it, test, '', url);
        const r = await trial({ url, code, check: test.check, ready: test.ready, dir: shotDir(key), chromeBin, injectAt, shot, steps,
          caption: `${key} · ${new URL(url).pathname} · theme ${themeOf(it, test) ?? 'đang live'}` });
        const brief = (x) => x && { check: x.check, checkError: x.checkError, errors: x.errors.length, blocked: x.blocked, finalUrl: x.finalUrl };
        it.trial = { state: r.verdict, note: r.note, url, code, before: brief(r.before), after: brief(r.after), beforeErrors: r.before?.errors ?? [],
          newErrors: r.newErrors ?? [], at: now(), shots: ['trial-before.png', r.after ? 'trial-after.png' : null].filter(Boolean),
          proof: r.proof ?? { ok: false, why: 'không rõ' } };
        post({ level: r.verdict === 'passed' ? 'info' : 'attention', title: r.verdict === 'passed' ? 'Thử fix trên store: hết lỗi' : 'Thử fix trên store: chưa đạt', detail: r.note, task: key, app: it.app });
      } catch (err) {
        it.trial = { state: 'unknown', note: `Không thử được: ${err.message}`, url, code, at: now() };
      }
      changed(it);
      considerAuto(it);
      return it;
    })();
    return { item: it, done };
  }

  // Your confirmation: uncomment exactly this task's block in DevHub, check the live store, put the comment back if it breaks the page.
  function enableDevhub(key, { force = false } = {}) {
    const it = need(key, 'review');
    const d = it.devhub;
    if (d?.state !== 'written' || !d.block) throw Object.assign(new Error('Code chưa được thêm vào DevHub'), { status: 409 });
    if (['enabling', 'checking', 'reverting', 'live'].includes(d.live?.state)) throw Object.assign(new Error('Code đã bật hoặc đang bật'), { status: 409 });
    const tried = it.trial?.state === 'passed' && it.trial.code === blockCode(d.block);
    if (!tried && !force) throw Object.assign(new Error('Chưa thử fix thành công với đúng code trong DevHub'), { status: 409 });
    d.live = { state: 'enabling', tried, startedAt: now() };
    changed(it);
    return { item: it, done: goLive(it, key) };
  }

  async function swapBlock(it, key, gate, from, to, why) {
    const r = await runner.run({ prompt: devhubReplacePrompt({ key, appHandle: APP_HANDLES[gate.app], domain: gate.domain, from, to, why }), profile: 'devhub' });
    const { data } = extractJson(r.text);
    if (data?.status !== 'done') throw new Error(data?.detail || `DevHub: ${data?.status ?? 'không rõ kết quả'}`);
    if (data.verified !== true) throw Object.assign(new Error(`Đã lưu nhưng không xác nhận được phần còn lại giữ nguyên: xem DevHub${data.previousVersion != null ? `, restore được version ${data.previousVersion}` : ''}`), { unverified: true });
    return data;
  }

  async function goLive(it, key) {
    const d = it.devhub;
    try {
      const gate = await devhubBlocker(it);
      if (gate.reason) {
        d.live = { state: 'failed', note: gate.reason, at: now() };
        return it;
      }
      const on = enableBlock(d.block, today());
      const saved = await swapBlock(it, key, gate, d.block, on, 'bật code (bỏ comment block CHỜ XÁC NHẬN)');
      d.live = { ...d.live, state: 'checking', enabledBlock: on, previousVersion: saved.previousVersion ?? null, version: saved.version ?? null };
      changed(it);
      post({ title: 'Đã bật code DevHub, đang kiểm tra store thật', task: key, app: it.app });
      const test = it.analysis?.devhub?.test;
      if (!test?.check) {
        d.live = { ...d.live, state: 'live-unverified', note: 'Không có biểu thức kiểm tra: tự xem lại store', at: now() };
        return it;
      }
      // DevHub reaches the storefront through app metafields/CDN: allow a short delay
      const known = new Set(it.trial?.beforeErrors ?? []);
      let last = null;
      for (const wait of liveDelays) {
        await new Promise((r) => setTimeout(r, wait));
        const url = testUrl(it, gate.domain, test);
        last = await probe({ url, check: test.check, ready: test.ready, chromeBin, shotPath: join(shotDir(key), 'live.png'), ...shotOpts(it, test, 'STORE THẬT SAU khi bật code', url) });
        if (last.check === true) break;
      }
      const fresh = [...new Set((last?.errors ?? []).filter((e) => !known.has(e)))];
      d.live = { ...d.live, shotsProve: shotProof({ check: it.trial?.before?.check ?? null }, last, test) };
      if (last?.check === true && !fresh.length) {
        d.live = { ...d.live, state: 'live', note: 'Store thật: hết lỗi, không có lỗi console mới', newErrors: [], at: now(), shot: 'live.png' };
        post({ title: 'Code DevHub đã chạy trên store, hết lỗi', task: key, app: it.app });
      } else if (fresh.length) {
        // the page breaks with the code: comment the block back right away (autofix-boss 3B-xác nhận step 3)
        d.live = { ...d.live, state: 'reverting', newErrors: fresh, shot: 'live.png' };
        changed(it);
        await swapBlock(it, key, gate, on, d.block, 'comment lại block vì gây lỗi trên store');
        d.live = { ...d.live, state: 'reverted', note: `Code gây ${fresh.length} lỗi console mới trên store thật: đã comment lại block`, at: now() };
        post({ level: 'attention', title: 'Đã tắt lại code DevHub vì gây lỗi', detail: fresh[0], task: key, app: it.app });
      } else {
        d.live = { ...d.live, state: 'live-unverified', note: `Đã bật, nhưng sau ${liveDelays.length} lần kiểm tra store vẫn chưa thấy hết lỗi (có thể cache): xem lại`, newErrors: [], at: now(), shot: last ? 'live.png' : null };
        post({ level: 'attention', title: 'Đã bật code DevHub nhưng chưa thấy hết lỗi', task: key, app: it.app });
      }
    } catch (err) {
      d.live = { ...d.live, state: err.unverified ? 'unknown' : 'failed', note: err.message, at: now() };
      post({ level: 'attention', title: 'Bật code DevHub lỗi', detail: err.message, task: key, app: it.app });
    } finally {
      changed(it);
    }
    return it;
  }

  // Chat on a review card: your question goes to the same analysis session (read only).
  // A reply that changes the conclusion carries a new json block, which replaces the analysis
  // and the drafts that are not sent yet. Checks run before returning; done: the reply.
  const asks = new Map(); // key → AbortController
  function ask(key, text) {
    const it = need(key, 'review');
    const q = String(text ?? '').trim();
    if (!q) throw Object.assign(new Error('Câu hỏi trống'), { status: 400 });
    if (it.asking) throw Object.assign(new Error('Claude đang trả lời câu trước'), { status: 409 });
    if (!it.sessionId) throw Object.assign(new Error('Không có phiên phân tích để hỏi tiếp'), { status: 400 });
    it.chat = [...(it.chat ?? []), { role: 'user', text: q, at: now() }];
    it.asking = true;
    changed(it);
    return { item: it, done: reply(it, q) };
  }

  // screenshots the specialist took step by step on the store (step-01-….png in the task's store folder)
  async function storeShots(it) {
    const names = await readdir(shotDir(it.key)).catch(() => []);
    it.storeShots = names.filter((n) => /^step-\d{2}[a-z0-9-]{0,60}\.png$/.test(n)).sort().slice(0, 30);
    it.liveFiles = names.filter((n) => /^(live-before\.png|live\.png|(live-before|live-after)\.(mp4|gif))$/.test(n)).sort();
  }

  // "needsAccess" in the analysis → one "Cần bạn quyết" line with what the specialist could not open
  function accessEscalation(it) {
    const a = it.analysis?.needsAccess;
    it.escalations = (it.escalations ?? []).filter((e) => e.kind !== 'needs-access');
    if (!a || typeof a !== 'object' || !a.kind) return;
    const what = { 'customer-login': 'cần đăng nhập tài khoản khách', 'admin-login': 'chưa vào được Shopify admin', 'sentry-login': 'Sentry cần đăng nhập', 'gmail-login': 'Gmail cần đăng nhập', 'partners-login': 'Shopify Partners cần đăng nhập' }[a.kind] ?? 'storefront có password';
    it.escalations.push({ kind: 'needs-access', text: `${a.store ?? 'store'} ${what}: ${a.why ?? 'chưa kiểm tra được trên store'}`, access: a });
  }

  // Báo sớm (27/11/2026): the storefront has a password and the task/comments/Crisp do not seem to give one → ask you at
  // the start, not after the analysis. A password you give while it runs is kept in memory only and sent to the same
  // session as soon as the specialist asks for it (needsAccess storefront-password).
  const earlyPw = new Map();
  function earlyAccess(it, d) {
    it.accessEarly = null;
    const p = it.shopProfile;
    if (!p?.password) return;
    const text = [d?.task?.description ?? '', JSON.stringify(d?.comments ?? []), JSON.stringify(d?.crisp ?? [])].join('\n');
    const given = /pass(word|code)?\s*[:=：]|mật khẩu|mat khau|pw\s*[:=]/i.test(text);
    it.accessEarly = { kind: 'storefront-password', store: p.domain, at: now(), given };
    if (!given) post({ level: 'attention', title: 'Storefront đang đặt password', detail: `${p.domain}: task/Crisp chưa thấy password. Nhập password ở thẻ task để chuyên gia kiểm được store (app không lưu).`, task: it.key, app: it.app });
  }
  function giveEarlyPassword(key, password) {
    const it = need(key, 'queued', 'analyzing', 'review');
    const pw = typeof password === 'string' && password.trim() ? password.trim().slice(0, 200) : null;
    if (!pw) throw Object.assign(new Error('Chưa nhập password'), { status: 400 });
    if (it.state === 'review') return unlock(key, { password: pw }).item;
    earlyPw.set(key, pw);
    it.accessEarly = { ...(it.accessEarly ?? { kind: 'storefront-password' }), received: now() };
    changed(it);
    return it;
  }
  function useEarlyPassword(it) {
    const pw = earlyPw.get(it.key);
    earlyPw.delete(it.key);
    if (!pw || it.analysis?.needsAccess?.kind !== 'storefront-password' || !it.sessionId) return;
    post({ title: 'Gửi password đã nhập sớm cho chuyên gia', task: it.key, app: it.app });
    try { unlock(it.key, { password: pw }); } catch {}
  }

  // Your answer to it: the storefront password (sent to the same session, never saved here), or "I unlocked it in my Chrome".
  function unlock(key, { password = null } = {}) {
    const it = need(key, 'review');
    const access = it.analysis?.needsAccess;
    if (!access?.kind) throw Object.assign(new Error('Phân tích không cần mở khoá store'), { status: 400 });
    if (it.asking) throw Object.assign(new Error('Claude đang trả lời câu trước'), { status: 409 });
    if (!it.sessionId) throw Object.assign(new Error('Không có phiên phân tích để làm tiếp'), { status: 400 });
    const pw = typeof password === 'string' && password.trim() ? password.trim().slice(0, 200) : null;
    it.chat = [...(it.chat ?? []), { role: 'user', at: now(),
      text: pw ? `Gửi password storefront ${access.store ?? ''} cho chuyên gia (app không lưu password)` : `Tôi đã ${{ 'customer-login': 'đăng nhập tài khoản khách', 'admin-login': 'đăng nhập admin' }[access.kind] ?? 'mở khoá store'} trong Chrome, kiểm tra lại giúp` }];
    it.asking = true;
    changed(it);
    return { item: it, done: reply(it, unlockPrompt(access, { password: pw }), { hide: pw }) };
  }

  async function reply(it, q, { hide = null } = {}) {
    const ac = new AbortController();
    asks.set(it.key, ac);
    try {
      await prepareLogs(it.key);
      const r = await runner.run({ prompt: q, profile: 'analyze', appendSystem: askRules({ title: it.title }), resume: it.sessionId, signal: ac.signal });
      // a password you gave never ends up in the saved card, even if the reply repeats it
      const { data, report } = extractJson(hide ? r.text.split(hide).join('•••') : r.text);
      if (r.sessionId) it.sessionId = r.sessionId;
      const denials = hide ? JSON.parse(JSON.stringify(r.denials ?? []).split(JSON.stringify(hide).slice(1, -1)).join('•••')) : r.denials ?? [];
      const msg = { role: 'assistant', text: report, at: now(), costUsd: r.costUsd ?? null, updated: [], denials };
      if (data && typeof data === 'object') {
        const old = it.analysis ?? {};
        // the model's rating goes to modelConfidence; the app sets confidence from the evidence again
        const said = data.confidence;
        delete data.confidence;
        it.analysis = { ...old, ...data, ...(said ? { modelConfidence: said } : {}) };
        for (const f of ['summary', 'rootCause', 'solution', 'comment', 'checks']) if (data[f] !== undefined && JSON.stringify(data[f]) !== JSON.stringify(old[f])) msg.updated.push(f);
        if (old.review && msg.updated.some((f) => ['rootCause', 'solution'].includes(f))) it.analysis.changedAfterReview = true;
        scoreAnalysis(it.analysis, { storefront: !!it.analysis.intake?.storefront, shots: it.storeShots?.length ?? 0 });
        if (data.comment && !['posting', 'posted'].includes(it.comment?.state)) it.comment = { state: 'draft', text: draftOf(it.analysis) };
        if (data.devhub !== undefined && !['running', 'written'].includes(it.devhub?.state)) {
          if (JSON.stringify(data.devhub) !== JSON.stringify(old.devhub ?? null)) msg.updated.push('devhub');
          it.devhub = data.devhub?.code ? { state: 'proposed' } : null;
          if (msg.updated.includes('devhub')) {
            it.trial = null;
            queueMicrotask(() => autoTrial(it));
          }
        }
        it.error = null;
        accessEscalation(it);
      }
      it.costUsd = (it.costUsd ?? 0) + (r.costUsd ?? 0);
      await storeShots(it);
      it.chat.push(msg);
      post({ level: 'attention', title: msg.updated.length ? 'Claude đã cập nhật kết quả phân tích' : 'Claude đã trả lời', detail: report.slice(0, 160), task: it.key, app: it.app });
    } catch (err) {
      it.chat.push({ role: 'error', text: err.message, at: now() });
    } finally {
      asks.delete(it.key);
      it.asking = false;
      changed(it);
    }
    return it;
  }

  function stopAsk(key) {
    const it = need(key);
    asks.get(key)?.abort();
    return it;
  }

  const setAutoAnalyze = (on) => {
    auto = Boolean(on);
    autoStart();
  };
  const setDailyBudget = (usd) => {
    daily = usd == null ? null : Number(usd);
    autoStart();
  };
  const budget = () => ({ dailyUsd: daily, spentUsd: spentToday() });
  const autoAnalyzeOn = () => auto;
  return { estimateMinutes, stopAuto, autopilotTick, setAutoAnalyze, setDailyBudget, budget, autoAnalyzeOn, load, list, offer, approve, reanalyze, refer, loginContinue, giveEarlyPassword, skip, cancel, finish, approveComment, approveDevhub, tryFix, enableDevhub, deployDevhub, restoreDevhub, ask, unlock, stopAsk, shotDir, get: (k) => items.get(k) };
}

// Lock bản cũ in <script id="bss-ltap-hide-price"> từ snippet theme (b2b-login-access-management-api theme.service.ts).
export async function probeLockStore(domain, fetchImpl = fetch) {
  const res = await fetchImpl(`https://${domain}/`, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok || /\/password/.test(new URL(res.url || `https://${domain}/`).pathname)) return 'unknown';
  const html = await res.text();
  if (html.includes('bss-ltap-hide-price')) return 'legacy';
  return /Shopify\.shop|cdn\.shopify\.com/.test(html) ? 'v2' : 'unknown';
}
