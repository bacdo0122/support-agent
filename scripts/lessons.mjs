#!/usr/bin/env node
// Đọc kho kiến thức chung của Phòng Support từ CLI (skill /analyze-boss-task dùng), chỉ đọc:
//   node scripts/lessons.mjs <Solution|Quote|Lock> [từ khoá ...]    # bài học đã duyệt của app (+ "Chung"), khớp từ khoá xếp trước
//   node scripts/lessons.mjs <App> --pack                            # thêm gói kiến thức app + phần app trong bản đồ tính năng
// Cùng nguồn với app: data/lessons.json, knowledge/apps/<App>.md, knowledge/modules.md.

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModuleMap } from '../lib/knowledge.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APPS = ['Solution', 'Quote', 'Lock'];
const words = (s) => String(s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}_-]+/u).filter((w) => w.length > 2);

export function rank(lessons, app, query) {
  const q = new Set(words(query));
  return lessons
    .filter((l) => l.state === 'approved' && (l.app === app || l.app === 'Chung'))
    .map((l) => {
      const w = new Set(words(`${l.topic} ${l.text}`));
      let hit = 0;
      for (const x of q) if (w.has(x)) hit++;
      return { l, hit };
    })
    .sort((a, b) => b.hit - a.hit || (a.l.app === app ? -1 : 1))
    .map((x) => x);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [app, ...rest] = process.argv.slice(2);
  if (!APPS.includes(app)) {
    console.error('Cách dùng: node scripts/lessons.mjs <Solution|Quote|Lock> [--pack] [từ khoá ...]');
    process.exit(1);
  }
  const pack = rest.includes('--pack');
  const query = rest.filter((x) => x !== '--pack').join(' ');
  if (pack) {
    console.log(`# Gói kiến thức ${app}\n${readFileSync(join(ROOT, 'knowledge', 'apps', `${app}.md`), 'utf8').trim()}\n`);
    const map = parseModuleMap(readFileSync(join(ROOT, 'knowledge', 'modules.md'), 'utf8'));
    if (map[app]) console.log(`# Bản đồ tính năng ${app}\n${map[app]}\n`);
  }
  const ranked = rank(JSON.parse(readFileSync(join(ROOT, 'data', 'lessons.json'), 'utf8')), app, query);
  const shown = query ? ranked.filter((x) => x.hit > 0).slice(0, 25) : ranked;
  console.log(`# Bài học đã duyệt (${app} + Chung): ${shown.length}/${ranked.length}${query ? ` khớp "${query}"` : ''}`);
  for (const { l } of shown) console.log(`- [${l.app}${l.topic ? ` · ${l.topic}` : ''}] ${l.text}${l.fromTask ? ` (${l.fromTask})` : ''}`);
}
