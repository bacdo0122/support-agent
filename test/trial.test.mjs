import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { trialFix, shotProof, clipAround } from '../lib/trial.mjs';
import { readFile } from 'node:fs/promises';

const chrome = process.env.CHROME_BIN || 'google-chrome';
let hasChrome = true;
try { execFileSync(chrome, ['--version']); } catch { hasChrome = false; }

// a "storefront": the price is hidden by mistake; the page also tries to POST on load
const posts = [];
const PAGE = `<!doctype html><title>shop</title><div class="price" style="display:none">$10</div>
<script>fetch('/cart/add.js', { method: 'POST', body: '{}' }).catch(() => {});</script>`;

test('a fix is tried on a local copy of the page: before shows the bug, after the code it is gone, writes are blocked', { skip: !hasChrome && 'no Chrome', timeout: 90000 }, async () => {
  const server = createServer((req, res) => {
    if (req.method !== 'GET') posts.push(req.method);
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/products/x`;
  const dir = await mkdtemp(join(tmpdir(), 'trial-'));
  try {
    const check = `getComputedStyle(document.querySelector('.price')).display !== 'none'`;
    const ok = await trialFix({ url, dir, check, ready: '.price', chromeBin: chrome, code: `document.querySelector('.price').style.display = 'block';` });
    assert.equal(ok.verdict, 'passed', JSON.stringify(ok));
    assert.deepEqual([ok.before.check, ok.after.check], [false, true]);
    assert.ok(ok.before.blocked >= 1, 'the page POST was blocked');
    assert.deepEqual(posts, [], 'nothing but GET reached the store');
    assert.ok((await stat(join(dir, 'trial-before.png'))).size > 1000);
    assert.ok((await stat(join(dir, 'trial-after.png'))).size > 1000);

    const bad = await trialFix({ url, dir, check, chromeBin: chrome, code: `undefinedFn();` });
    assert.equal(bad.verdict, 'failed');
    assert.match(bad.note, /lỗi khi chạy/);

    const sneaky = await trialFix({ url, dir, check, chromeBin: chrome, code: `fetch('/customer', { method: 'POST' }).catch(() => {}); document.querySelector('.price').style.display = 'block';` });
    assert.equal(sneaky.verdict, 'passed');
    assert.ok(sneaky.after.blocked >= 2);
    assert.deepEqual(posts, []);
  } finally {
    server.close();
  }
});

// a Solution storefront: the app reads its installation hooks once, at start, right after the DevHub script
const SOLUTION_PAGE = (embed) => `<!doctype html><title>shop</title><div class="pp"><span class="pp-price">$10</span></div>
${embed ? '<script id="bss-b2b-customize">\n\twindow.oldDevhub = 1;\n</script>' : ''}
<script>
  const f = window.bssB2BHooks?.filters?.['custom:config_theme/installation'];
  const cfg = f ? f({}, { page: 'product' }) : {};
  if (cfg.selectorPrice) document.querySelector(cfg.selectorPrice)?.setAttribute('bss-b2b-product-price', '');
</script>`;

test('install code for Solution is tried inside script#bss-b2b-customize, before the app starts', { skip: !hasChrome && 'no Chrome', timeout: 120000 }, async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(SOLUTION_PAGE(!req.url.includes('noembed')));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = await mkdtemp(join(tmpdir(), 'trial-hook-'));
  const code = `(() => { if (window.oldDevhub !== 1) return;
  window.bssB2BHooks = window.bssB2BHooks || {}; window.bssB2BHooks.filters = window.bssB2BHooks.filters || {};
  window.bssB2BHooks.filters['custom:config_theme/installation'] = (c, { page }) => (page === 'product' ? { ...c, selectorPrice: '.pp-price' } : c); })();`;
  const check = `!!document.querySelector('[bss-b2b-product-price]')`;
  try {
    // after the page loads it is too late: the app already read its hooks
    const late = await trialFix({ url: `${base}/products/x`, dir, check, chromeBin: chrome, code });
    assert.equal(late.verdict, 'failed');
    const ok = await trialFix({ url: `${base}/products/x?preview_theme_id=1`, dir, check, chromeBin: chrome, code, injectAt: 'hook' });
    assert.equal(ok.verdict, 'passed', JSON.stringify(ok));
    assert.equal(ok.after.hooked, 1);
    const none = await trialFix({ url: `${base}/products/x?noembed=1`, dir, check, chromeBin: chrome, code, injectAt: 'hook' });
    assert.equal(none.verdict, 'unknown');
    assert.match(none.note, /app embed/);
  } finally {
    server.close();
  }
});

test('shotProof: only a check that goes wrong → right with the element on the after picture proves the fix', () => {
  const t = { shot: '.price' };
  assert.equal(shotProof({ check: false }, { check: true, target: true }, t).ok, true);
  assert.match(shotProof({ check: false }, { check: true, target: true }, {}).why, /không chỉ phần tử/);
  assert.match(shotProof({ check: false }, { check: true, target: false }, t).why, /không thấy phần tử \.price/);
  assert.match(shotProof({ check: true }, { check: true, target: true }, t).why, /trước: ĐÚNG/);
  assert.match(shotProof({ check: false }, { check: false, target: true }, t).why, /sau: SAI/);
  assert.match(shotProof({ check: false }, { check: true, target: true }, t, { hookMissing: true }).why, /sai theme/);
  const c = clipAround({ x: 100, y: 2000, w: 200, h: 50, vw: 1366, vh: 900, sx: 0, sy: 1600 });
  assert.deepEqual([c.x, c.y, c.width, c.height], [40, 1892, 700, 400]);
  assert.equal(c.captionY, 1892, 'room above: caption above the element');
  const top = clipAround({ x: 0, y: 0, w: 1366, h: 42, vw: 1366, vh: 900, sx: 0, sy: 0 });
  assert.deepEqual([top.y, top.captionY], [0, 400 - 48 + 4], 'element at the top of the page: caption below it');
});

// a long page: the price far below the fold, a cookie banner over everything, a popup that opens on a click
const LONG = `<!doctype html><title>shop</title><style>body{margin:0;font:16px sans-serif}</style>
<div style="height:2200px;background:linear-gradient(#eee,#ccc)">header and banners</div>
<div class="product"><h2>Coffee</h2><div class="price" style="display:none">$10 wholesale</div></div>
<div style="height:800px"></div>
<div id="cookie-banner" style="position:fixed;inset:0;background:rgba(0,0,0,.9);z-index:99999;color:#fff">We use cookies</div>
<a href="#" id="open" onclick="document.getElementById('bss-modal').style.display='block';return false">open</a>
<div id="bss-modal" style="display:none;position:fixed;inset:20%;background:#fff;z-index:100000;border:1px solid #000">B2B popup</div>
<div id="sticky-head" style="position:fixed;top:0;left:0;right:0;height:120px;background:#000;color:#fff">sticky header stays</div>
<script>setTimeout(() => { const w = document.createElement('div'); w.id = 'xmas'; w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5)';
  w.innerHTML = '<div id="xmas-box" style="position:fixed;left:30%;top:30%;width:40%;height:40%;background:#a00;color:#fff">-50% Natale</div>'; document.body.appendChild(w); }, 1500);</script>`;

test('proof picture: scrolled to the element, popups hidden, steps done, region clipped, caption on it', { skip: !hasChrome && 'no Chrome', timeout: 90000 }, async () => {
  const server = createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(LONG));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/products/x`;
  const dir = await mkdtemp(join(tmpdir(), 'trial-'));
  const size = async (f) => { const b = await readFile(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  try {
    const check = `getComputedStyle(document.querySelector('.price')).display !== 'none'`;
    const r = await trialFix({ url, dir, check, chromeBin: chrome, code: `document.querySelector('.price').style.display = 'block';`, shot: '.product', caption: 'K-1 · /products/x' });
    assert.equal(r.verdict, 'passed', JSON.stringify(r.note));
    assert.deepEqual([r.before.target, r.after.target], [true, true]);
    assert.ok(r.after.hidden >= 2, 'the cookie banner and the late promo popup were hidden');
    const { OVERLAY_JS } = await import('../lib/trial.mjs');
    assert.match(OVERLAY_JS('.x'), /MutationObserver/);
    assert.equal(r.proof.ok, true, r.proof.why);
    const [w, h] = await size(join(dir, 'trial-after.png'));
    assert.ok(w <= 1366 && h <= 600, `a region around the product, not the whole page (${w}×${h})`);

    // a popup that needs a click: the step opens it; BSS elements are never hidden as overlays
    const pop = await trialFix({ url, dir, check: `getComputedStyle(document.getElementById('bss-modal')).display === 'block'`, chromeBin: chrome, code: '', shot: '#bss-modal', steps: [{ click: '#open' }, { wait: 200 }] });
    assert.equal(pop.after.target, true);
    assert.equal(pop.after.check, true);
    assert.equal(pop.proof.ok, false, 'already right before the code: not a proof');

    // an element that is not on the page: shown, flagged, not a proof
    const miss = await trialFix({ url, dir, check, chromeBin: chrome, code: `document.querySelector('.price').style.display = 'block';`, shot: '.nope' });
    assert.equal(miss.after.target, false);
    assert.match(miss.proof.why, /không thấy phần tử \.nope/);
  } finally {
    server.close();
  }
});
