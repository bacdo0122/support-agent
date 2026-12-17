import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendBlock, deployBlock, liveBlock, restoreBlock, withoutBlock } from '../lib/devhub.mjs';
import { createPipeline } from '../lib/pipeline.mjs';

// a DevHub with versions, as the BOSS token sees it
function fakeDevhub(start = 'old();\n', startVersion = 7) {
  const s = { content: start, versions: startVersion ? [{ version: startVersion, content: start }] : [], calls: [] };
  s.callTool = async (name, a) => {
    s.calls.push([name, a.method, a.version ?? null]);
    if (name === 'devhub_read' && a.method === 'support_types') return { rows: [{ supportKey: 'js', enabled: true }] };
    if (name === 'devhub_read' && a.method === 'history') return [...s.versions].reverse().slice(0, a.limit ?? 30);
    if (name === 'devhub_read') return { content: s.content, versions: [] };
    if (name === 'devhub_write' && a.method === 'save') {
      s.content = a.content;
      const v = (s.versions.at(-1)?.version ?? 0) + 1;
      s.versions.push({ version: v, content: a.content });
      return { version: v };
    }
    if (name === 'devhub_write' && a.method === 'restore') {
      s.content = s.versions.find((x) => x.version === a.version).content;
      const v = s.versions.at(-1).version + 1;
      s.versions.push({ version: v, content: s.content });
      return { version: v };
    }
    if (name === 'read_task') return { status: 'In Progress' };
    throw new Error(`unexpected ${name}`);
  };
  return s;
}

test('the live block replaces an earlier block of the same task (commented or live) and keeps the rest byte for byte', () => {
  const old = 'a();\n\n// [SBCB2BBS-1] autofix-boss 2026-11-01 START — CHỜ XÁC NHẬN — x\n// f();\n// [SBCB2BBS-1] END\n\n// [SBCB2BBS-2] support-agent START — ĐÃ DUYỆT\ng();\n// [SBCB2BBS-2] END\n';
  const kept = withoutBlock(old, 'SBCB2BBS-1');
  assert.ok(!kept.includes('SBCB2BBS-1'));
  assert.ok(kept.includes('// [SBCB2BBS-2] support-agent START — ĐÃ DUYỆT\ng();\n// [SBCB2BBS-2] END'));
  const block = liveBlock('SBCB2BBS-1', 'giá VP', 'h();', '2026-11-18');
  assert.equal(block, '// [SBCB2BBS-1] support-agent 2026-11-18 START — ĐÃ DUYỆT — giá VP\nh();\n// [SBCB2BBS-1] END');
  assert.equal(appendBlock('', block), `${block}\n`);
  assert.equal(appendBlock('a();', block), `a();\n\n${block}\n`);
});

test('deploy saves one new version and reads it back; restore goes back to exactly the old code', async () => {
  const dh = fakeDevhub();
  const r = await deployBlock({ client: dh, app: 'bss-b2b-solution', domain: 'x.myshopify.com', key: 'SBCB2BBS-1', block: liveBlock('SBCB2BBS-1', '', 'f();', 'd'), message: 'm' });
  assert.deepEqual([r.previousVersion, r.version, r.old], [7, 8, 'old();\n']);
  assert.match(dh.content, /^old\(\);\n\n\/\/ \[SBCB2BBS-1\][\s\S]*f\(\);/);
  assert.equal(dh.calls.filter(([n, m]) => n === 'devhub_write' && m === 'save').length, 1);
  const back = await restoreBlock({ client: dh, app: 'bss-b2b-solution', domain: 'x.myshopify.com', previousVersion: r.previousVersion, old: r.old });
  assert.equal(dh.content, 'old();\n');
  assert.equal(back.verified, true);
  // no version before: the old text is saved back
  const empty = fakeDevhub('', 0);
  const r2 = await deployBlock({ client: empty, app: 'a', domain: 'x.myshopify.com', key: 'K-1', block: 'b', message: 'm' });
  assert.equal(r2.previousVersion, null);
  await restoreBlock({ client: empty, app: 'a', domain: 'x.myshopify.com', previousVersion: null, old: r2.old });
  assert.equal(empty.content, '');
});

const task = { key: 'SBCB2BBS-1', title: 'Giá VP', app: 'Solution', priority: '', due: '', reporter: 'CS' };
const answer = (test) => `## r\n\`\`\`json\n${JSON.stringify({ store: 'shop-a.myshopify.com', comment: 'c', devhub: { purpose: 'giá VP', code: 'fix();', ...(test ? { test } : {}) } })}\n\`\`\``;

