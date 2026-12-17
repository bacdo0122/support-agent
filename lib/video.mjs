// Frames recorded from the throwaway Chrome (CDP Page.startScreencast) → a video: mp4 with ffmpeg when it is
// installed, else an animated GIF with ImageMagick. Each frame lasts until the next one (the page only sends a frame
// when it repaints); the last one is held a little so the result can be seen.

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (bin, args) => new Promise((resolve, reject) => execFile(bin, args, { timeout: 180000, maxBuffer: 16 * 1024 * 1024 }, (err) => (err ? reject(err) : resolve())));
export const hasFfmpeg = () => run('ffmpeg', ['-version']).then(() => true, () => false);

const MAX_FRAMES = 150;
const HOLD_LAST = 2; // seconds

// frames: [{data: base64 jpeg, ts: seconds}] → {path, kind: 'mp4'|'gif'} or null when there is nothing to show
export async function framesToVideo(frames, outBase, { ffmpeg = hasFfmpeg, exec = run } = {}) {
  if (!frames?.length) return null;
  let list = frames;
  if (list.length > MAX_FRAMES) {
    const step = list.length / MAX_FRAMES;
    list = Array.from({ length: MAX_FRAMES }, (_, i) => frames[Math.floor(i * step)]);
    list[list.length - 1] = frames.at(-1);
  }
  const dir = await mkdtemp(join(tmpdir(), 'frames-'));
  try {
    const names = [];
    for (const [i, f] of list.entries()) {
      const n = `f${String(i).padStart(4, '0')}.jpg`;
      await writeFile(join(dir, n), Buffer.from(f.data, 'base64'));
      names.push(n);
    }
    const dur = list.map((f, i) => Math.min(5, Math.max(0.04, (list[i + 1]?.ts ?? f.ts + HOLD_LAST) - f.ts)));
    if (await ffmpeg()) {
      const concat = names.map((n, i) => `file '${join(dir, n)}'\nduration ${dur[i].toFixed(3)}`).join('\n') + `\nfile '${join(dir, names.at(-1))}'\n`;
      await writeFile(join(dir, 'list.txt'), concat);
      const out = `${outBase}.mp4`;
      await exec('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vsync', 'vfr', '-pix_fmt', 'yuv420p',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', out]);
      return { path: out, kind: 'mp4', frames: list.length, size: (await stat(out)).size };
    }
    const out = `${outBase}.gif`;
    const args = ['-loop', '0'];
    names.forEach((n, i) => args.push('-delay', String(Math.max(4, Math.round(dur[i] * 100))), join(dir, n)));
    args.push('-resize', '900x>', '-layers', 'Optimize', out);
    await exec('convert', args);
    return { path: out, kind: 'gif', frames: list.length, size: (await stat(out)).size };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
