import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { commentHtml, createPipeline, probeLockStore } from '../lib/pipeline.mjs';
import { ANALYZE_MCP_CONFIG, appendBlock, BOSS_MCP_CONFIG, createClaudeRunner, devhubBlock, extractJson, PROFILES } from '../lib/claude.mjs';
import { newTodo } from '../lib/poller.mjs';

const task = { key: 'SBCB2BBS-1', title: 'Giá không ẩn', app: 'Lock', priority: 'Urgent', due: '', reporter: 'CS' };
const bus = () => ({ items: [], post(e) { this.items.push(e); } });
const tick = () => new Promise((r) => setImmediate(r));
const reply = (json) => `## Báo cáo\nnội dung\n\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``;

const statusClient = (status = 'Todo', extra = {}) => ({
  calls: [],
  async callTool(name, args) {
    this.calls.push([name, args]);
    if (name === 'read_task') return { status };
    if (name === 'update_task') return { webUrl: 'u' };
    if (extra[name]) return extra[name](args);
    throw new Error(`unexpected ${name}`);
  },
});
const settle = () => new Promise((r) => setTimeout(r, 10));

async function setup(runner, client = statusClient()) {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const b = bus();
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: b, runner, client });
  await p.load();
  return { p, b, dir };
}

test('newTodo picks tasks new to you in Todo or moved back into Todo', () => {
  const seen = new Map([['A', 'Todo'], ['B', 'In Progress']]);
  const tasks = [{ key: 'A', status: 'Todo' }, { key: 'B', status: 'Todo' }, { key: 'C', status: 'Todo' }, { key: 'D', status: 'Research' }];
  assert.deepEqual(newTodo(seen, tasks).map((t) => t.key), ['B', 'C']);
});

test('extractJson takes the last json block and returns the report without it', () => {
  const { data, report } = extractJson('a\n```json\n{"x":1}\n```\nb\n```json\n{"x":2}\n```');
  assert.equal(data.x, 2);
  assert.ok(report.includes('"x":1') && !report.includes('"x":2'));
  assert.equal(extractJson('no block').data, null);
});

test('commentHtml bolds the template labels, escapes HTML and links URLs', () => {
  const html = commentHtml('Root Cause: a <b>\nSolution: xem https://x.io/a\n- một\n- hai\nResult: ok');
  assert.equal(html, '<p><strong>Root Cause:</strong> a &lt;b&gt;</p><p><strong>Solution:</strong> xem <a target="_blank" rel="noopener noreferrer" href="https://x.io/a">https://x.io/a</a></p><ul><li>một</li><li>hai</li></ul><p><strong>Result:</strong> ok</p>');
});

test('nothing runs until you approve; analysis lands in review with the comment draft', async () => {
  const calls = [];
  const runner = { run: async (o) => (calls.push(o), { text: reply({ summary: 'S', comment: 'Root Cause: x', devhub: { code: 'f()' } }), sessionId: 'sid', costUsd: 1 }) };
  const { p, dir } = await setup(runner);
  p.offer(task);
  assert.equal(p.offer(task), null, 'no duplicate while active');
  await tick();
  assert.equal(calls.length, 0);
  p.approve(task.key);
  await settle();
  const it = p.get(task.key);
  assert.equal(it.bossStatus, null, 'the BOSS status is not touched');
  assert.equal(it.state, 'review');
  assert.equal(calls[0].prompt, '/analyze-boss-task SBCB2BBS-1');
  assert.equal(calls[0].profile, 'analyze');
  assert.match(it.comment.text, /^Root Cause: x\n/);
  assert.equal(it.devhub.state, 'proposed');
  assert.equal(it.report, '## Báo cáo\nnội dung');
  await new Promise((r) => setTimeout(r, 20));
  const saved = JSON.parse(await readFile(join(dir, 'p.json'), 'utf8'));
  assert.equal(saved[0].state, 'review');
});

test('a failed analysis can be retried; skip is final', async () => {
  let fail = true;
  const runner = { run: async () => { if (fail) throw new Error('boom'); return { text: reply({ comment: '' }) }; } };
  const { p, b } = await setup(runner);
  p.offer(task);
  p.approve(task.key);
  await settle();
  assert.equal(p.get(task.key).state, 'failed');
  assert.ok(b.items.some((e) => e.title === 'Phân tích lỗi'));
  fail = false;
  p.approve(task.key);
  await settle();
  assert.equal(p.get(task.key).state, 'review');
  p.skip(task.key);
  assert.throws(() => p.approve(task.key), /trạng thái skipped/);
  assert.ok(p.offer(task), 'a skipped task offered again (reopened) comes back');
});

test('the approved comment text is posted as HTML with the app token', async () => {
  const runner = { run: async () => ({ text: reply({ comment: 'draft' }) }) };
  const sent = [];
  const client = statusClient('Todo', { add_task_comment: (args) => (sent.push(['add_task_comment', args]), { webUrl: 'u' }) });
  const { p } = await setup(runner, client);
  p.offer(task);
  p.approve(task.key);
  await settle();
  assert.throws(() => p.approveComment(task.key, '  '), /trống/);
  const { done } = p.approveComment(task.key, 'Result: đã sửa');
  assert.throws(() => p.approveComment(task.key, 'again'), /đã gửi hoặc đang gửi/);
  await done;
  assert.deepEqual(sent, [['add_task_comment', { task: 'SBCB2BBS-1', content: '<p><strong>Result:</strong> đã sửa</p>' }]]);
  assert.equal(p.get(task.key).comment.state, 'posted');
});

test('without comment rights on the token the comment fails (no other way); DevHub needs a store domain', async () => {
  const calls = [];
  const runner = { run: async (o) => (calls.push(o), { text: reply({ comment: 'c', devhub: { code: 'run()', purpose: 'p' } }), sessionId: 'sid' }) };
  const client = statusClient('Todo', { add_task_comment: () => { throw new Error('Tool not permitted by this token'); } });
  const { p } = await setup(runner, client);
  p.offer(task);
  p.approve(task.key);
  await settle();
  await p.approveComment(task.key, 'Root Cause: a').done;
  const c = p.get(task.key).comment;
  assert.equal(c.state, 'failed');
  assert.match(c.error, /not permitted/);
  assert.deepEqual(calls.map((x) => x.profile), ['analyze'], 'no Claude run to post it');
  await p.approveDevhub(task.key, 'edited()').done;
  // the analysis gave no store domain: nothing is written
  assert.equal(calls.length, 1);
  assert.equal(p.get(task.key).devhub.state, 'skipped');
  assert.match(p.get(task.key).devhub.detail, /domain/);
});

test('work interrupted by a restart is not reported as finished', async () => {
  const runner = { run: () => new Promise(() => {}) };
  const { p, dir } = await setup(runner);
  p.offer(task);
  p.approve(task.key);
  // wait until the running state is on disk (a fixed 20 ms is too short when the whole suite runs at once)
  for (let i = 0; i < 200; i++) {
    const saved = await readFile(join(dir, 'p.json'), 'utf8').catch(() => '');
    if (/"state":\s*"(analyzing|queued)"/.test(saved)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const again = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner });
  await again.load();
  assert.equal(again.get(task.key).state, 'failed');
});

test('the analysis profile cannot comment, write DevHub or edit files', () => {
  const { allowed, denied } = PROFILES.analyze;
  for (const t of ['mcp__boss__add_task_comment', 'mcp__boss__devhub_write', 'Edit', 'Write']) {
    assert.ok(!allowed.includes(t), t);
    assert.ok(denied.includes(t), t);
  }
  assert.deepEqual(PROFILES.devhub.allowed, ['ToolSearch', 'mcp__boss__devhub_read', 'mcp__boss__devhub_write']);
  for (const t of ['Bash', 'Edit', 'mcp__chrome-devtools', 'mcp__boss__add_task_comment']) assert.ok(PROFILES.devhub.denied.includes(t), t);
});

test('claude runner passes the whitelist and reads the json result', async () => {
  let seen;
  const spawnImpl = (bin, args, opts) => {
    seen = { bin, args, opts };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ result: 'hi', session_id: 's1', total_cost_usd: 0.5, is_error: false }));
      child.emit('close', 0);
    });
    return child;
  };
  const r = await createClaudeRunner({ cwd: '/x', spawnImpl }).run({ prompt: 'p', profile: 'analyze', appendSystem: 'rules' });
  assert.deepEqual(r, { text: 'hi', sessionId: 's1', costUsd: 0.5, denials: [], subagents: [] });
  assert.equal(seen.args[0], '-p');
  assert.equal(seen.args[seen.args.indexOf('--permission-mode') + 1], 'auto');
  assert.ok(seen.args.includes('--append-system-prompt'));
  assert.equal(seen.opts.env.CLAUDECODE, undefined);
});

test('approving runs /analyze-boss-task and leaves the BOSS status in Todo', async () => {
  const client = statusClient('Todo');
  const runs = [];
  const runner = { run: async (o) => (runs.push(o.profile), { text: reply({ comment: '' }) }) };
  const { p } = await setup(runner, client);
  p.offer(task);
  await tick();
  assert.deepEqual(runs, [], 'nothing happens before approval');
  p.approve(task.key);
  await settle();
  assert.deepEqual(runs, ['analyze']);
  assert.deepEqual(client.calls, [], 'no read_task / update_task');
  assert.deepEqual([p.get(task.key).bossStatus, p.get(task.key).state], [null, 'review']);
});

test('every Claude run uses BOSS through the app token (lib/boss-mcp.json), never the claude.ai connector', async () => {
  const seen = [];
  const spawnImpl = (bin, args, opts) => {
    seen.push({ args, env: opts.env });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => { child.stdout.emit('data', JSON.stringify({ result: 'ok', is_error: false })); child.emit('close', 0); });
    return child;
  };
  const runner = createClaudeRunner({ cwd: '/x', spawnImpl });
  for (const profile of ['analyze', 'devhub', 'lesson']) await runner.run({ prompt: 'p', profile });
  const cfg = JSON.parse(await readFile(BOSS_MCP_CONFIG, 'utf8'));
  assert.deepEqual(cfg.mcpServers.boss.headers, { Authorization: 'Bearer ${BOSS_TOKEN}' }, 'the token is not in the file');
  const profiles = ['analyze', 'devhub', 'lesson'];
  for (const [i, { args, env }] of seen.entries()) {
    const analyze = profiles[i] === 'analyze';
    // lean context: only the named servers; the analysis also gets chrome-devtools (same boss entry), tool-less runs no skills
    assert.equal(args[args.indexOf('--mcp-config') + 1], analyze ? ANALYZE_MCP_CONFIG : BOSS_MCP_CONFIG);
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(args.includes('--disable-slash-commands'), !analyze);
    assert.ok(env.BOSS_MCP_URL);
    assert.ok(args.slice(args.indexOf('--disallowedTools')).includes('mcp__claude_ai_BOSS-SBC'));
  }
  const acfg = JSON.parse(await readFile(ANALYZE_MCP_CONFIG, 'utf8'));
  assert.deepEqual(acfg.mcpServers.boss, cfg.mcpServers.boss);
  assert.equal(acfg.mcpServers['chrome-devtools'].args.at(-1), 'http://127.0.0.1:9333');
  process.env.LEAN_CONTEXT = '0';
  try {
    seen.length = 0;
    await runner.run({ prompt: 'p', profile: 'lesson' });
    assert.ok(!seen[0].args.includes('--strict-mcp-config') && !seen[0].args.includes('--disable-slash-commands'));
    assert.equal(seen[0].args[seen[0].args.indexOf('--mcp-config') + 1], BOSS_MCP_CONFIG);
  } finally { delete process.env.LEAN_CONTEXT; }
  assert.deepEqual(PROFILES.devhub.allowed, ['ToolSearch', 'mcp__boss__devhub_read', 'mcp__boss__devhub_write']);
  assert.ok(PROFILES.analyze.denied.includes('mcp__boss__update_task'));
});

test('with autoAnalyze a new task is analyzed without approval and its BOSS status is left alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const client = statusClient('Todo');
  const runs = [];
  const runner = { run: async (o) => (runs.push(o.prompt), { text: reply({ comment: 'c' }) }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client, autoAnalyze: true });
  p.offer(task);
  await settle();
  assert.deepEqual(client.calls, [], 'no read_task / update_task');
  assert.deepEqual(runs, ['/analyze-boss-task SBCB2BBS-1']);
  assert.equal(p.get(task.key).bossStatus, null);
  assert.equal(p.get(task.key).state, 'review');
  assert.throws(() => p.approveComment('nope', 'x'), /Không có task/);
  assert.equal(p.get(task.key).comment.state, 'draft', 'the comment still waits for you');
});

test('with autoAnalyze a failed task you approve again runs again, still without a status change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const client = statusClient('Todo');
  let fail = true;
  const runner = { run: async () => { if (fail) { fail = false; throw new Error('boom'); } return { text: reply({ comment: '' }) }; } };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client, autoAnalyze: true });
  p.offer(task);
  await settle();
  assert.equal(p.get(task.key).state, 'failed');
  p.approve(task.key);
  await settle();
  assert.deepEqual(client.calls, []);
  assert.equal(p.get(task.key).state, 'review');
});

test('chat on a review card resumes the analysis session and updates the drafts when the conclusion changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const calls = [];
  const answers = [
    { text: reply({ summary: 's', rootCause: 'r1', solution: 'a', comment: 'c1' }), sessionId: 'S1', costUsd: 1 },
    { text: 'Đúng, đã kiểm tra lại: không đổi.', sessionId: 'S1', costUsd: 0.1 },
    { text: 'Sai ở bước 2.\n' + reply({ summary: 's', rootCause: 'r2', solution: 'b', comment: 'c2' }), sessionId: 'S1', costUsd: 0.2 },
  ];
  const runner = { run: async (o) => (calls.push(o), answers.shift()) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient('Todo') });
  p.offer(task);
  p.approve(task.key);
  await settle();
  assert.throws(() => p.ask(task.key, '  '), /trống/);
  await p.ask(task.key, 'Chắc chưa?').done;
  const it = p.get(task.key);
  assert.deepEqual([calls[1].prompt, calls[1].resume, calls[1].profile], ['Chắc chưa?', 'S1', 'analyze']);
  assert.match(calls[1].appendSystem, /KHÔNG thêm khối json/);
  assert.deepEqual([it.analysis.rootCause, it.comment.text.split('\n')[0], it.chat.at(-1).updated], ['r1', 'Root Cause: c1', []]);
  const { done } = p.ask(task.key, 'Xem lại bước 2');
  assert.throws(() => p.ask(task.key, 'nữa'), /đang trả lời/);
  await done;
  assert.deepEqual([it.analysis.rootCause, it.analysis.solution, it.comment.text.split('\n')[0], it.asking], ['r2', 'b', 'Root Cause: c2', false]);
  assert.deepEqual(it.chat.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(it.chat.at(-1).updated, ['rootCause', 'solution', 'comment']);
  assert.match(it.chat.at(-1).text, /^Sai ở bước 2\.\n## Báo cáo/);
  assert.doesNotMatch(it.chat.at(-1).text, /```json/);
  assert.ok(Math.abs(it.costUsd - 1.3) < 1e-9);
});