async function setupDeploy({ probe, test = { path: '/cart', check: 'ok()' }, dh = fakeDevhub(), trial, uploadFetch } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'deploy-'));
  const runner = { run: async () => ({ text: answer(test), sessionId: 's' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: { post() {} }, runner, client: dh, logsDir: join(dir, 'logs'),
    devhubApps: ['Solution'], probe, liveDelays: [1, 1, 1], ...(uploadFetch ? { uploadFetch } : {}), trial: trial ?? (async () => ({ verdict: 'passed', before: { errors: [] }, after: { errors: [] } })) });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  for (let i = 0; i < 300 && p.get(task.key).state !== 'review'; i++) await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 300 && p.get(task.key).trial?.state === 'running'; i++) await new Promise((r) => setTimeout(r, 10));
  return { p, dh, dir };
}
const probeSeq = (...results) => {
  const calls = [];
  const fn = async (o) => (calls.push(o), results[Math.min(calls.length - 1, results.length - 1)]);
  fn.calls = calls;
  return fn;
};

test('one click: the code goes live in a new version, the store is checked and filmed, it stays when the bug is gone', async () => {
  const probe = probeSeq({ loaded: true, check: false, errors: ['old error'] }, { loaded: true, check: false, errors: ['old error'] }, { loaded: true, check: true, errors: ['old error'] });
  const { p, dh, dir } = await setupDeploy({ probe });
  await p.deployDevhub(task.key).done;
  const d = p.get(task.key).devhub;
  assert.equal(d.state, 'live');
  assert.deepEqual([d.previousVersion, d.version], [7, 8]);
  assert.match(dh.content, /\/\/ \[SBCB2BBS-1\] support-agent .* START — ĐÃ DUYỆT — giá VP\nfix\(\);\n\/\/ \[SBCB2BBS-1\] END/);
  assert.ok(probe.calls.every((c) => c.url === 'https://shop-a.myshopify.com/cart'));
  assert.ok(probe.calls[0].videoBase.endsWith('live-before') && probe.calls.at(-1).videoBase.endsWith('live-after'));
  assert.equal(await readFile(join(p.shotDir(task.key), 'devhub-before.js'), 'utf8'), 'old();\n');
  const audit = (await readFile(join(dir, 'logs', 'actions.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(audit.map((a) => a.tool), ['devhub:save']);
  assert.ok(!dh.calls.some(([n, m]) => m === 'restore'));
});

test('new console errors after the code → back to the previous version by itself', async () => {
  const probe = probeSeq({ loaded: true, check: false, errors: [] }, { loaded: true, check: true, errors: ['TypeError: x is null'] });
  const { p, dh } = await setupDeploy({ probe });
  await p.deployDevhub(task.key).done;
  const d = p.get(task.key).devhub;
  assert.equal(d.state, 'reverted');
  assert.deepEqual(d.newErrors, ['TypeError: x is null']);
  assert.equal(dh.content, 'old();\n');
  assert.ok(dh.calls.some(([n, m, v]) => m === 'restore' && v === 7));
});

test('still not fixed after every look (cache?) → stays, with a restore button; restore by hand works', async () => {
  const probe = probeSeq({ loaded: true, check: false, errors: [] });
  const { p, dh } = await setupDeploy({ probe });
  await p.deployDevhub(task.key).done;
  assert.equal(p.get(task.key).devhub.state, 'live-unverified');
  assert.equal(probe.calls.length, 4, 'before + 3 looks');
  assert.ok(!dh.calls.some(([, m]) => m === 'restore'));
  await p.restoreDevhub(task.key).done;
  assert.equal(p.get(task.key).devhub.state, 'reverted');
  assert.equal(dh.content, 'old();\n');
});

test('no automatic check → code stays, one look for errors; a failed trial needs "Vẫn thêm"', async () => {
  let probe = probeSeq({ loaded: true, check: null, errors: [] });
  let s = await setupDeploy({ probe, test: null });
  await s.p.deployDevhub(task.key).done;
  assert.equal(s.p.get(task.key).devhub.state, 'live-unchecked');
  assert.equal(probe.calls.length, 2);
  assert.equal(probe.calls[0].url, 'https://shop-a.myshopify.com/');
  probe = probeSeq({ loaded: true, check: true, errors: [] });
  s = await setupDeploy({ probe, trial: async () => ({ verdict: 'failed', note: 'vẫn còn lỗi', before: { errors: [] }, after: { errors: [] } }) });
  assert.equal(s.p.get(task.key).trial.state, 'failed');
  assert.throws(() => s.p.deployDevhub(task.key), /Thử fix chưa đạt/);
  await s.p.deployDevhub(task.key, undefined, { force: true }).done;
  assert.equal(s.p.get(task.key).devhub.state, 'live');
});

// ---- one button "thêm code DevHub + comment": the comment goes out only when the code is live and the bug gone ----
async function setupCombo(probe, test) {
  const dh = fakeDevhub();
  const posted = [];
  const base = dh.callTool;
  dh.callTool = async (name, a) => {
    if (name === 'add_task_comment') return (posted.push(a), { webUrl: 'https://boss/t' });
    if (name === 'request_task_attachment_upload') return { attachmentId: `att-${a.file_name}`, uploadUrl: 'https://up/x', method: 'PUT' };
    return base(name, a);
  };
  const s = await setupDeploy({ probe, dh, uploadFetch: async () => ({ ok: true, status: 200 }), ...(test ? { test } : {}) });
  // a screenshot of the real store before, as the probe would leave it
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(s.p.shotDir(task.key), { recursive: true });
  await writeFile(join(s.p.shotDir(task.key), 'live-before.png'), 'png');
  return { ...s, posted };
}
const okText = 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c';

test('code + comment: bug gone on the real store → the comment goes out with the store before/after attached', async () => {
  const probe = probeSeq({ loaded: true, check: false, errors: [], target: false }, { loaded: true, check: true, errors: [], target: true });
  const { p, posted } = await setupCombo(probe, { path: '/cart', check: 'ok()', shot: '.cart__total' });
  const { item, done } = p.deployDevhub(task.key, undefined, { comment: { text: okText, attach: [] } });
  assert.equal(item.comment.state, 'waiting');
  assert.throws(() => p.approveComment(task.key, 'other'), /chờ code DevHub/);
  await done;
  const it = p.get(task.key);
  assert.equal(it.devhub.state, 'live');
  assert.equal(it.comment.state, 'posted');
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].attachments, ['att-live-before.png']);
  assert.match(posted[0].content, /Root Cause/);
  assert.equal(it.devhub.shotsProve.ok, true);
  assert.equal(probe.calls[0].shot, '.cart__total', 'the pictures are taken around the element the analysis named');
  assert.match(probe.calls[1].caption, /^STORE THẬT SAU khi thêm code · /);
});

test('code + comment: pictures that prove nothing (no element named) are not attached', async () => {
  const probe = probeSeq({ loaded: true, check: false, errors: [] }, { loaded: true, check: true, errors: [] });
  const { p, posted } = await setupCombo(probe);
  await p.deployDevhub(task.key, undefined, { comment: { text: okText, attach: [] } }).done;
  const it = p.get(task.key);
  assert.equal(it.comment.state, 'posted');
  assert.equal(posted[0].attachments, undefined);
  assert.match(it.devhub.shotsProve.why, /không chỉ phần tử/);
});

test('code + comment: reverted, or not seen fixed → nothing posted, the comment is held with the reason', async () => {
  for (const [probe, state] of [
    [probeSeq({ loaded: true, check: false, errors: [] }, { loaded: true, check: true, errors: ['TypeError: boom'] }), 'reverted'],
    [probeSeq({ loaded: true, check: false, errors: [] }), 'live-unverified'],
  ]) {
    const { p, posted } = await setupCombo(probe);
    await p.deployDevhub(task.key, undefined, { comment: { text: okText, attach: [] } }).done;
    const it = p.get(task.key);
    assert.equal(it.devhub.state, state);
    assert.equal(it.comment.state, 'held');
    assert.match(it.comment.reason, /Chưa đăng comment/);
    assert.equal(posted.length, 0);
    // you can still post it yourself
    await p.approveComment(task.key, okText).done;
    assert.equal(p.get(task.key).comment.state, 'posted');
  }
});

test('code + comment: an empty comment is refused before anything is written to DevHub', async () => {
  const probe = probeSeq({ loaded: true, check: true, errors: [] });
  const { p, dh } = await setupCombo(probe);
  assert.throws(() => p.deployDevhub(task.key, undefined, { comment: { text: '  ' } }), /trống/);
  assert.ok(!dh.calls.some(([n]) => n === 'devhub_write'));
});
