import { readFile } from 'node:fs/promises';
import { evidenceConfidence } from '../lib/confidence.mjs';
const items = JSON.parse(await readFile(new URL('../data/pipeline.json', import.meta.url), 'utf8'));
const t = {};
for (const it of items) {
  const a = it.analysis; if (!a?.confidence) continue;
  const e = evidenceConfidence(a, { storefront: !!a.intake?.storefront });
  const k = `${a.modelConfidence ?? a.confidence}→${e.level}`; t[k] = (t[k] ?? 0) + 1;
  if ((a.modelConfidence ?? a.confidence) === 'high' && e.level !== 'high') console.log(it.key, e.level, e.reasons.map((r) => r.text).join('; '));
}
console.log(t);