test('a chat question never replaces a comment already posted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const answers = [{ text: reply({ comment: 'c1' }), sessionId: 'S1' }, { text: reply({ comment: 'c2' }), sessionId: 'S1' }];
  const runner = { run: async () => answers.shift() };
  const client = { calls: [], callTool: async (n, a) => (client.calls.push([n, a]), n === 'read_task' ? { status: 'Todo' } : { webUrl: 'u' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client });
  p.offer(task);
  p.approve(task.key);
  await settle();
  await p.approveComment(task.key, 'c1').done;
  await p.ask(task.key, 'lại').done;
  assert.deepEqual([p.get(task.key).comment.state, p.get(task.key).comment.text], ['posted', 'c1']);
});

test('the per-task log folders exist before the read-only analysis starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const { stat } = await import('node:fs/promises');
  let seen = null;
  const runner = { run: async () => {
    seen = await Promise.all(['img', 'sentry', 'store'].map((k) => stat(join(dir, 'logs', k, task.key)).then((s) => s.isDirectory())));
    return { text: reply({ comment: '' }) };
  } };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient('Todo'), logsDir: join(dir, 'logs') });
  p.offer(task);
  p.approve(task.key);
  // wait for the run itself (a fixed 10 ms is too short when the whole suite runs at once)
  for (let i = 0; i < 200 && seen === null; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [true, true, true]);
});


