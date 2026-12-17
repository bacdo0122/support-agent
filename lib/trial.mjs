// Tries a DevHub fix on the customer's storefront without saving anything: a throwaway headless Chrome
// (own empty profile) loads the page, optionally runs the proposed code in that local tab only, then reads
// a check expression and takes a screenshot. Every request other than GET/HEAD/OPTIONS is blocked, so neither
// the page nor the code can change the store (cart, customer, forms).

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { framesToVideo } from './video.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

async function launch(bin) {
  const profile = await mkdtemp(join(tmpdir(), 'trial-chrome-'));
  const child = spawn(bin, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--mute-audio', '--window-size=1366,900',
    'about:blank',
  ], { stdio: 'ignore', detached: true }); // own process group: renderer/GPU children go with it
  const exited = new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
  const close = async () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
    await Promise.race([exited, sleep(5000)]);
    await sleep(200); // let the killed children release the profile
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  };
  try {
    for (let i = 0; i < 100; i++) {
      const port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      const [p, path] = port.split('\n');
      if (p && path) return { url: `ws://127.0.0.1:${p}${path}`, close };
      if (child.exitCode !== null) throw new Error(`Chrome thoát ngay (${child.exitCode})`);
      await sleep(100);
    }
    throw new Error('Không mở được Chrome headless');
  } catch (err) {
    await close();
    throw err;
  }
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('Không kết nối được Chrome'));
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const n = ++id;
    waiting.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  return { ready, send, on: (fn) => listeners.add(fn), close: () => ws.close() };
}

