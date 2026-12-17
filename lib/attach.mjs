// Evidence attached to the comment you approve: screenshots from the task's store folder (step-NN… taken by the
// specialist, trial-before/after from the trial fix, live after enabling the code) and a GIF made from the step
// screenshots. Uploaded with the app's BOSS token (request_task_attachment_upload → PUT → attachmentId).

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const EVIDENCE = /^((step-\d{2}[a-z0-9-]{0,60}|trial-before|trial-after|live-before|live)\.png|(live-before|live-after)\.(mp4|gif))$/;
export const STEPS_GIF = 'steps.gif';
const MAX_IMAGE = 10 * 1024 * 1024; // BOSS limit for images
export const MAX_ATTACH = 10;

export function evidenceLabel(name) {
  if (name === STEPS_GIF) return 'GIF các bước tái hiện trên store';
  if (name === 'trial-before.png') return 'Trước khi sửa (thử fix, khách vãng lai)';
  if (name === 'trial-after.png') return 'Sau khi sửa (thử fix, khách vãng lai)';
  if (name === 'live.png') return 'Store thật sau khi thêm code';
  if (name === 'live-before.png') return 'Store thật trước khi thêm code';
  if (/^live-before\.(mp4|gif)$/.test(name)) return 'Video store thật trước khi thêm code';
  if (/^live-after\.(mp4|gif)$/.test(name)) return 'Video store thật sau khi thêm code';
  const m = /^step-(\d+)-?(.*)\.png$/.exec(name);
  return m ? `Bước ${Number(m[1])}${m[2] ? `: ${m[2].replaceAll('-', ' ')}` : ''}` : name;
}

// step screenshots → one looping GIF (1.5 s a frame), smaller until it fits the 10 MB image limit
export async function makeStepsGif(dir, steps, run = convert) {
  if (steps.length < 2) throw new Error('Cần ít nhất 2 ảnh từng bước để ghép GIF');
  const out = join(dir, STEPS_GIF);
  for (const width of [1000, 760, 560]) {
    await run(['-delay', '150', '-loop', '0', ...steps.map((s) => join(dir, s)), '-resize', `${width}x>`, '-layers', 'Optimize', out]);
    if ((await stat(out)).size <= MAX_IMAGE) return out;
  }
  throw new Error('GIF vẫn lớn hơn 10 MB sau khi thu nhỏ');
}

function convert(args) {
  return new Promise((resolve, reject) => execFile('convert', args, { timeout: 120000 }, (err) => (err ? reject(new Error(`ImageMagick: ${err.message}`)) : resolve())));
}

// → attachmentIds, in the order of files; throws on the first failure (nothing is posted then)
export async function uploadEvidence({ client, key, files, fetchImpl = fetch }) {
  const ids = [];
  for (const f of files) {
    const bytes = await readFile(f.path);
    const max = f.mime.startsWith('image/') ? MAX_IMAGE : 50 * 1024 * 1024;
    if (bytes.length > max) throw new Error(`${f.name} lớn hơn ${max / 1024 / 1024} MB`);
    const slot = await client.callTool('request_task_attachment_upload', { task: key, file_name: f.name, mime_type: f.mime, size: bytes.length });
    if (!slot?.attachmentId || !slot.uploadUrl) throw new Error(`Không xin được chỗ tải lên cho ${f.name}`);
    const res = await fetchImpl(slot.uploadUrl, { method: slot.method || 'PUT', headers: slot.headers ?? {}, body: bytes });
    if (!res.ok) throw new Error(`Tải ${f.name} lên BOSS lỗi ${res.status}`);
    ids.push(slot.attachmentId);
  }
  return ids;
}
