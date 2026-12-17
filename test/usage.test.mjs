import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUsage } from '../lib/usage.mjs';

test("usage: the app's headless sessions (sdk-cli) out of all sessions ccusage reports", async () => {
  const projects = await mkdtemp(join(tmpdir(), 'usage-'));
  const dir = join(projects, '-work-BSS');
  await mkdir(dir);
  await writeFile(join(dir, 'app-1.jsonl'), '{"type":"mode"}\n{"type":"user","entrypoint":"sdk-cli","sessionId":"app-1"}\n');
  await writeFile(join(dir, 'me-1.jsonl'), '{"type":"user","entrypoint":"cli","sessionId":"me-1"}\n');
  const rows = [
    { period: 'app-1', totalTokens: 100, inputTokens: 1, outputTokens: 9, cacheReadTokens: 80, cacheCreationTokens: 10, totalCost: 0.5 },
    { period: 'me-1', totalTokens: 900, inputTokens: 2, outputTokens: 98, cacheReadTokens: 700, cacheCreationTokens: 100, totalCost: 2 },
    { period: 'other-project', totalTokens: 1000, totalCost: 3 },
  ];
  let args;
  const seen = [];
  const u = createUsage({ cwd: '/work/BSS', projectsDir: projects, runCcusage: async (a) => ((args = a), JSON.stringify({ session: rows })), onChange: (v) => seen.push(v) });
  await u.refresh();
  const v = u.view();
  assert.deepEqual([v.app.tokens, v.app.sessions, v.app.cacheRead, v.app.cost], [100, 1, 80, 0.5]);
  assert.deepEqual([v.all.tokens, v.all.sessions, v.all.cost], [2000, 3, 5.5]);
  assert.deepEqual(args.slice(0, 3), ['session', '--json', '--offline']);
  assert.equal(seen.length, 1);
});

test('usage: a ccusage failure is reported, the last numbers stay', async () => {
  const u = createUsage({ cwd: '/nowhere', projectsDir: '/nowhere', runCcusage: async () => { throw new Error('npx not found'); } });
  await u.refresh();
  assert.match(u.view().error, /npx not found/);
  assert.equal(u.view().app, null);
});
