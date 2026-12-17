// One-off (23/11/2026): data/cases/<KEY>/ (13 loose files) + data/history.jsonl → data/tasks/<KEY>/ (lib/taskdir.mjs).
// The old folder and file are renamed *.bak-<date>, not deleted. Run with the server stopped:
//   node scripts/migrate-tasks.mjs [--dry]
import { readFile, writeFile, readdir, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTIONS, inputMd, ordered, linkEvidence } from '../lib/taskdir.mjs';
import { LOGS } from '../lib/claude.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = join(ROOT, 'data');
const OLD = join(DATA, 'cases');
const HIST = join(DATA, 'history.jsonl');
const TASKS = join(DATA, 'tasks');
const DRY = process.argv.includes('--dry');
const STAMP = '20261123';
const logsDir = process.env.AUTOFIX_LOGS_DIR || LOGS;

const exists = (p) => stat(p).then(() => true, () => false);
const jsonl = async (p) => (await readFile(p, 'utf8').catch(() => '')).split('\n').filter((l) => l.trim()).flatMap((l) => {
  try {
    return [JSON.parse(l)];
  } catch {
    return [];
  }
});

if (await exists(join(DATA, `cases.bak-${STAMP}`))) throw new Error('Đã chuyển rồi (có data/cases.bak-…)');
const history = await jsonl(HIST);
const caseKeys = (await readdir(OLD).catch(() => [])).filter((k) => /^[A-Z0-9]+-\d+$/.test(k));
const keys = [...new Set([...caseKeys, ...history.map((e) => e.key).filter(Boolean)])].sort();
const report = [];

for (const key of keys) {
  const src = join(OLD, key);
  const dst = join(TASKS, key);
  const input = {};
  const analysis = {};
  let reportMd = null;
  const timeline = [];
  if (caseKeys.includes(key)) {
    for (const f of await readdir(src)) {
      const p = join(src, f);
      if (f === 'messages.jsonl') for (const m of await jsonl(p)) timeline.push({ kind: 'talk', ...m });
      else if (f === 'decisions.jsonl') for (const m of await jsonl(p)) timeline.push({ kind: 'decision', ...m });
      else if (f === 'tools.jsonl') for (const m of await jsonl(p)) timeline.push({ kind: 'tool', ...m });
      else {
        const [file, section] = SECTIONS[f] ?? [];
        const text = await readFile(p, 'utf8');
        if (file === 'input') input[section] = text;
        else if (file === 'report') reportMd = text;
        else if (file === 'analysis') analysis[section] = f.endsWith('.json') ? JSON.parse(text) : text;
        else report.push(`${key}: bỏ qua file lạ ${f}`);
      }
    }
  }
  for (const e of history.filter((x) => x.key === key)) timeline.push(e);
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  report.push(`${key}: ${caseKeys.includes(key) ? `hồ sơ (${Object.keys(input).length} đầu vào, ${Object.keys(analysis).length} mục phân tích${reportMd ? ', báo cáo' : ''}) + ` : ''}${timeline.length} dòng timeline`);
  if (DRY) continue;
  await mkdir(dst, { recursive: true });
  if (Object.keys(input).length) await writeFile(join(dst, 'input.md'), inputMd(input));
  if (reportMd != null) await writeFile(join(dst, 'report.md'), reportMd);
  if (Object.keys(analysis).length) await writeFile(join(dst, 'analysis.json'), JSON.stringify(ordered(analysis), null, 1));
  await writeFile(join(dst, 'timeline.jsonl'), timeline.map((e) => JSON.stringify(e)).join('\n') + (timeline.length ? '\n' : ''));
  await linkEvidence(dst, logsDir, key);
}

// pipeline items point at their case folder
const pipe = join(DATA, 'pipeline.json');
const ptext = await readFile(pipe, 'utf8').catch(() => null);
const moved = ptext ? (ptext.match(/data\/cases\//g) ?? []).length : 0;
if (!DRY) {
  if (ptext) await writeFile(pipe, ptext.replaceAll('/data/cases/', '/data/tasks/'));
  if (await exists(OLD)) await rename(OLD, join(DATA, `cases.bak-${STAMP}`));
  if (await exists(HIST)) await rename(HIST, `${HIST}.bak-${STAMP}`);
}
console.log(report.join('\n'));
console.log(`\n${keys.length} task · ${caseKeys.length} hồ sơ cũ · ${history.length} dòng lịch sử · ${moved} đường dẫn caseDir trong pipeline.json${DRY ? ' (chạy thử, chưa ghi gì)' : ''}`);
