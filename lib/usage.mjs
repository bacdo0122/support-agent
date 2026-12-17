// Token use of the app vs all Claude Code use on this machine, last 7 days, from ccusage (it reads the session
// transcripts in ~/.claude/projects). The app's runs are the headless ones (`claude -p`, entrypoint "sdk-cli")
// in the folder of the app's working directory; subagents are counted in their parent session by ccusage.

import { execFile } from 'node:child_process';
import { readdir, open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CCUSAGE = 'ccusage@20.0.51';
const DAY = 86400000;

const ymd = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10).replaceAll('-', ''); // ICT
const slug = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

// first lines of a transcript until one says how the session was started
async function entrypointOf(file) {
  const fh = await open(file).catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split('\n').slice(0, 60)) {
      const m = /"entrypoint":"([^"]+)"/.exec(line);
      if (m) return m[1];
    }
    return null;
  } finally {
    await fh.close();
  }
}

const sum = (rows) => rows.reduce((t, r) => ({
  tokens: t.tokens + (r.totalTokens ?? 0),
  input: t.input + (r.inputTokens ?? 0),
  output: t.output + (r.outputTokens ?? 0),
  cacheRead: t.cacheRead + (r.cacheReadTokens ?? 0),
  cacheWrite: t.cacheWrite + (r.cacheCreationTokens ?? 0),
  cost: t.cost + (r.totalCost ?? 0),
  sessions: t.sessions + 1,
}), { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, sessions: 0 });

export function createUsage({ cwd, onChange = () => {}, everyMs = 10 * 60000, days = 7, projectsDir = join(homedir(), '.claude', 'projects'),
  runCcusage = defaultRun, now = Date.now }) {
  const state = { at: null, days, app: null, all: null, error: null, running: false };
  const kinds = new Map(); // transcript file → entrypoint (it never changes)
  let timer = null;

  async function appSessions() {
    const dir = join(projectsDir, slug(cwd));
    const ids = new Set();
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(dir, name);
      if (!kinds.has(file)) {
        const st = await stat(file).catch(() => null);
        if (!st || now() - st.mtimeMs > (days + 1) * DAY) continue; // too old to matter (not cached: it may be resumed)
        kinds.set(file, await entrypointOf(file));
      }
      if (kinds.get(file) === 'sdk-cli') ids.add(name.slice(0, -6));
    }
    return ids;
  }

  async function refresh() {
    if (state.running) return state;
    state.running = true;
    try {
      const since = ymd(now() - (days - 1) * DAY);
      const out = await runCcusage(['session', '--json', '--offline', '--since', since]);
      const rows = JSON.parse(out).session ?? [];
      const ids = await appSessions();
      Object.assign(state, { at: new Date(now()).toISOString(), app: sum(rows.filter((r) => ids.has(r.period))), all: sum(rows), error: null });
    } catch (err) {
      state.error = String(err.message ?? err).slice(0, 300);
    } finally {
      state.running = false;
      onChange(view());
    }
    return state;
  }

  const view = () => ({ at: state.at, days: state.days, app: state.app, all: state.all, error: state.error });
  return {
    view,
    refresh,
    start() {
      refresh();
      timer = setInterval(refresh, everyMs);
    },
    stop: () => clearInterval(timer),
  };
}

function defaultRun(args) {
  return new Promise((resolve, reject) => {
    execFile('npx', ['-y', CCUSAGE, ...args], { timeout: 180000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}