test('the DevHub block is fully commented out and the existing code is kept byte for byte', () => {
  const block = devhubBlock('SBCB2BBS-7', ' hide  price\n', 'if (a) {\n\n  b();\n}\n', '2026-11-04');
  assert.equal(block, [
    '// [SBCB2BBS-7] autofix-boss 2026-11-04 START — CHỜ XÁC NHẬN — hide price',
    '// if (a) {', '//', '//   b();', '// }',
    '// [SBCB2BBS-7] END',
  ].join('\n'));
  assert.ok(block.split('\n').every((l) => l.startsWith('//')));
  const old = 'console.log(1);  \n\n';
  assert.ok(appendBlock(old, block).startsWith(old));
  assert.equal(appendBlock('x()', 'B'), 'x()\n\nB\n');
  assert.equal(appendBlock('  \n', 'B'), 'B\n');
});

const devhubCase = async ({ app = 'Lock', store = 'shop-a.myshopify.com', probe = 'v2', devhubApps, answer }) => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const calls = [];
  const runner = { run: async (o) => {
    calls.push(o);
    if (o.profile === 'analyze') return { text: reply({ app, store, comment: 'Root Cause: x', devhub: { code: 'fix();', purpose: 'p' } }), sessionId: 'sid' };
    return { text: reply(answer ?? { status: 'written', detail: 'ok', previousVersion: 4, version: 5, verified: true }) };
  } };
  const client = { callTool: async (n) => (n === 'read_task' ? { status: 'Todo' } : { webUrl: 'u' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client, devhubApps, probeStore: async () => probe, today: () => '2026-11-04' });
  p.offer({ ...task, app });
  p.approve(task.key);
  await settle();
  return { p, calls };
};