// ---- proof screenshots: what the shot must show, not just the top of the page ----
// Popups the store shows to a fresh browser (cookie consent, newsletter, promo/discount popups, Shopify preview bar,
// a dimmed backdrop) are hidden in this tab only (display:none, nothing clicked, no request), except BSS elements, our
// caption and the element the shot is about. Promo popups often open a few seconds after load or on scroll (03/12/2026,
// 6222: a Christmas popup over /cart), so the first call also leaves an observer that hides any that come later, and
// probePage calls it again right before the picture. Returns how many were hidden in this tab so far.
export const OVERLAY_JS = (shotSel) => `(() => {
  const st = window.__bssOverlay || (window.__bssOverlay = { n: 0, sel: null });
  st.sel = ${shotSel ? JSON.stringify(shotSel) : 'null'};
  const POP = '#shopify-pc__banner,#preview-bar-iframe,#PBarNextFrameWrapper,[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],[class*="newsletter" i],[class*="popup" i],[id*="popup" i],[class*="klaviyo" i],[class*="privy" i],[class*="omnisend" i],[id*="attentive" i],[class*="promo" i][class*="modal" i],[aria-modal="true"],[role="dialog"],[role="alertdialog"]';
  const scan = () => {
    const target = st.sel ? document.querySelector(st.sel) : null;
    const keep = (el) => (target && (el === target || el.contains(target) || target.contains(el))) || el.closest('[id*="bss" i],[class*="bss" i],[data-bss-proof]');
    const vw = innerWidth, vh = innerHeight;
    const shown = (el) => { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { cs, r } : null; };
    const hide = (el) => { if (keep(el)) return; el.style.setProperty('display', 'none', 'important'); st.n++; };
    for (const el of document.querySelectorAll(POP)) {
      const v = shown(el);
      // a named popup layer: only when it floats over the page (fixed/sticky itself or inside a fixed layer)
      if (v && (['fixed', 'sticky'].includes(v.cs.position) || el.closest('[style*="fixed"]') || [...ancestors(el)].some((a) => getComputedStyle(a).position === 'fixed'))) hide(el);
    }
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      const v = shown(el);
      if (!v || v.cs.position !== 'fixed') continue;
      const { r } = v;
      const area = (Math.min(r.right, vw) - Math.max(r.left, 0)) * (Math.min(r.bottom, vh) - Math.max(r.top, 0)) / (vw * vh);
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      const centered = Math.abs(cx - vw / 2) < vw * 0.2 && Math.abs(cy - vh / 2) < vh * 0.25;
      // a backdrop over most of the screen, or a box of some size in the middle (a sticky header/bar is neither)
      if (area > 0.6 || (centered && area > 0.06)) hide(el);
    }
    // scroll lock left by the popup; only touched when set, so the observer does not wake itself up
    for (const el of [document.documentElement, document.body]) if (el && el.style.overflow) el.style.removeProperty('overflow');
  };
  function* ancestors(el) { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) yield a; }
  scan();
  if (!st.obs && window.MutationObserver) {
    let t = null;
    st.obs = new MutationObserver(() => { clearTimeout(t); t = setTimeout(scan, 60); });
    st.obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'open'] });
  }
  return st.n;
})()`;
// the element: scrolled to the middle, a red outline, its box in page coordinates (null = not on the page / no size)
const TARGET_JS = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  el.style.setProperty('outline', '3px solid #e11d48', 'important');
  el.style.setProperty('outline-offset', '-3px', 'important'); // inside: a full-width bar at the page edge keeps its frame
  return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, sx: scrollX, sy: scrollY };
})()`;
// the caption written on the picture itself (local DOM only): at x,y in page coordinates, or fixed at the top left
const CAPTION_JS = (text, at) => `(() => {
  const d = document.createElement('div');
  d.textContent = ${JSON.stringify(text)};
  d.setAttribute('data-bss-proof', '1');
  d.style.cssText = 'position:${at ? 'absolute' : 'fixed'};left:${at ? at.x + 6 : 8}px;top:${at ? at.y + 6 : 8}px;z-index:2147483647;max-width:${at ? Math.max(300, at.w - 12) : 1300}px;'
    + 'background:#111;color:#fff;font:600 14px/1.35 system-ui,sans-serif;padding:6px 10px;border-radius:6px;border:2px solid #e11d48;pointer-events:none;white-space:normal';
  document.documentElement.appendChild(d);
  return true;
})()`;
// a region around the element: room for the caption above it (below it when the element is at the top of the page,
// so the caption never covers it), at least 700×400, at most the viewport wide / 1600 high. captionY: where it goes.
export function clipAround(t, { pad = 60, caption = 48 } = {}) {
  const w = Math.min(Math.max(t.w + 2 * pad, 700), t.vw);
  const h = Math.min(Math.max(t.h + 2 * pad + caption, 400), 1600);
  let x = Math.max(0, t.x - pad);
  if (x + w > t.sx + t.vw) x = Math.max(0, t.sx + t.vw - w);
  const above = t.y - pad - caption >= 0;
  const y = above ? t.y - pad - caption : Math.max(0, t.y - pad);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h), scale: 1, captionY: Math.round(above ? y : y + h - caption + 4) };
}
const checkWord = (v) => (v === true ? 'ĐÚNG (hết lỗi)' : v === false ? 'SAI (còn lỗi)' : 'không rõ');
const STEP_MAX = 6;

// A before/after pair proves the fix only when the page really ran the code, the check went from "still wrong"
// to "fixed", and the element the analysis named is on the after picture. Anything else is shown but not sent
// as evidence. before/after: probe results ({check, target, hooked}); test: {shot}.
export function shotProof(before, after, test = {}, { hookMissing = false } = {}) {
  if (hookMissing) return { ok: false, why: 'trang không có chỗ chạy code DevHub (sai theme hoặc app embed chưa bật): ảnh không có code' };
  if (!test.shot) return { ok: false, why: 'phân tích không chỉ phần tử cần chụp (test.shot): ảnh chỉ là đầu trang' };
  if (after?.target !== true) return { ok: false, why: `ảnh sau không thấy phần tử ${test.shot}` };
  if (before?.check !== false || after?.check !== true) {
    return { ok: false, why: `kiểm tra không chuyển từ còn lỗi sang hết lỗi (trước: ${checkWord(before?.check)}, sau: ${checkWord(after?.check)})` };
  }
  return { ok: true, why: null };
}

const HOOK_SCRIPT = /(<script id="bss-b2b-customize"[^>]*>)([\s\S]*?)(<\/script>)/;

// The page as DevHub would serve it: the code appended inside <script id="bss-b2b-customize"> (where the app embed
// prints the DevHub code, before the app starts). Only this local tab sees it. null when the page has no such script.
export function hookHtml(html, code) {
  if (!HOOK_SCRIPT.test(html)) return null;
  const safe = String(code).replace(/<\/script/gi, '<\\/script');
  return html.replace(HOOK_SCRIPT, (m, open, body, close) =>
    `${open}${body}\n;try {\n${safe}\n} catch (e) { console.error('[thử DevHub] ' + (e && e.stack || e)); }\n${close}`);
}

// One page load. inject: code run in that tab, after the page settles (injectAt 'after') or inside the app's
// DevHub script while the page loads (injectAt 'hook'). → {check, errors, injectError, blocked, password, finalUrl, shot}
// videoBase: also record the page while it loads and settles (CDP screencast) → <videoBase>.mp4 (ffmpeg) or .gif
// shot: CSS selector of the element the picture must show (scrolled to, outlined, clipped around); steps: clicks / waits
// done before the check and the picture ([{click: sel} | {wait: ms}], at most 6); caption: written on the picture with
// the check result and the time; overlays: hide cookie/newsletter popups first (this tab only).
export async function probePage({ url, check, ready, inject, injectAt = 'after', shotPath, videoBase = null, chromeBin = 'google-chrome', settleMs = 3000, timeoutMs = 45000, toVideo = framesToVideo,
  shot = null, steps = null, caption = null, overlays = true }) {
  const browser = await launch(chromeBin);
  const cdp = connect(browser.url);
  const errors = [];
  let blocked = 0;
  let hooked = 0;
  let loaded = false;
  const hookMode = Boolean(inject) && injectAt === 'hook';
  const frames = [];
  const timer = setTimeout(() => cdp.close(), timeoutMs + 20000);
  try {
    await cdp.ready;
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => cdp.send(m, p, sessionId);
    cdp.on((msg) => {
      if (msg.sessionId !== sessionId) return;
      const p = msg.params ?? {};
      if (msg.method === 'Fetch.requestPaused' && p.responseStatusCode !== undefined) {
        // response stage (hook mode, documents only): put the code where DevHub code runs
        (async () => {
          try {
            if (p.responseStatusCode < 200 || p.responseStatusCode >= 300) throw new Error('not a page');
            const b = await s('Fetch.getResponseBody', { requestId: p.requestId });
            const html = b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body;
            const out = hookHtml(html, inject);
            if (out == null) throw new Error('no hook script');
            hooked++;
            const responseHeaders = (p.responseHeaders ?? []).filter((h) => !/^(content-length|content-encoding)$/i.test(h.name));
            await s('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: p.responseStatusCode, responseHeaders, body: Buffer.from(out).toString('base64') });
          } catch {
            s('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
          }
        })();
      } else if (msg.method === 'Fetch.requestPaused') {
        if (READ_METHODS.has(p.request.method)) s('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
        else {
          blocked++;
          s('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
      } else if (msg.method === 'Page.loadEventFired') loaded = true;
      else if (msg.method === 'Page.screencastFrame') {
        frames.push({ data: p.data, ts: p.metadata?.timestamp ?? Date.now() / 1000 });
        s('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      }
      else if (msg.method === 'Runtime.exceptionThrown') {
        const d = p.exceptionDetails ?? {};
        errors.push(String(d.exception?.description ?? d.text ?? 'exception').split('\n')[0].slice(0, 300));
      } else if (msg.method === 'Runtime.consoleAPICalled' && p.type === 'error') {
        errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
      }
    });
    const patterns = [{ urlPattern: '*', requestStage: 'Request' }];
    if (hookMode) patterns.push({ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' });
    await s('Fetch.enable', { patterns });
    await Promise.all([s('Page.enable'), s('Runtime.enable')]);
    if (videoBase) await s('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: 1366, maxHeight: 900, everyNthFrame: 1 }).catch(() => {});
    await s('Page.navigate', { url });
    const until = Date.now() + timeoutMs;
    while (!loaded && Date.now() < until) await sleep(200);
    const evaluate = async (expression) => {
      const r = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 10000 });
      if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0]);
      return r.result?.value;
    };
    const finalUrl = await evaluate('location.href').catch(() => url);
    const password = /\/password(\/|$|\?)/.test(new URL(finalUrl).pathname);
    if (ready && !password) {
      const sel = JSON.stringify(ready);
      for (let i = 0; i < 40 && !(await evaluate(`!!document.querySelector(${sel})`).catch(() => false)); i++) await sleep(250);
    }
    await sleep(settleMs);
    const before = errors.length;
    let injectError = null;
    if (hookMode && !password && !hooked) {
      injectError = 'Trang không có script#bss-b2b-customize: app embed B2B Solution chưa bật trên theme này (hoặc theme không render app embed)';
    } else if (inject && !hookMode && !password) {
      injectError = await evaluate(`(() => { try { ${inject}\n; return null } catch (e) { return String(e && e.stack || e) } })()`)
        .catch((e) => e.message);
      await sleep(settleMs);
    }
    // the steps the analysis gave (open a popup, a tab, a drawer) before checking and taking the picture
    const stepErrors = [];
    if (!password && Array.isArray(steps)) {
      for (const st of steps.slice(0, STEP_MAX)) {
        if (st && typeof st.click === 'string') {
          const ok = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(st.click)}); if (!e) return false; e.click(); return true; })()`).catch(() => false);
          if (!ok) stepErrors.push(`không thấy ${st.click} để bấm`);
          await sleep(800);
        } else if (st && Number(st.wait) > 0) await sleep(Math.min(Number(st.wait), 5000));
      }
    }
    let checkValue = null;
    let checkError = null;
    if (check && !password) {
      try {
        checkValue = await evaluate(`(async () => (${check}))()`);
      } catch (e) {
        checkError = e.message;
      }
    }
    let shotFile = null;
    let target = null;
    let hidden = 0;
    if (shotPath) {
      if (overlays && !password) hidden = await evaluate(OVERLAY_JS(shot)).catch(() => 0);
      let clip = null;
      if (shot && !password) {
        const t = await evaluate(TARGET_JS(shot)).catch(() => null);
        target = Boolean(t);
        if (t) {
          await sleep(400); // lazy images after the scroll
          clip = clipAround(t);
        }
      }
      // late popups (timed / on scroll): wait a moment, then hide again right before the picture
      if (overlays && !password) {
        await sleep(1200);
        hidden = await evaluate(OVERLAY_JS(shot)).catch(() => hidden);
      }
      if (caption) {
        const text = [caption, check ? `kiểm tra: ${checkWord(checkValue)}` : null, shot && !target ? `KHÔNG THẤY ${shot}` : null,
          stepErrors.length ? stepErrors.join('; ') : null, new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })].filter(Boolean).join(' · ');
        await evaluate(CAPTION_JS(text, clip && { x: clip.x, y: clip.captionY, w: clip.width })).catch(() => {});
      }
      const area = clip && { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 };
      const { data } = await s('Page.captureScreenshot', { format: 'png', ...(area ? { clip: area, captureBeyondViewport: true } : {}) });
      await mkdir(dirname(shotPath), { recursive: true });
      await writeFile(shotPath, Buffer.from(data, 'base64'));
      shotFile = shotPath;
    }
    let video = null;
    if (videoBase) {
      await s('Page.stopScreencast').catch(() => {});
      await mkdir(dirname(videoBase), { recursive: true });
      video = await toVideo(frames, videoBase).catch((e) => ({ error: e.message }));
    }
    return { loaded, finalUrl, password, check: checkValue, checkError, injectError, errors, errorsAfterInject: errors.slice(before), blocked, hooked, shot: shotFile, target, hidden, stepErrors, video };
  } finally {
    clearTimeout(timer);
    cdp.close();
    await browser.close();
  }
}

