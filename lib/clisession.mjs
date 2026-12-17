// What you did on a task in your own Claude Code CLI sessions (entrypoint cli, not the app's `claude -p` runs):
// sessions whose file mentions the task key, cut to your messages, Claude's short replies and the commands/edits it ran.
// Used as a second source of "what the engineer really did" when the BOSS comment does not say.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const CLI_DIR = join(homedir(), '.claude', 'projects', '-home-bss-group-BSS');
const MAX_DIGEST = 9000;
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

function humanOf(e) {
  if (e?.type !== 'user' || e.isMeta || e.isSidechain) return '';
  let c = e.message?.content;
  if (Array.isArray(c)) c = c.filter((x) => x?.type === 'text').map((x) => x.text).join('\n');
  c = String(c ?? '').trim();
  return !c || c.startsWith('<') || c.startsWith('[Request interrupted') ? '' : c;
}

// → lines of one session between its first and last mention of the key
export function digestSession(raw, key) {
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  if (entries.some((e) => e.entrypoint && e.entrypoint !== 'cli')) return '';
  const hit = (e) => JSON.stringify(e).includes(key);
  const first = entries.findIndex(hit);
  if (first < 0) return '';
  const last = entries.length - 1 - [...entries].reverse().findIndex(hit);
  const out = [];
  for (const e of entries.slice(first, last + 1)) {
    const h = humanOf(e);
    if (h) { out.push(`BẠN: ${clip(h, 400)}`); continue; }
    if (e.type !== 'assistant' || e.isSidechain) continue;
    for (const b of e.message?.content ?? []) {
      if (b.type === 'text' && b.text?.trim()) out.push(`CLAUDE: ${clip(b.text, 500)}`);
      else if (b.type === 'tool_use') {
        const n = String(b.name ?? '');
        if (/devhub_write|add_task_comment|update_task|update_task_comment/.test(n)) out.push(`CÔNG CỤ ${n.replace(/^mcp__.*?__/, '')}: ${clip(JSON.stringify(b.input), 700)}`);
        else if (n === 'Bash') out.push(`LỆNH: ${clip(b.input?.command, 200)}`);
        else if (/^(Edit|Write)$/.test(n)) out.push(`SỬA FILE: ${b.input?.file_path}`);
      }
    }
  }
  return out.join('\n');
}

// sessions touched since `since` that mention the key → one digest (newest sessions last), cut to MAX_DIGEST from the end
export async function cliWork({ key, since, dir = CLI_DIR, maxChars = MAX_DIGEST }) {
  let names;
  try { names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return ''; }
  const from = Date.parse(since) - 3600000;
  const parts = [];
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try { st = await stat(p); } catch { continue; }
    if (Number.isFinite(from) && st.mtimeMs < from) continue;
    const raw = await readFile(p, 'utf8').catch(() => '');
    if (!raw.includes(key)) continue;
    const d = digestSession(raw, key);
    if (d) parts.push({ at: st.mtimeMs, d });
  }
  const text = parts.sort((a, b) => a.at - b.at).map((x) => x.d).join('\n---\n');
  return text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
}
