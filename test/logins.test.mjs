import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, createLoginCheck, SERVICES, LOGIN_STOP_KINDS, serviceOfKind } from '../lib/logins.mjs';

test('classify: a login wall or a redirect to the sign-in host is "not signed in"; the real page is ok; a page that did not load is unknown', () => {
  assert.equal(classify('sentry', { href: 'https://sentry.bss-b2b.solutions/api/0/organizations/sentry/', text: '{"slug":"sentry"}' }).ok, true);
  assert.equal(classify('sentry', { href: 'https://sentry.bss-b2b.solutions/api/0/organizations/sentry/', text: '{"detail":"Authentication credentials were not provided."}' }).ok, false);
  assert.equal(classify('sentry', { href: 'https://sentry.bss-b2b.solutions/auth/login/sentry/', text: '' }).ok, false);
  assert.equal(classify('gmail', { href: 'https://mail.google.com/mail/u/0/#inbox', text: 'Hộp thư đến' }).ok, true);
  assert.equal(classify('gmail', { href: 'https://accounts.google.com/v3/signin/identifier?continue=x', text: '' }).ok, false);
  assert.equal(classify('shopify', { href: 'https://dev.shopify.com/dashboard/129020007', text: '' }).ok, true);
  assert.equal(classify('shopify', { href: 'https://www.shopify.com/vn/partners', text: '' }).ok, false, 'marketing page = no session');
  assert.equal(classify('shopify', { href: 'https://accounts.shopify.com/lookup?rid=x', text: '' }).ok, false);
  const bad = classify('gmail', { href: 'chrome-error://chromewebdata/', text: '' });
  assert.deepEqual([bad.ok, bad.unknown], [false, true]);
});

test('createLoginCheck: blocked list from the probes; Chrome unreachable is not a block; a clean result is cached, a blocked one is checked again', async () => {
  let n = 0;
  const probeFn = async (s) => {
    n += 1;
    if (s.key === 'sentry') return { service: 'sentry', ok: false, reason: 'Sentry đang đòi đăng nhập' };
    if (s.key === 'gmail') return { service: 'gmail', ok: false, unknown: true, reason: 'không nối được Chrome' };
    return { service: s.key, ok: true };
  };
  let t = 1000;
  const check = createLoginCheck({ probeFn, now: () => t, ttlMs: 60000 });
  const r = await check();
  assert.deepEqual(r.blocked.map((b) => [b.key, b.label, b.kind]), [['sentry', 'Sentry', 'sentry-login']]);
  await check();
  assert.equal(n, 6, 'blocked → not cached');
  const ok = createLoginCheck({ probeFn: async (s) => ({ service: s.key, ok: true }), now: () => t, ttlMs: 60000 });
  let calls = 0;
  const counted = createLoginCheck({ probeFn: async (s) => (calls += 1, { service: s.key, ok: true }), now: () => t, ttlMs: 60000 });
  await counted(); await counted();
  assert.equal(calls, 3, 'clean → cached');
  t += 61000;
  await counted();
  assert.equal(calls, 6);
  await counted({ force: true });
  assert.equal(calls, 9);
  assert.deepEqual((await ok()).blocked, []);
});

test('service kinds', () => {
  assert.deepEqual(LOGIN_STOP_KINDS, ['sentry-login', 'gmail-login', 'partners-login']);
  assert.equal(serviceOfKind('gmail-login').label, 'Gmail');
  assert.equal(serviceOfKind('admin-login'), null);
  assert.equal(SERVICES.length, 3);
});
