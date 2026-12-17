// Kiểm chứng trên dev store (08/12/2026). The user's own store `dev-bac-dv-store` is the only store the analysis may WRITE to
// (guard hook ~/.claude/hooks/boss-browser-guard.py: env BOSS_GUARD_DEVSTORE=1, that one store only). Used to check "nếu dùng
// version/module X thì …" and workarounds nobody tried, instead of writing "chưa test". Off by default (settings.devStore).
// Before every run the app checks the dev environment (ports, storefront, which monorepo commit it runs) and says so in the
// prompt; when it is down the specialist writes "chưa kiểm trên dev store" and does not guess.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readShopProfile, profileLine } from './shopprofile.mjs';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEV_STORE = 'dev-bac-dv-store';
export const DEV_DOMAIN = `${DEV_STORE}.myshopify.com`;
// emb (admin UI), emb-backend, api (the removed gateway, socat → 4066): see memory dev-env-bacdv1
// the public tunnel the Shopify admin iframe and the storefront scripts go through (Cloudflare 530 / error 1033 = tunnel down)
export const DEV_TUNNEL = 'https://dev-b2b-solution-emb-bacdv1.dev-bsscommerce.com/';
export const DEV_PORTS = [{ port: 4021, name: 'admin UI (apps/cms)' }, { port: 4066, name: 'backend (apps/backend)' }, { port: 4020, name: 'api (socat → 4066)' }];
// env for the Claude runs that may use the dev store; the guard reads it
export const DEV_ENV = { BOSS_GUARD_DEVSTORE: '1' };

async function alive(port, fetchImpl) {
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(4000) });
    return r.status > 0 && r.status < 600;
  } catch {
    return false;
  }
}

async function git(args, exec) {
  try {
    return String((await exec('git', ['-C', join(ROOT, 'monorepo'), ...args], { timeout: 15000 })).stdout ?? '').trim();
  } catch {
    return null;
  }
}

// → {ok, at, problems[], ports:{4021:bool…}, profile, commit, branch, dirty, behind}
export async function checkDevEnv({ fetchImpl = fetch, exec = run, readProfile = readShopProfile, now = () => new Date().toISOString() } = {}) {
  const at = now();
  const problems = [];
  const ports = {};
  for (const { port, name } of DEV_PORTS) {
    ports[port] = await alive(port, fetchImpl);
    if (!ports[port]) problems.push(`cổng ${port} (${name}) không phản hồi`);
  }
  // ports can be up while the tunnel is down (cloudflared service alive but not connected to the edge)
  const tunnel = await fetchImpl(DEV_TUNNEL, { signal: AbortSignal.timeout(8000) }).then((r) => r.status, () => 0);
  if (tunnel === 530 || tunnel === 0) problems.push(`tunnel Cloudflare không kết nối (${tunnel === 530 ? 'lỗi 1033: sudo systemctl restart cloudflared' : 'không gọi được'}): admin app và script storefront của dev store không tới được máy này`);
  const profile = await readProfile(DEV_DOMAIN).catch((err) => ({ domain: DEV_DOMAIN, at, error: err.message }));
  if (!profile || profile.error) problems.push(`không đọc được storefront ${DEV_DOMAIN}${profile?.error ? ` (${profile.error})` : ''}`);
  else if (!profile.solution && !profile.password) problems.push('storefront dev không in cấu hình B2B Solution (app embed chưa bật?)');
  const commit = await git(['rev-parse', '--short', 'HEAD'], exec);
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], exec);
  const dirtyOut = await git(['status', '--porcelain', '--untracked-files=no'], exec);
  const behind = await git(['rev-list', '--count', 'HEAD..origin/master'], exec);
  return {
    ok: problems.length === 0, at, problems, ports, profile: profile ?? null, commit, branch,
    dirty: dirtyOut == null ? null : dirtyOut.split('\n').filter(Boolean).length,
    behind: behind == null || behind === '' ? null : Number(behind),
  };
}

// what the card shows in one line
export function devEnvLine(e) {
  if (!e) return '';
  if (!e.ok) return `không dùng được: ${e.problems.join('; ')}`;
  return `sẵn sàng · ${e.commit ?? '?'} (${e.branch ?? '?'}${e.dirty ? `, ${e.dirty} file sửa dở` : ''}${e.behind ? `, trễ ${e.behind} commit so với master` : ''}) · ${profileLine(e.profile)}`;
}