// before (as the customer sees it) and after (same page + proposed code) → verdict.
export async function trialFix({ url, code, check, ready, dir, chromeBin, injectAt = 'after', probe = probePage, shot = null, steps = null, caption = '' }) {
  const look = { check, ready, chromeBin, shot, steps };
  const before = await probe({ url, ...look, shotPath: join(dir, 'trial-before.png'), caption: `TRƯỚC (thử fix, chưa có code)${caption ? ` · ${caption}` : ''}` });
  if (before.password) return { verdict: 'unknown', note: 'Store đang có mật khẩu: không thử được', before, proof: { ok: false, why: 'store có mật khẩu' } };
  const after = await probe({ url, ...look, inject: code, injectAt, shotPath: join(dir, 'trial-after.png'), caption: `SAU (thử fix, có code)${caption ? ` · ${caption}` : ''}` });
  const proof = shotProof(before, after, { shot }, { hookMissing: injectAt === 'hook' && !after.hooked });
  const known = new Set(before.errors);
  const newErrors = [...new Set(after.errors.filter((e) => !known.has(e)))];
  let verdict;
  let note;
  if (before.checkError || after.checkError) [verdict, note] = ['unknown', `Biểu thức kiểm tra lỗi: ${before.checkError || after.checkError}`];
  else if (after.injectError && injectAt === 'hook' && !after.hooked) [verdict, note] = ['unknown', after.injectError];
  else if (after.injectError) [verdict, note] = ['failed', `Code lỗi khi chạy: ${after.injectError.split('\n')[0]}`];
  else if (newErrors.length) [verdict, note] = ['failed', `Code gây lỗi console mới (${newErrors.length})`];
  else if (before.check === true) [verdict, note] = ['not-reproduced', 'Không tái hiện được lỗi: kiểm tra đã đúng ngay khi chưa có code'];
  else if (after.check === true) [verdict, note] = ['passed', 'Trước: còn lỗi · Sau khi chạy code: hết lỗi, không có lỗi console mới'];
  else [verdict, note] = ['failed', 'Chạy code xong vẫn còn lỗi'];
  return { verdict, note, before, after, newErrors, proof };
}