test('the comment never writes DevHub; the old commented write is its own call', async () => {
  const { p, calls } = await devhubCase({});
  await p.approveComment(task.key, 'Root Cause: x', 'edited();').done;
  const it = p.get(task.key);
  assert.equal(it.comment.state, 'posted');
  assert.ok(!calls.some((c) => c.profile === 'devhub') && !['running', 'written'].includes(it.devhub?.state), 'posting the comment wrote nothing to DevHub');
  await p.approveDevhub(task.key, 'edited();').done;
  const d = calls.find((c) => c.profile === 'devhub');
  assert.ok(d && !d.resume);
  assert.ok(d.prompt.includes('app_handle="bss-b2b-lock"') && d.prompt.includes('domain="shop-a.myshopify.com"'));
  assert.ok(d.prompt.includes('// edited();') && !d.prompt.includes('// fix();'));
  assert.match(d.prompt, /giữ NGUYÊN từng ký tự/);
  assert.deepEqual([it.devhub.state, it.devhub.previousVersion, it.devhub.version], ['written', 4, 5]);
  assert.throws(() => p.approveDevhub(task.key), /đã ghi/);
});

test('DevHub is not written for an app not enabled, a legacy Lock shop, or an unknown Lock version', async () => {
  for (const [opts, re] of [
    [{ app: 'Solution' }, /Chưa bật ghi DevHub cho Solution/],
    [{ probe: 'legacy' }, /bản cũ/],
    [{ probe: 'unknown' }, /Không xác định/],
    [{ store: 'shop.com' }, /domain/],
  ]) {
    const { p, calls } = await devhubCase(opts);
    await p.approveDevhub(task.key).done;
    assert.equal(p.get(task.key).devhub.state, 'skipped');
    assert.match(p.get(task.key).devhub.detail, re);
    assert.ok(!calls.some((c) => c.profile === 'devhub'));
  }
  const { p, calls } = await devhubCase({ app: 'Solution', devhubApps: ['Lock', 'Solution'] });
  await p.approveDevhub(task.key).done;
  assert.ok(calls.some((c) => c.profile === 'devhub' && c.prompt.includes('bss-b2b-solution')));
});

test('a save that cannot be verified is flagged for you to check', async () => {
  const { p } = await devhubCase({ answer: { status: 'written', previousVersion: 9, verified: false } });
  await p.approveDevhub(task.key).done;
  assert.equal(p.get(task.key).devhub.state, 'unknown');
  assert.match(p.get(task.key).devhub.detail, /version 9/);
});

test('the Lock version is read from the storefront HTML', async () => {
  const page = (html, url = 'https://s.myshopify.com/', ok = true) => async () => ({ ok, url, text: async () => html });
  assert.equal(await probeLockStore('s.myshopify.com', page('<script id="bss-ltap-hide-price">')), 'legacy');
  assert.equal(await probeLockStore('s.myshopify.com', page('<script>Shopify.shop="s"</script>')), 'v2');
  assert.equal(await probeLockStore('s.myshopify.com', page('', 'https://s.myshopify.com/password')), 'unknown');
  assert.equal(await probeLockStore('s.myshopify.com', page('', undefined, false)), 'unknown');
});