export const DEV_RULES = `Khi nào dùng dev store: khi một khẳng định loại "app"/"workaround"/"platform" mà đọc code CHƯA đủ chắc, nhất là câu hỏi có điều kiện ("nếu dùng version/module/setting X thì … có làm được không, ra kết quả gì"), phương án chưa ai test, hoặc cần thấy hành vi thật (giá, phí ship, discount, hiển thị) thay vì suy từ code. Không dùng cho: cấu hình/rule của store KHÁCH (vẫn phải đọc store khách), theme hoặc app khác của khách, khẳng định về production (xem luật "app (code mới)"), điều đã rõ từ code + tiền lệ.
Cách làm: mở tab riêng, list_pages ngay trước mỗi click/fill, làm đúng điều kiện cần kiểm (đặt setting/rule trong admin app của dev store, tạo sản phẩm/khách/tag test nếu cần, vào storefront dev xem kết quả, chụp ảnh nếu hữu ích). Chỉ store này được thao tác ghi; store khách vẫn chỉ đọc. Không dùng dữ liệu hay email của khách thật trên dev store. Không gửi email hay đặt hàng thật.
Dọn dẹp: sau khi kiểm xong đưa rule/setting/sản phẩm/khách test về trạng thái trước đó (hoặc xoá thứ bạn tạo). Không dọn được → ghi "restored": false và nói rõ còn lại gì.
Ghi kết quả: thêm vào json mục "devStoreChecks":[{"question":"điều cần kiểm","setup":"đã đặt gì trên dev store","result":"thấy gì","restored":true|false}] (KHÔNG ghi dev store vào "checks": mục đó chỉ dành cho store khách). Dẫn kết quả vào claim như "đã thử trên dev store (commit <hash>, <ngày>): …". Kết quả này là hành vi của code máy local, chỉ nói được "cơ chế chạy như vậy"; muốn nói store khách đang có hành vi đó vẫn cần hồ sơ/cấu hình của store khách. Chỉ kiểm được version/gói mà dev store đang chạy: không đổi được thì nói rõ "chưa kiểm được ở v<x>".`;

// one block for the specialist (and the reviewer: sees which checks were done there)
export function devStoreText(e) {
  if (!e) return '';
  if (!e.ok) {
    return `\n\n## Dev store ${DEV_STORE}: KHÔNG dùng được lúc này (app kiểm lúc ${e.at})\n${e.problems.map((p) => `- ${p}`).join('\n')}\nKhông kiểm trên dev store và không đoán kết quả: điều cần kiểm ở đó ghi "chưa kiểm trên dev store" trong claim/needs.`;
  }
  const p = e.profile?.solution;
  const lines = [
    `Store: ${DEV_STORE} (admin https://admin.shopify.com/store/${DEV_STORE}, storefront https://${DEV_DOMAIN}). Đây là store CỦA USER: chỉ store này được thao tác GHI; mọi store khác vẫn chỉ đọc.`,
    `Môi trường đã kiểm lúc ${e.at}: ${DEV_PORTS.map((x) => x.port).join(', ')} đều chạy. Storefront dev: ${profileLine(e.profile) || 'đọc được'}${p?.version ? ` (script v${p.version})` : ''}.`,
    `Code app trên dev chạy từ monorepo máy local: nhánh ${e.branch ?? '?'}, commit ${e.commit ?? '?'}${e.dirty ? `, ${e.dirty} file đang sửa dở` : ''}${e.behind ? `, trễ ${e.behind} commit so với origin/master` : ''}. Có thể khác production.`,
  ];
  return `\n\n## Dev store để kiểm chứng (bật, môi trường chạy)\n${lines.map((l) => `- ${l}`).join('\n')}\n${DEV_RULES}`;
}

// the analysis' own record of what was tried there; used by the card and the confidence
export function devChecksOf(a) {
  return Array.isArray(a?.devStoreChecks) ? a.devStoreChecks.filter((c) => c && typeof c === 'object' && (c.question || c.result)) : [];
}
