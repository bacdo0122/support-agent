// Customer info and quick links for the tasks in "Task của tôi", and how long each one has been left alone.
// One read_task per task (domain, Partner / Crisp links, minutes logged, reopen count), one read_customer +
// read_customer_tasks per shop (plan, apps, CS, earlier tasks). Kept in data/taskinfo.json; a task is read again
// when BOSS says it changed (updatedAt), a shop every 6 h. One call at a time: BOSS rate-limits bursts.
//
// "Touched": the last time you did something on the task — a line naming it in your actions log (Claude CLI or the
// app), or a comment / DevHub step you approved in the app (history.jsonl). Status since: when it entered the
// status it is in now (history.jsonl), else when the task was created for a Todo.

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const SHOP_TTL = 6 * 3600000;
const PARTNER = (shop) => `https://dev.shopify.com/dashboard/129020007/stores?store_type=collaborations&search_term=${encodeURIComponent(shop)}`;
const APP_SHORT = { 'bss-b2b-solution': 'Solution', 'bss-b2b-quote': 'Quote', 'bss-b2b-lock': 'Lock' };

const decode = (s) => String(s).replace(/&amp;/g, '&');
// the customer's shop: the Partner link's search term, else the first *.myshopify.com in the description
export function parseTask(t) {
  const d = String(t?.description ?? '');
  // the Partner link: by search term (…&search_term=<shop>) or straight to the store (…/stores/<id>)
  const partner = d.match(/https:\/\/(?:dev|partners)\.shopify\.com\/[^"'\s<]*search_term=[^"'\s<]+/i)?.[0]
    ?? d.match(/https:\/\/(?:dev|partners)\.shopify\.com\/dashboard\/\d+\/stores\/\d+/i)?.[0];
  const term = partner ? decodeURIComponent(decode(partner).match(/search_term=([^&"'\s<]+)/i)?.[1] ?? '') : '';
  const shop = (term.match(/[a-z0-9][a-z0-9-]*\.myshopify\.com/i)?.[0] ?? d.match(/[a-z0-9][a-z0-9-]*\.myshopify\.com/i)?.[0] ?? '').toLowerCase();
  const crisp = d.match(/https:\/\/app\.crisp\.chat\/website\/[0-9a-f-]+\/inbox\/session_[0-9a-f-]{36}\/?/i)?.[0] ?? null;
  return {
    shop: shop || null,
    partnerUrl: partner ? decode(partner) : shop ? PARTNER(shop) : null,
    crispUrl: crisp,
    logged: Number(t?.totalLoggedTime) || 0,
    reopen: Number(t?.reopen) || 0,
    createdAt: t?.createdAt ?? null,
    updatedAt: t?.updatedAt ?? null,
  };
}

export function parseCustomer(c, tasks = [], exclude = null) {
  if (!c) return null;
  const others = tasks.filter((t) => (t.name ?? t.key) !== exclude);
  const open = others.filter((t) => !['Resolved', 'Cancel', 'Closed', 'Done'].includes(t.status));
  return {
    id: c._id ?? c.id ?? null,
    name: c.name ?? '',
    country: c.country ?? '',
    plan: c.shopifyPlanDisplayName ?? c.shopifyPlanName ?? '',
    cs: c.assignee?.name ?? '',
    apps: (c.apps ?? []).map((a) => ({ app: APP_SHORT[a.appHandle] ?? a.name, plan: a.planName ?? '', installed: a.installStatus === 'installed', active: a.subscriptionStatus === 'active' })),
    tasks: { total: others.length, open: open.length, recent: others.slice(0, 6).map((t) => ({ key: t.name ?? t.key, title: t.title ?? '', status: t.status ?? '', at: t.createdAt ?? null })) },
  };
}

// your actions log → key → last time a line names it
export function lastTouches(text, keys) {
  const out = new Map();
  const want = [...keys];
  for (const line of String(text).split('\n')) {
    if (!line.includes('SBCB2BBS-')) continue;
    const hit = want.filter((k) => line.includes(k));
    if (!hit.length) continue;
    const ts = line.match(/"ts":\s*"([^"]+)"/)?.[1];
    const at = ts ? Date.parse(ts.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;
    if (Number.isNaN(at)) continue;
    for (const k of hit) if (at > (out.get(k) ?? 0)) out.set(k, at);
  }
  return out;
}

// history.jsonl events → key → {touch: last comment/DevHub step, since: when it entered its current status}
const STATUS_IN = /(?:Status [^→]+→ ([A-Za-z ]+?)(?:[,(]|$))|(?:Vào pool[^·]*· ([A-Za-z ]+?) ·)/;
export function fromHistory(events) {
  const touch = new Map();
  const since = new Map();
  for (const e of events) {
    const at = Date.parse(e.at);
    if (Number.isNaN(at)) continue;
    if (e.kind === 'office' && ['comment', 'devhub'].includes(e.mark) && e.text) touch.set(e.key, Math.max(touch.get(e.key) ?? 0, at));
    if (e.kind === 'boss') {
      const m = e.status ? [null, e.status] : String(e.text).match(STATUS_IN);
      const st = (m?.[1] ?? m?.[2])?.trim();
      if (st) since.set(e.key, { status: st, at });
    }
  }
  return { touch, since };
}

export function createTaskInfo({ client, path, actionsFile, historyEvents = async () => [], onChange = () => {}, now = () => Date.now() }) {
  let state = { tasks: {}, shops: {} };
  let loaded = null;
  let running = false;
  let wanted = new Map(); // key → updatedAt BOSS shows now
  let view = {};

  const load = () => (loaded ??= readFile(path, 'utf8').then((t) => { state = { tasks: {}, shops: {}, ...JSON.parse(t) }; }).catch(() => {}));
  async function save() {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(state));
    await rename(`${path}.tmp`, path);
  }

  async function readShop(shop, key) {
    const old = state.shops[shop];
    if (old && now() - old.at < SHOP_TTL) return old;
    const c = await client.callTool('read_customer', { id_or_domain: shop });
    const id = c?._id ?? c?.id;
    const t = id ? await client.callTool('read_customer_tasks', { customer_id: id, limit: 100 }).catch(() => null) : null;
    const num = (x) => Number(String(x.name ?? '').match(/\d+$/)?.[0] ?? 0);
    const items = (t?.items ?? []).sort((a, b) => num(b) - num(a)); // newest first
    state.shops[shop] = { at: now(), customer: c ?? null, tasks: items.map((x) => ({ name: x.name, title: x.title, status: x.status, createdAt: x.createdAt })) };
    return state.shops[shop];
  }

  // keys in the pool / queue / "chờ người khác" → read what is missing or changed, then rebuild the view
  async function refresh() {
    if (!client || running) return;
    running = true;
    await load();
    let changed = false;
    try {
      for (const [key, updatedAt] of wanted) {
        const old = state.tasks[key];
        if (old && (!updatedAt || old.updatedAt === updatedAt) && now() - old.at < 24 * 3600000) continue;
        try {
          const t = await client.callTool('read_task', { task_id: key, fields: ['description', 'totalLoggedTime', 'reopen', 'createdAt', 'updatedAt'] });
          const p = parseTask(t);
          // no shop in the description (Partner link by store id): the Crisp conversation knows it
          const session = p.crispUrl?.match(/session_[0-9a-f-]{36}/i)?.[0];
          if (!p.shop && session) {
            const conv = await client.callTool('read_conversation', { session_id: session }).catch(() => null);
            const shop = String(conv?.domain ?? '').toLowerCase();
            if (/\.myshopify\.com$/.test(shop)) Object.assign(p, { shop, partnerUrl: p.partnerUrl ?? PARTNER(shop) });
          }
          state.tasks[key] = { at: now(), ...p, error: null };
        } catch (err) {
          state.tasks[key] = { ...(old ?? {}), at: now(), error: err.message };
        }
        changed = true;
      }
      for (const key of wanted.keys()) {
        const shop = state.tasks[key]?.shop;
        if (!shop) continue;
        const before = state.shops[shop]?.at;
        try {
          await readShop(shop, key);
        } catch (err) {
          state.shops[shop] = { ...(state.shops[shop] ?? {}), at: now(), error: err.message };
        }
        if (state.shops[shop]?.at !== before) changed = true;
      }
      // forget tasks that left long ago
      for (const k of Object.keys(state.tasks)) if (!wanted.has(k) && now() - state.tasks[k].at > 30 * 86400000) delete state.tasks[k];
      if (changed) await save();
    } finally {
      running = false;
    }
    await rebuild();
  }

  async function rebuild() {
    const keys = [...wanted.keys()];
    const acts = lastTouches(await readFile(actionsFile, 'utf8').catch(() => ''), keys);
    const { touch, since } = fromHistory(await historyEvents());
    const next = {};
    for (const key of keys) {
      const t = state.tasks[key] ?? {};
      const shop = t.shop ? state.shops[t.shop] : null;
      const touched = Math.max(acts.get(key) ?? 0, touch.get(key) ?? 0) || null;
      next[key] = {
        shop: t.shop ?? null, partnerUrl: t.partnerUrl ?? null, crispUrl: t.crispUrl ?? null, logged: t.logged ?? 0, reopen: t.reopen ?? 0,
        createdAt: t.createdAt ?? null, touched: touched ? new Date(touched).toISOString() : null,
        since: since.has(key) ? { status: since.get(key).status, at: new Date(since.get(key).at).toISOString() } : null, error: t.error ?? shop?.error ?? null,
        customer: shop?.customer ? parseCustomer(shop.customer, shop.tasks ?? [], key) : null,
      };
    }
    if (JSON.stringify(next) !== JSON.stringify(view)) {
      view = next;
      onChange(view);
    }
  }

  return {
    load,
    // tasks: [{key, updatedAt}] the page shows now
    want(tasks) {
      wanted = new Map(tasks.map((t) => [t.key, t.updatedAt ?? null]));
      refresh().catch(() => {});
    },
    refresh,
    rebuild,
    view: () => view,
  };
}
