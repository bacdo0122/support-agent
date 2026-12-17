// Hồ sơ store (27/11/2026): what the customer's storefront itself prints, read with one plain GET (no browser, no login,
// nothing sent but a page view). The Solution app embed (config-header.liquid, monorepo origin/master e66d6d59ff) prints
// <script id="bss-b2b-config-data"> with BSS_B2B.version (script v3/v5), planCode and shopModules (every module, on/off),
// on every page, the /password page included. Shopify prints Shopify.theme. Facts read here count as checked.

// module codes → the names on the app's admin (apps/backend shop const + admin labels)
export const MODULE_NAMES = {
  qb: 'Volume Pricing', cp: 'Custom Pricing', pl: 'Price Lists', sr: 'Shipping Rate', ef: 'Extra Fee', amo: 'Order Limits',
  qi: 'Quantity Increments', nt: 'Net Terms', dc: 'Discount Codes', bogo: 'Buy One Get One', tax_display: 'Tax Display',
  tax_exempt: 'Tax Exempt', te: 'Tax Exempt', td: 'Tax Display', act: 'Auto Tags', form: 'Registration Forms', mo: 'Manual Orders',
  cart_note: 'Orders Custom Fields', mc: 'Multi-currency', public_api: 'Public API', pos: 'POS Pricing',
};

const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36' };

// the facts in one page's HTML
export function parseStorefront(html, finalUrl = '') {
  const h = String(html ?? '');
  const out = { password: /\/password\/?$/.test(new URL(finalUrl || 'https://x/').pathname) };
  const theme = h.match(/Shopify\.theme\s*=\s*(\{[^;]*?\})\s*;/)?.[1];
  if (theme) {
    try {
      const t = JSON.parse(theme);
      out.theme = { name: t.name ?? null, id: t.id ?? null, schema: t.schema_name ?? null, version: t.schema_version ?? null, role: t.role ?? null };
    } catch {}
  }
  const cfg = h.match(/<script id="bss-b2b-config-data">([\s\S]*?)<\/script>/)?.[1];
  if (cfg) {
    const s = { version: Number(cfg.match(/BSS_B2B\.version\s*=\s*(\d+)/)?.[1]) || null, plan: cfg.match(/BSS_B2B\.planCode\s*=\s*"([^"]*)"/)?.[1] ?? null };
    const mods = cfg.match(/BSS_B2B\.shopModules\s*=\s*JSON\.parse\('([^']*)'\)/)?.[1];
    if (mods) {
      try {
        const list = JSON.parse(mods);
        s.on = list.filter((m) => Number(m.status) === 1).map((m) => m.code);
        s.off = list.filter((m) => Number(m.status) !== 1).map((m) => m.code);
      } catch {}
    }
    // guests get the rules only when "B2B rules for logged-in customers only" is off (or RF / MC on): the guest page tells which
    s.guestPayload = !/Skipped for guest visitors/.test(cfg);
    out.solution = s;
  } else if (/bss-b2b-[a-z0-9-]+\.js/.test(h)) {
    // the embed is on, but a guest gets no config: "B2B rules for logged-in customers only" on, RF and MC off
    out.solution = { version: null, plan: null, guestPayload: false, guestNoConfig: true };
  } else out.solution = null;
  out.lock = /id="bss-lock-store-data"|bss-ltap-hide-price|id="bss-lock-/.test(h);
  return out;
}

