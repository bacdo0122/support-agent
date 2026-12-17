// Is the app's Chrome (profile chrome-boss, port 9333) still signed in to the services the analysis needs?
// Opens one tab per service through the DevTools port, reads where it ended up (a login wall redirects), closes it.
// Read only: nothing is clicked or typed. Chrome not reachable → "unknown", never a block.

export const CDP_PORT = Number(process.env.CHROME_BOSS_PORT) || 9333;

export const SERVICES = [
  { key: 'sentry', label: 'Sentry', loginKind: 'sentry-login', open: 'https://sentry.bss-b2b.solutions/', url: 'https://sentry.bss-b2b.solutions/api/0/organizations/sentry/' },
  { key: 'gmail', label: 'Gmail', loginKind: 'gmail-login', open: 'https://mail.google.com/', url: 'https://mail.google.com/mail/u/0/#inbox' },
  { key: 'shopify', label: 'Shopify Partners', loginKind: 'partners-login', open: 'https://dev.shopify.com/dashboard/', url: 'https://dev.shopify.com/dashboard/' },
];
// kinds that make the specialist stop at once and wait for you (admin-login of a customer store keeps the old flow)
export const LOGIN_STOP_KINDS = SERVICES.map((s) => s.loginKind);
export const serviceOfKind = (kind) => SERVICES.find((s) => s.loginKind === kind) ?? null;

// → { ok: true } | { ok: false, reason } from where the tab ended up
export function classify(service, { href = '', text = '' } = {}) {
  let host = '';
  try { host = new URL(href).host; } catch { /* about:blank, chrome-error */ }
  if (!host || /^chrome-error|^about:/.test(href)) return { ok: false, unknown: true, reason: 'trang không tải được' };
  const t = String(text);
  if (service === 'sentry') {
    if (/Authentication credentials were not provided|"detail"\s*:\s*"(Invalid|Authentication)/i.test(t) || /\/auth\/login|\/auth\/login\//.test(href)) return { ok: false, reason: 'Sentry đang đòi đăng nhập' };
    return host.endsWith('sentry.bss-b2b.solutions') ? { ok: true } : { ok: false, reason: `Sentry chuyển sang ${host}` };
  }
  if (service === 'gmail') {
    if (/(^|\.)accounts\.google\.com$/.test(host) || /ServiceLogin|signin/i.test(href)) return { ok: false, reason: 'Gmail đang đòi đăng nhập' };
    return host === 'mail.google.com' ? { ok: true } : { ok: false, reason: `Gmail chuyển sang ${host}` };
  }
  if (service === 'shopify') {
    if (/(^|\.)accounts\.shopify\.com$/.test(host) || /\/login|\/lookup/.test(href)) return { ok: false, reason: 'Shopify Partners đang đòi đăng nhập' };
    // signed in the Dev Dashboard stays on dev.shopify.com/dashboard/<id>; a marketing page means no session
    return host === 'dev.shopify.com' && /\/dashboard\/\d+/.test(href) ? { ok: true } : { ok: false, reason: `Shopify Dev Dashboard chưa đăng nhập (trang kết thúc ở ${host})` };
  }
  return { ok: true };
}

// One service through the DevTools port. deps: { fetch, WebSocket } (injected in tests)
export async function probe(service, { port = CDP_PORT, fetchFn = fetch, WS = globalThis.WebSocket, waitMs = 20000 } = {}) {
  let tab = null;
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`DevTools ${res.status}`);
    tab = await res.json();
  } catch (err) {
    return { service: service.key, ok: false, unknown: true, reason: `không nối được Chrome riêng (cổng ${port}): ${err.message}` };
  }
  const ws = new WS(tab.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => pending.has(n) && (pending.delete(n), reject(new Error(`${method} quá thời gian`))), 8000);
  });
  try {
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('không mở được kết nối DevTools'));
      setTimeout(() => reject(new Error('kết nối DevTools quá thời gian')), 5000);
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    };
    await send('Page.navigate', { url: service.url });
    const t0 = Date.now();
    let seen = { href: '', text: '' };
    while (Date.now() - t0 < waitMs) {
      await new Promise((r) => setTimeout(r, 800));
      const r = await send('Runtime.evaluate', { expression: 'JSON.stringify({ href: location.href, ready: document.readyState, text: (document.body && document.body.innerText || "").slice(0, 400) })', returnByValue: true });
      const v = JSON.parse(r.result?.value ?? '{}');
      seen = v;
      if (v.ready === 'complete' && v.href && v.href !== 'about:blank') break;
    }
    return { service: service.key, ...classify(service.key, seen), href: seen.href };
  } catch (err) {
    return { service: service.key, ok: false, unknown: true, reason: err.message };
  } finally {
    try { ws.close(); } catch { /* closed */ }
    fetchFn(`http://127.0.0.1:${port}/json/close/${tab.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
  }
}

// All services, in parallel; cached for ttlMs so a batch of tasks does not open tabs every time.
// → { checkedAt, results: [{service, ok, unknown?, reason?}], blocked: [{key,label,open,reason}] }
export function createLoginCheck({ services = SERVICES, ttlMs = 5 * 60000, now = () => Date.now(), probeFn = probe } = {}) {
  let last = null;
  return async function check({ force = false } = {}) {
    if (!force && last && now() - last.at < ttlMs && !last.out.blocked.length) return last.out;
    const results = await Promise.all(services.map((s) => probeFn(s)));
    const blocked = results.filter((r) => !r.ok && !r.unknown).map((r) => {
      const s = services.find((x) => x.key === r.service);
      return { key: s.key, label: s.label, open: s.open, kind: s.loginKind, reason: r.reason };
    });
    const out = { checkedAt: new Date(now()).toISOString(), results, blocked };
    last = { at: now(), out };
    return out;
  };
}