const liveCase = async ({ trialVerdict = 'passed', liveCheck = true, liveErrors = [], replace = { status: 'done', verified: true, previousVersion: 5, version: 6 } } = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const calls = [];
  const trials = [];
  const probes = [];
  const runner = { run: async (o) => {
    calls.push(o);
    if (o.profile === 'analyze') return { text: reply({ app: 'Lock', store: 'shop-a.myshopify.com', comment: 'c', devhub: { code: 'fix();\n', purpose: 'p', test: { path: '/products/x', check: 'ok()', ready: '.p' } } }), sessionId: 'sid' };
    if (o.prompt.includes('THÊM code')) return { text: reply({ status: 'written', previousVersion: 4, version: 5, verified: true }) };
    return { text: reply(replace) };
  } };
  const trial = async (o) => (trials.push(o), { verdict: trialVerdict, note: 'n', before: { check: false, errors: ['old error'], blocked: 1 }, after: { check: true, errors: ['old error'], blocked: 1 }, newErrors: [] });
  const probe = async (o) => (probes.push(o), { check: liveCheck, errors: ['old error', ...liveErrors], blocked: 0 });
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient('Todo'), probeStore: async () => 'v2', today: () => '2026-11-05', trial, probe, liveDelays: [0, 0] });
  p.offer({ ...task, app: 'Lock' });
  p.approve(task.key);
  await settle();
  return { p, calls, trials, probes };
};

test('a proposed fix is tried on the storefront right after the analysis, on the customer domain only', async () => {
  const { p, trials } = await liveCase();
  await settle();
  assert.equal(trials.length, 1);
  assert.deepEqual([trials[0].url, trials[0].code, trials[0].check, trials[0].ready], ['https://shop-a.myshopify.com/products/x', 'fix();', 'ok()', '.p']);
  assert.equal(p.get(task.key).trial.state, 'passed');
  assert.throws(() => p.tryFix(task.key, { path: 'https://evil.com/x' }), /bắt đầu bằng \//);
  assert.throws(() => p.tryFix(task.key, { path: '//evil.com/x' }), /bắt đầu bằng \//);
  assert.throws(() => p.enableDevhub(task.key), /chưa được thêm/);
});

test('proof pictures: the theme the code is written for (preview_theme_id), the element to show, a caption', async () => {
  const { p, trials } = await liveCase();
  await settle();
  p.tryFix(task.key, { themeId: '139296637136', shot: '.price' });
  await settle();
  assert.equal(trials[1].url, 'https://shop-a.myshopify.com/products/x?preview_theme_id=139296637136');
  assert.equal(trials[1].shot, '.price');
  assert.match(trials[1].caption, /SBCB2BBS-\d+ · \/products\/x · theme 139296637136/);
  // the trial result carries whether the pictures prove anything (the fake trial has no proof → not proven)
  assert.equal(p.get(task.key).trial.proof.ok, false);
  // a theme id the code itself checks is used when the test does not name one
  p.get(task.key).analysis.devhub.code = 'if (Shopify.theme.id !== 123456789) return;\nfix();';
  p.get(task.key).analysis.devhub.test.themeId = null;
  p.tryFix(task.key, {});
  await settle();
  assert.match(trials[2].url, /\?preview_theme_id=123456789$/);
});

test('enable needs a passed trial of the exact code in DevHub, then checks the live store', async () => {
  const { p, calls, trials, probes } = await liveCase();
  await settle();
  await p.approveDevhub(task.key, 'fix2();').done;
  await settle();
  assert.equal(trials.length, 2, 'edited code is tried again once it is in DevHub');
  assert.equal(trials[1].code, 'fix2();');
  await p.enableDevhub(task.key).done;
  const it = p.get(task.key);
  const swap = calls.find((c) => c.prompt.includes('bật code'));
  assert.ok(swap.prompt.includes('// fix2();') && swap.prompt.includes('ĐÃ XÁC NHẬN 2026-11-05'));
  assert.equal(probes[0].url, 'https://shop-a.myshopify.com/products/x');
  assert.equal(probes[0].inject, undefined, 'the live check runs nothing itself');
  assert.deepEqual([it.devhub.live.state, it.devhub.live.previousVersion], ['live', 5]);
  assert.throws(() => p.enableDevhub(task.key), /đã bật/);
});

test('without a passed trial, enabling takes an explicit force', async () => {
  const { p } = await liveCase({ trialVerdict: 'failed' });
  await settle();
  await p.approveDevhub(task.key).done;
  await settle();
  assert.throws(() => p.enableDevhub(task.key), /Chưa thử fix thành công/);
  await p.enableDevhub(task.key, { force: true }).done;
  assert.equal(p.get(task.key).devhub.live.state, 'live');
  assert.equal(p.get(task.key).devhub.live.tried, false);
});

test('code that breaks the live store is commented back right away', async () => {
  const { p, calls } = await liveCase({ liveCheck: false, liveErrors: ['TypeError: boom'] });
  await settle();
  await p.approveDevhub(task.key).done;
  await settle();
  await p.enableDevhub(task.key).done;
  const it = p.get(task.key);
  assert.equal(it.devhub.live.state, 'reverted');
  assert.deepEqual(it.devhub.live.newErrors, ['TypeError: boom']);
  const revert = calls.at(-1).prompt;
  assert.match(revert, /comment lại block/);
  assert.ok(revert.indexOf('ĐÃ XÁC NHẬN') < revert.indexOf('CHỜ XÁC NHẬN'), 'FROM is the enabled block, TO the commented one');
});

test('a live check that never turns green leaves the code on but flags it; an unverified save is not called live', async () => {
  const a = await liveCase({ liveCheck: false });
  await settle();
  await a.p.approveDevhub(task.key).done;
  await settle();
  await a.p.enableDevhub(task.key).done;
  assert.equal(a.p.get(task.key).devhub.live.state, 'live-unverified');
  assert.equal(a.probes.length, 2);
  const b = await liveCase({ replace: { status: 'done', verified: false, previousVersion: 5 } });
  await settle();
  await b.p.approveDevhub(task.key).done;
  await settle();
  await b.p.enableDevhub(task.key).done;
  assert.equal(b.p.get(task.key).devhub.live.state, 'unknown');
  assert.match(b.p.get(task.key).devhub.live.note, /version 5/);
  assert.equal(b.probes.length, 0);
});

test('question tasks are re-checked by an independent session before review; corrections replace the draft', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const calls = [];
  const runner = { run: async (o) => {
    calls.push(o);
    if (o.appendSystem?.includes('KIỂM CHỨNG')) return { costUsd: 0.4, text: reply({
      questions: [
        { q: 'Có ẩn giá cho khách chưa login được không?', verdict: 'confirmed', answer: 'Được: bật Hide price.', answerEn: 'Yes.', evidence: 'knowledge/x' },
        { q: 'Có áp dụng cho từng collection không?', verdict: 'corrected', answer: 'Được, chọn collection trong rule.', answerEn: 'Yes, per rule.', evidence: 'rule.ts:42', note: 'bản đầu nói không' },
      ],
      missed: [],
      comment: 'Tóm tắt: hỏi ẩn giá\nCâu hỏi 1: ...\nTrả lời: Được\nNhờ CS doublecheck lại trước khi gửi khách giúp mình nhé.',
    }) };
    return { costUsd: 1, sessionId: 'sid', text: reply({ type: 'question', comment: 'bản đầu', questions: [
      { q: 'Có ẩn giá cho khách chưa login được không?', answer: 'Được', verified: true, evidence: 'knowledge/x' },
      { q: 'Có áp dụng cho từng collection không?', answer: 'Không', verified: true, evidence: 'đoán' },
    ] }) };
  } };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient('Todo') });
  p.offer(task);
  p.approve(task.key);
  await settle();
  const it = p.get(task.key);
  assert.equal(it.state, 'review');
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].resume, 'a fresh session, not the analysis one');
  assert.equal(calls[1].profile, 'analyze', 'read only');
  assert.ok(calls[1].prompt.includes('"answer": "Không"'), 'the draft answers are given to check');
  assert.deepEqual([it.verify.state, it.verify.confirmed, it.verify.corrected, it.verify.unsure], ['done', 1, 1, 0]);
  assert.equal(it.analysis.questions[1].answer, 'Được, chọn collection trong rule.');
  assert.match(it.comment.text, /^Root Cause: hỏi ẩn giá\nSolution:\n- Câu hỏi 1: .*\n- Trả lời: Được\nResult: Nhờ CS doublecheck lại trước khi gửi khách giúp mình nhé\.\nTechnical Details: Không có thêm\.$/, 'old labels put under the template');
  assert.equal(it.costUsd, 1.4);
});