// /account/login → shopify.com/<id>/account (new customer accounts: sign-in code by email) or a form here (classic)
async function accountsKind(domain, fetchImpl) {
  try {
    const r = await fetchImpl(`https://${domain}/account/login`, { headers: UA, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const loc = r.headers?.get?.('location') ?? '';
    if (r.status >= 300 && r.status < 400) {
      if (/shopify\.com\/\d+\/account|\/customer_authentication|account\.[^/]+\/?/i.test(loc) && !/\/account\/login/.test(loc)) return 'new';
      if (/\/password/.test(loc)) return 'unknown';
      if (/\/account\/login/.test(loc)) return 'classic';
      return 'unknown';
    }
    if (r.status === 200) {
      const html = await r.text();
      return /customer\[email\]|form_type"? value="customer_login|id="customer_login"/i.test(html) ? 'classic' : /shopify\.com\/\d+\/account/.test(html) ? 'new' : 'unknown';
    }
  } catch {}
  return 'unknown';
}

export async function readShopProfile(domain, { fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain ?? '')) return null;
  const at = now();
  try {
    const r = await fetchImpl(`https://${domain}/`, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!r.ok) return { domain, at, error: `HTTP ${r.status}` };
    const p = parseStorefront(await r.text(), r.url || `https://${domain}/`);
    const accounts = p.password ? 'unknown' : await accountsKind(domain, fetchImpl);
    return { domain, at, url: r.url || null, ...p, accounts };
  } catch (err) {
    return { domain, at, error: err.message };
  }
}

const names = (codes) => codes.map((c) => MODULE_NAMES[c] ?? c).join(', ');

// what the profile settles and what it leaves open, so the specialist uses the right branch and knows what to go and read
function unknownLines(p) {
  const s = p.solution;
  const out = [];
  if (s?.version) out.push(`PHIÊN BẢN: store chạy script v${s.version}${s.plan ? `, gói ${s.plan}` : ''}. Câu trả lời khác nhau giữa v3/v5 thì dùng ĐÚNG nhánh v${s.version} và nói rõ "store đang chạy v${s.version}"; không liệt kê cả hai nhánh.`);
  else out.push('PHIÊN BẢN: chưa biết store chạy v3 hay v5 (hồ sơ không đọc được). Câu trả lời khác nhau giữa các version thì chia theo version và ghi cần xác nhận version ở đâu; không chọn một nhánh.');
  out.push('CHƯA BIẾT (phải đọc admin/rule JSON trước khi khẳng định, lời khách kể không thay được): rule cụ thể của module (tag, giá, kiểu áp: toàn đơn hay sản phẩm áp dụng, ưu tiên…), setting từng module, tình trạng thật của sản phẩm/collection.');
  return out;
}

// one block for the specialist and the reviewer
export function profileText(p) {
  if (!p) return '';
  if (p.error) return `\n\n## Hồ sơ store ${p.domain} (app đọc storefront lúc ${p.at})\nKhông đọc được (${p.error}): tự kiểm như bình thường.\n- ${unknownLines(p).join('\n- ')}`;
  const lines = [];
  lines.push(`Storefront: ${p.password ? 'ĐANG ĐẶT PASSWORD (chuyển tới /password)' : 'mở công khai'}${p.url ? ` · ${p.url}` : ''}`);
  if (p.theme) lines.push(`Theme live: "${p.theme.name}" (ID ${p.theme.id}, ${p.theme.schema ?? '?'} ${p.theme.version ?? ''})`.trim());
  const s = p.solution;
  if (s) {
    if (s.guestNoConfig) lines.push('B2B Solution app embed: BẬT, nhưng trang khách vãng lai không in cấu hình (setting "B2B rules for logged-in customers only" BẬT, Registration Form và Multi-currency TẮT) → version/gói/module không đọc được từ trang khách vãng lai: đọc admin hoặc đăng nhập');
    else lines.push(`B2B Solution app embed: BẬT · script v${s.version ?? '?'} · gói ${s.plan ?? '?'}`);
    if (s.on) lines.push(`Module BẬT: ${names(s.on) || 'không có'}`);
    if (s.off) lines.push(`Module TẮT: ${names(s.off) || 'không có'}`);
    if (!s.guestNoConfig) lines.push(s.guestPayload ? 'Khách vãng lai vẫn nhận rule/payload (setting "B2B rules for logged-in customers only" đang tắt, theo trang khách vãng lai)' : 'Setting "B2B rules for logged-in customers only" đang BẬT (trang khách vãng lai ghi "Skipped for guest visitors")');
  } else lines.push('B2B Solution app embed: không thấy trên trang (chưa bật embed, hoặc store không dùng Solution)');
  lines.push(`B2B Lock trên trang: ${p.lock ? 'có' : 'không thấy'}`);
  if (p.accounts !== 'unknown') lines.push(`Tài khoản khách: ${p.accounts === 'new' ? 'kiểu MỚI (đăng nhập bằng mã gửi email)' : 'kiểu cũ (classic, email + mật khẩu)'}`);
  lines.push(...unknownLines(p));
  return `\n\n## Hồ sơ store ${p.domain} (app tự đọc từ storefront lúc ${p.at}, trang khách vãng lai; ĐÃ KIỂM, dùng như căn cứ "config", không cần mở lại để xác nhận)\n${lines.map((l) => `- ${l}`).join('\n')}\n- Thông tin này đọc từ thẻ bss-b2b-config-data / Shopify.theme trên trang (app embed in ra). Gói, version, module bật/tắt lấy ở đây; chi tiết rule (tag nào, giá nào) vẫn phải đọc admin/rule JSON.`;
}

// one line for the card
export function profileLine(p) {
  if (!p) return '';
  if (p.error) return `không đọc được (${p.error})`;
  const s = p.solution;
  return [p.password ? 'có password' : 'công khai', s ? `Solution v${s.version ?? '?'} · ${s.plan ?? '?'}` : 'không thấy Solution', s?.on ? `bật: ${names(s.on)}` : '',
    p.theme ? `theme ${p.theme.name}` : '', p.accounts === 'new' ? 'tài khoản kiểu mới' : p.accounts === 'classic' ? 'tài khoản classic' : '', p.lock ? 'có Lock' : ''].filter(Boolean).join(' · ');
}
