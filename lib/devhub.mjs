// DevHub writes done by the server with the app's BOSS token (no Claude run): one click on "Duyệt & thêm code DevHub"
// saves a new version with the code ACTIVE (your click is the confirmation), the previous version is kept so it can
// be restored exactly. The old two-step flow (commented block, then "Bật code") is only kept for cards written before.

const asList = (h) => (Array.isArray(h) ? h : h?.items ?? h?.rows ?? h?.versions ?? h?.history ?? []);

// The block as it goes live: marked, so a later approval of the same task replaces it instead of adding a second one.
export function liveBlock(key, purpose, code, date) {
  const one = String(purpose ?? '').replace(/\s+/g, ' ').trim();
  const body = String(code ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return [`// [${key}] support-agent ${date} START — ĐÃ DUYỆT${one ? ` — ${one}` : ''}`, body, `// [${key}] END`].join('\n');
}

// OLD without any earlier block of this task (commented "CHỜ XÁC NHẬN" or live), so re-approving replaces it
export function withoutBlock(content, key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(content).replace(new RegExp(`\\n*^// \\[${k}\\][^\\n]*START[^\\n]*\\n[\\s\\S]*?^// \\[${k}\\] END[^\\n]*\\n?`, 'gm'), '\n').replace(/\n{3,}$/g, '\n');
}

export function appendBlock(old, block) {
  const base = String(old ?? '');
  if (!base.trim()) return `${block}\n`;
  return `${base}${base.endsWith('\n') ? '' : '\n'}\n${block}\n`;
}

async function supportKey(client, app) {
  const rows = asList(await client.callTool('devhub_read', { method: 'support_types', app_handle: app }));
  const js = rows.find((r) => r.supportKey === 'js' && r.enabled !== false);
  if (!js) throw new Error(`DevHub của ${app} không có loại "js" đang bật`);
  return 'js';
}

// → {previousVersion, version, old, next, replaced}; throws before saving when anything is unclear
export async function deployBlock({ client, app, domain, key, block, message }) {
  const support_key = await supportKey(client, app);
  const base = { app_handle: app, domain, support_key };
  const top = asList(await client.callTool('devhub_read', { ...base, method: 'history', limit: 1 }))[0];
  const previousVersion = top?.version ?? null;
  const read = await client.callTool('devhub_read', { ...base, method: 'content' });
  const old = typeof read === 'string' ? read : read?.content;
  if (typeof old !== 'string') throw new Error('Không đọc được code DevHub hiện tại: không lưu gì');
  const kept = withoutBlock(old, key);
  const next = appendBlock(kept, block);
  const saved = await client.callTool('devhub_write', { ...base, method: 'save', content: next, commit_message: message });
  const check = await client.callTool('devhub_read', { ...base, method: 'content' });
  const now = typeof check === 'string' ? check : check?.content;
  if (now !== next) throw Object.assign(new Error('Đã lưu nhưng đọc lại không khớp nội dung vừa lưu: xem DevHub'), { saved: true, previousVersion, old });
  return { previousVersion, version: saved?.version ?? null, old, next, replaced: kept !== old };
}

// back to exactly what was there before: restore the previous version, or save the old text when there was none
export async function restoreBlock({ client, app, domain, previousVersion, old }) {
  const support_key = await supportKey(client, app);
  const base = { app_handle: app, domain, support_key };
  const r = previousVersion != null
    ? await client.callTool('devhub_write', { ...base, method: 'restore', version: previousVersion })
    : await client.callTool('devhub_write', { ...base, method: 'save', content: old ?? '', commit_message: 'support-agent: khôi phục code trước khi duyệt' });
  const check = await client.callTool('devhub_read', { ...base, method: 'content' });
  const now = typeof check === 'string' ? check : check?.content;
  return { version: r?.version ?? null, verified: typeof old === 'string' ? now === old : null };
}