test('a failed check keeps the drafted answers and says so; tasks without questions are not re-checked', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  let n = 0;
  const runner = { run: async (o) => {
    n++;
    if (o.appendSystem?.includes('KIỂM CHỨNG')) throw new Error('timeout');
    return { text: reply({ type: 'question', comment: 'bản đầu', questions: [{ q: 'a?', answer: 'b' }] }) };
  } };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient('Todo') });
  p.offer(task);
  p.approve(task.key);
  await settle();
  const it = p.get(task.key);
  assert.deepEqual([it.state, it.verify.state], ['review', 'failed']);
  assert.match(it.comment.text, /^Root Cause: bản đầu\n/, 'drafted text kept, put under the 4 sections');
  assert.equal(it.analysis.commentFit, 'auto');
  assert.equal(n, 2);
});

test('question comments keep their labels in BOSS HTML', () => {
  assert.equal(commentHtml('Câu hỏi 2: x?\nTrả lời: y\nHướng dẫn gửi khách (EN): z'),
    '<p><strong>Câu hỏi 2:</strong> x?</p><p><strong>Trả lời:</strong> y</p><p><strong>Hướng dẫn gửi khách (EN):</strong> z</p>');
});

test('auto analysis can be switched off: a new task then waits for approval', async () => {
  const { createPipeline } = await import('../lib/pipeline.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'pl-auto-'));
  let runs = 0;
  const runner = { run: async () => { runs++; return { text: '```json\n{"type":"bug"}\n```', sessionId: 's', costUsd: 0 }; } };
  const p = createPipeline({ statePath: join(dir, 's.json'), runner, client: null, autoAnalyze: true, loadTask: async () => null });
  assert.equal(p.autoAnalyzeOn(), true);
  p.setAutoAnalyze(false);
  const it = p.offer({ key: 'SBCB2BBS-1', title: 't', app: 'Lock' });
  assert.equal(it.state, 'pending');
  assert.equal(it.auto, false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(runs, 0);
});

test('claude runner in stream mode reports each tool call live and still reads the final result', async () => {
  let seen;
  const events = [];
  const spawnImpl = (bin, args) => {
    seen = args;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const lines = [
      { type: 'system', subtype: 'init' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name: 'Read', input: { file_path: '/a/price.ts' } }] } },
      { type: 'assistant', parent_tool_use_id: 't1', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git log -1' } }] } },
      { type: 'result', result: 'xong', session_id: 's2', total_cost_usd: 0.7, is_error: false, permission_denials: [{ tool_name: 'Write', tool_input: { file_path: '/x' } }] },
    ].map((l) => JSON.stringify(l)).join('\n');
    setImmediate(() => {
      // split mid-line: lines must be joined across chunks
      child.stdout.emit('data', lines.slice(0, 50));
      child.stdout.emit('data', lines.slice(50));
      child.emit('close', 0);
    });
    return child;
  };
  const r = await createClaudeRunner({ cwd: '/x', spawnImpl }).run({ prompt: 'p', profile: 'analyze', onEvent: (e) => events.push(e) });
  assert.equal(seen[seen.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(seen.includes('--verbose'));
  assert.deepEqual(events.map((e) => [e.tool, e.sub]), [['Read', false], ['Bash', true]]);
  assert.equal(r.text, 'xong');
  assert.equal(r.sessionId, 's2');
  assert.equal(r.costUsd, 0.7);
  assert.equal(r.denials.length, 1);
});

test('a storefront password the specialist lacked: you give it, the same session checks again, the card never keeps it', async () => {
  const calls = [];
  const access = { kind: 'storefront-password', store: 'shop-a.myshopify.com', url: '/products/x', why: 'xem giá B2B' };
  const answers = [
    { text: reply({ summary: 'S', comment: 'Root Cause: x', needsAccess: access }), sessionId: 'sid', costUsd: 1 },
    { text: `Đã mở bằng pa55 và thấy giá đúng.\n\n\`\`\`json\n${JSON.stringify({ summary: 'S2', comment: 'Root Cause: y', needsAccess: null })}\n\`\`\``, sessionId: 'sid', costUsd: 0.5, denials: [{ tool: 'chrome:fill', input: '{"value":"pa55"}' }] },
  ];
  const runner = { run: async (o) => (calls.push(o), answers.shift()) };
  const { p, dir } = await setup(runner);
  p.offer(task);
  p.approve(task.key);
  await settle();
  const it = p.get(task.key);
  assert.deepEqual(it.escalations.map((e) => e.kind), ['needs-access']);
  assert.match(it.escalations[0].text, /shop-a\.myshopify\.com storefront có password: xem giá B2B/);
  await p.unlock(task.key, { password: ' pa55 ' }).done;
  const again = calls[1];
  assert.equal(again.resume, 'sid');
  assert.equal(again.profile, 'analyze');
  assert.match(again.prompt, /password storefront của shop-a\.myshopify\.com: "pa55"/);
  assert.deepEqual(it.escalations, [], 'checked: nothing left for you');
  assert.equal(it.analysis.summary, 'S2');
  await new Promise((r) => setTimeout(r, 20));
  const saved = await readFile(join(dir, 'p.json'), 'utf8');
  assert.ok(!saved.includes('pa55'), 'password not in the saved state');
  assert.ok(saved.includes('•••'));
  assert.throws(() => p.unlock(task.key), /không cần mở khoá/);
});

test('analysis runs work the storefront like the CLI; the guard hook (app mode) keeps admin read only', () => {
  const { allowed, denied, env } = PROFILES.analyze;
  assert.equal(env.BOSS_GUARD_APP, '1');
  for (const t of ['click', 'fill', 'fill_form', 'type_text', 'press_key', 'evaluate_script', 'handle_dialog']) assert.ok(allowed.includes(`mcp__chrome-devtools__${t}`), t);
  for (const t of ['upload_file', 'drag']) assert.ok(denied.includes(`mcp__chrome-devtools__${t}`), t);
  assert.ok(denied.includes('mcp__claude-in-chrome'), 'claude-in-chrome is not covered by the hook');
});

test('the card lists the step screenshots the specialist saved in the task store folder', async () => {
  const { mkdir: mk, writeFile: wf } = await import('node:fs/promises');
  const logs = await mkdtemp(join(tmpdir(), 'logs-'));
  await mk(join(logs, 'store', task.key), { recursive: true });
  for (const n of ['step-02-sau-khi-add.png', 'step-01-trang-san-pham.png', 'trial-before.png', 'notes.txt']) await wf(join(logs, 'store', task.key, n), 'x');
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const runner = { run: async () => ({ text: reply({ comment: 'c' }), sessionId: 'sid' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: statusClient(), logsDir: logs });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  await settle();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(p.get(task.key).storeShots, ['step-01-trang-san-pham.png', 'step-02-sau-khi-add.png']);
});

test('the comment goes out with the ticked evidence: uploaded first, then attached; a failed upload posts nothing', async () => {
  const { mkdir: mk, writeFile: wf } = await import('node:fs/promises');
  const logs = await mkdtemp(join(tmpdir(), 'logs-'));
  const shots = join(logs, 'store', task.key);
  await mk(shots, { recursive: true });
  for (const n of ['step-01-a.png', 'step-02-b.png', 'trial-before.png']) await wf(join(shots, n), 'png');
  const calls = [];
  let fail = false;
  const client = statusClient('Todo', {
    request_task_attachment_upload: (a) => ({ attachmentId: `id-${a.file_name}`, uploadUrl: `https://u/${a.file_name}`, method: 'PUT', headers: { 'X-Upload-Token': 't' } }),
    add_task_comment: (a) => (calls.push(a), { webUrl: 'w' }),
  });
  const puts = [];
  const uploadFetch = async (url, o) => (puts.push([url, o.method, o.headers['X-Upload-Token'], o.body.length]), { ok: !fail, status: fail ? 500 : 200 });
  let gif = null;
  const makeGif = async (dir, steps) => { gif = steps; await wf(join(dir, 'steps.gif'), 'gif'); };
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const runner = { run: async () => ({ text: reply({ comment: 'c' }), sessionId: 'sid' }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client, logsDir: logs, makeGif, uploadFetch });
  await p.load();
  p.offer(task);
  p.approve(task.key);
  for (let i = 0; i < 200 && p.get(task.key).state !== 'review'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.throws(() => p.approveComment(task.key, 'Root Cause: a', undefined, Array(11).fill(0).map((_, i) => `step-${String(i).padStart(2, '0')}.png`)), /Tối đa 10/);
  await p.approveComment(task.key, 'Root Cause: a', undefined, ['steps.gif', 'trial-before.png', '../../etc/passwd', 'x.js']).done;
  assert.deepEqual(gif, ['step-01-a.png', 'step-02-b.png']);
  assert.deepEqual(puts.map((x) => x[0]), ['https://u/steps.gif', 'https://u/trial-before.png']);
  assert.equal(puts[0][2], 't');
  assert.deepEqual(calls[0].attachments, ['id-steps.gif', 'id-trial-before.png']);
  assert.match(calls[0].content, /Đính kèm: GIF các bước tái hiện trên store; Trước khi sửa/);
  assert.deepEqual(p.get(task.key).comment.attach, ['steps.gif', 'trial-before.png'], 'only real evidence names are kept');
  // a failed upload: no comment at all
  p.get(task.key).comment = { state: 'draft', text: 'c' };
  fail = true;
  await p.approveComment(task.key, 'Root Cause: b', undefined, ['trial-before.png']).done;
  assert.equal(calls.length, 1, 'nothing posted');
  assert.equal(p.get(task.key).comment.state, 'failed');
  assert.match(p.get(task.key).comment.error, /lỗi 500/);
});

test('tự phân tích: one task at a time, most urgent first, and none past the daily budget until you approve it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pipe-'));
  const order = [];
  const runner = { run: async (o) => (order.push(o.prompt), { text: reply({ summary: 's', comment: 'Root Cause: a\nSolution: b\nResult: d\nTechnical Details: c' }), costUsd: 3 }) };
  const p = createPipeline({ loadTask: async () => null, statePath: join(dir, 'p.json'), bus: bus(), runner, client: null, autoAnalyze: true, dailyBudgetUsd: 5 });
  p.offer({ ...task, key: 'K-1', priority: 'Low' });
  p.offer({ ...task, key: 'K-2', priority: 'Medium' });
  p.offer({ ...task, key: 'K-3', priority: 'Urgent' });
  for (let i = 0; i < 10; i++) await settle();
  assert.deepEqual(order, ['/analyze-boss-task K-1', '/analyze-boss-task K-3'], 'the first starts at once; then the most urgent');
  assert.equal(p.budget().spentUsd, 6);
  const waiting = p.get('K-2');
  assert.equal(waiting.state, 'pending', 'past $5: waits');
  assert.match(waiting.note, /hết \$5/);
  // a raised limit (or a new day) lets it start; your approval always does
  p.setDailyBudget(10);
  for (let i = 0; i < 10; i++) await settle();
  assert.equal(order.at(-1), '/analyze-boss-task K-2');
  assert.equal(p.get('K-2').note, null);
});

test('reanalyze: a fresh run with the earlier result kept to compare; no status change, no reopen', async () => {
  const client = statusClient('Todo');
  let n = 0;
  const runner = { run: async () => ({ text: reply({ comment: `Root Cause: v${++n}` }), costUsd: 1 }) };
  const { p } = await setup(runner, client);
  p.offer(task);
  p.approve(task.key);
  await settle();
  assert.match(p.get(task.key).analysis.comment, /v1/);
  assert.throws(() => p.reanalyze('NOPE-1'), /Không có task/);
  p.reanalyze(task.key);
  await settle();
  const it = p.get(task.key);
  assert.equal(it.state, 'review');
  assert.match(it.analysis.comment, /v2/);
  assert.match(it.previous[0].comment, /v1/);
  assert.deepEqual(client.calls, []);
});

test('a prompt too long for one command-line argument goes through stdin', async () => {
  const seen = [];
  const spawnImpl = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    let input = '';
    child.stdin = opts.stdio[0] === 'pipe' ? { end: (s) => (input = s) } : null;
    seen.push({ args, get input() { return input; } });
    setImmediate(() => { child.stdout.emit('data', JSON.stringify({ result: 'ok', is_error: false })); child.emit('close', 0); });
    return child;
  };
  const runner = createClaudeRunner({ cwd: '/x', spawnImpl });
  await runner.run({ prompt: 'ngắn', profile: 'lesson' });
  const big = 'giá '.repeat(30000);
  await runner.run({ prompt: big, profile: 'lesson' });
  assert.equal(seen[0].args[1], 'ngắn');
  assert.ok(!seen[1].args.includes(big));
  assert.equal(seen[1].input, big);
});
