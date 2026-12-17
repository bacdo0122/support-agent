// ?demo=1: three fake tasks go through the whole flow, the way real ones do, for showing the app to the team.
// Everything happens in this browser tab: the buttons of a demo task never reach the server, nothing runs Claude,
// nothing is written to BOSS, DevHub or a store. Steps that wait for you (approve, comment, trial, enable) wait for a click.
// ?demo=1&speed=2 makes it faster; the banner on top changes the speed and resets the demo.
// With the (demo) auto-analysis switch on, a waiting demo task starts by itself a few seconds later, like a new task
// with AUTO_ANALYZE: no approval and its BOSS status left as is. Off: it waits for your Duyệt.

export const isDemoKey = (key) => /^SBCB2BBS-900\d$/.test(String(key ?? ''));

const MODEL = { clerk: 'code', receptionist: 'haiku', librarian: 'sonnet', editor: 'sonnet' };
const NAME = { clerk: 'Thư ký hồ sơ', receptionist: 'Lễ tân', librarian: 'Thủ thư', reviewer: 'Kiểm định', review2: 'Kiểm định lần 2', editor: 'Biên tập' };
const stepName = (role, app) => ({ analyst: `Chuyên gia ${app}`, consult: `Chuyên gia ${app}`, redo: `Chuyên gia ${app} (làm lại)`, followup: `Chuyên gia ${app} (cập nhật)` }[role] ?? NAME[role]);

// what the staff "do" while a step runs (tool calls shown live in the Phòng ban card)
const ACTIONS = {
  Solution: ['BOSS-SBC: search_tasks', 'Chạy lệnh: git -C monorepo fetch origin', 'Chạy lệnh: git -C monorepo show origin/master:apps/extensions/packages/storefront-ts/src/installation/themeConfig.ts',
    'Tìm: miniCart', 'Đọc cart.ts', 'chrome-devtools: navigate_page https://demo-b2b-dawn.myshopify.com/products/wholesale-mug', 'chrome-devtools: take_snapshot',
    'chrome-devtools: navigate_page https://demo-b2b-dawn.myshopify.com/cart', '↳ Đọc CartDrawer.ts', 'chrome-devtools: list_console_messages'],
  Lock: ['BOSS-SBC: read_task_comments', 'Chạy lệnh: git -C b2b_lock/login-api-v2 log -1', 'Tìm: hidePrice', 'Đọc rule-matcher.ts',
    'chrome-devtools: navigate_page https://demo-lock-store.myshopify.com/collections/all', 'chrome-devtools: take_snapshot', 'Đọc collection.js'],
  Quote: ['BOSS-SBC: search_tasks', 'Chạy lệnh: git -C b2b_quote/b2b-customer-portal-api log -1', 'Tìm: pricingIntegration', 'Đọc quote-price.service.ts', '↳ Tìm: B2B_SOLUTION'],
  reviewer: ['Đọc themeConfig.ts', 'Chạy lệnh: git -C monorepo log -5 --oneline origin/master', 'BOSS-SBC: read_task SBCB2BBS-5575', 'chrome-devtools: navigate_page https://demo-b2b-dawn.myshopify.com/cart'],
  consult: ['Chạy lệnh: git -C monorepo grep "draftOrder" origin/master', 'Đọc draft-order.service.ts', 'Tìm: quote'],
};

// ---------- the three tasks ----------
const DEVHUB_CODE = `(function () {
  // chỉ chạy trên theme live đang dùng (Dawn 15)
  if (!window.Shopify || !Shopify.theme || Shopify.theme.id !== 151234567890) return;
  window.bssB2BHooks = window.bssB2BHooks || { filters: {}, actions: {} };
  window.bssB2BHooks.filters['custom:config_theme/installation'] = function (config) {
    config.miniCart = Object.assign({}, config.miniCart, {
      itemPrice: 'cart-drawer-items .cart-item__price-wrapper',
      subtotal: 'cart-drawer .totals__total-value',
    });
    return config;
  };
})();`;

const TASKS = [
  {
    key: 'SBCB2BBS-9001', app: 'Solution', priority: 'Urgent', reporter: 'CS (demo)',
    title: 'Issue (VP): Giá Volume Pricing không hiện trong cart drawer trên theme Dawn',
    prefetch: { comments: 2, crisp: 18 }, images: { saved: 3, failed: 0 },
    steps: [
      ['clerk', 4, '2 comment, 18 tin Crisp, 3 ảnh', 'Lễ tân', 0],
      ['receptionist', 6, 'bug', 'Thủ thư', 0.01],
      ['librarian', 9, '3/12 tiền lệ · 5/40 bài học', 'Chuyên gia Solution', 0.08],
      ['analyst', 32, 'bug · tin cậy high', 'Kiểm định', 1.24],
      ['reviewer', 20, 'fix · 6/7 khẳng định đúng · sửa solution', 'Biên tập', 0.71],
      ['editor', 8, 'đúng template', 'Giám đốc', 0.05],
    ],
    analysis: {
      task: 'SBCB2BBS-9001', app: 'Solution', store: 'demo-b2b-dawn.myshopify.com', type: 'bug', confidence: 'high',
      summary: 'Khách wholesale thấy giá Volume Pricing đúng ở trang sản phẩm và /cart, nhưng trong cart drawer vẫn là giá gốc.',
      rootCause: 'Theme Dawn bản mới đổi cart drawer sang component <cart-drawer-items>; selector cart drawer trong cấu hình cài đặt sẵn không còn khớp nên app không gắn được giá VP vào cart drawer (trang /cart vẫn dùng selector cũ nên đúng).',
      solution: 'Thêm selector cart drawer cho theme này bằng code DevHub (hook cài đặt, chỉ chạy trên theme live hiện tại). Không cần sửa file theme.',
      checks: [
        { what: 'store', result: '/cart hiện giá VP đúng; cart drawer hiện giá gốc, phần tử giá không có thuộc tính của app.' },
        { what: 'admin', result: 'Module Volume Pricing đang bật, rule "Wholesale tiers" áp cho tag wholesale.' },
      ],
      needs: [],
      devhub: { purpose: 'Gắn giá VP vào cart drawer của theme Dawn 15', code: DEVHUB_CODE, notes: 'Chỉ chạy trên theme 151234567890 (theme live). Không đổi file theme.',
        test: { path: '/cart', check: "!!document.querySelector('cart-drawer-items [bss-b2b-cart-item-price]')", ready: 'cart-drawer' } },
      intake: { type: 'bug', apps: ['Solution'], crossApp: false, summary: 'Giá VP không hiện trong cart drawer', missing: [] },
      review: {
        verdict: 'fix', confidence: 'high', changed: ['solution'], missed: [],
        claims: [
          { claim: 'Cần sửa file cart-drawer.liquid của theme để thêm thuộc tính cho app', verdict: 'corrected', fix: 'Không cần sửa theme: khai báo selector cart drawer qua hook cài đặt trong DevHub là đủ', evidence: '(demo) installation/themeConfig.ts đọc selector miniCart từ filter custom:config_theme/installation' },
          { claim: 'Theme Dawn 15 dùng component <cart-drawer-items>', verdict: 'confirmed', evidence: '(demo) snapshot store' },
        ],
      },
      comment: `Root Cause: Theme Dawn bản mới khách đang dùng đổi cấu trúc cart drawer, nên app không nhận ra vị trí giá trong cart drawer và không hiện giá Volume Pricing ở đó (trang giỏ hàng /cart vẫn hiện đúng).
Solution: Mình đã thêm code DevHub khai báo vị trí giá trong cart drawer cho theme này. Code chỉ chạy trên theme live hiện tại, không sửa file theme của khách.
Technical Details:
- Theme: Dawn 15 (ID 151234567890), module Volume Pricing, rule "Wholesale tiers".
- Trang ảnh hưởng: cart drawer; trang sản phẩm và /cart không đổi.
Result: Đã thêm code vào DevHub và bật trên store, cart drawer hiện đúng giá VP với tài khoản wholesale. Nhờ CS doublecheck lại trên store khách giúp mình nhé.`,
    },
    chatReply: '(Demo) Đã kiểm tra lại: code chỉ chạy khi Shopify.theme.id là 151234567890, nên draft theme và theme khác không bị ảnh hưởng. Kết luận giữ nguyên.',
  },
  {
    key: 'SBCB2BBS-9002', app: 'Lock', priority: 'High', reporter: 'CS (demo)',
    title: 'Issue (Lock): Khách chưa đăng nhập vẫn thấy giá ở trang collection',
    prefetch: { comments: 1, crisp: 12 }, images: { saved: 1, failed: 0 },
    steps: [
      ['clerk', 4, '1 comment, 12 tin Crisp, 1 ảnh', 'Lễ tân', 0],
      ['receptionist', 6, 'bug · thiếu 1 thông tin', 'Thủ thư', 0.01],
      ['librarian', 8, '2/9 tiền lệ · 3/40 bài học', 'Chuyên gia Lock', 0.06],
      ['analyst', 26, 'bug · tin cậy high', 'Kiểm định', 1.02],
      ['reviewer', 16, 'wrong · 2/5 khẳng định đúng', 'Chuyên gia Lock', 0.64],
      ['redo', 18, 'làm lại · tin cậy medium', 'Kiểm định', 0.55],
      ['review2', 12, 'ok · 5/5 khẳng định đúng', 'Biên tập', 0.48],
      ['editor', 7, 'đúng template', 'Giám đốc', 0.05],
    ],
    analysis: {
      task: 'SBCB2BBS-9002', app: 'Lock', store: 'demo-lock-store.myshopify.com', type: 'config', confidence: 'medium',
      summary: 'Rule ẩn giá cho khách chưa đăng nhập chạy ở trang sản phẩm nhưng trang collection vẫn hiện giá.',
      rootCause: 'Rule ẩn giá đang chỉ chọn trang sản phẩm; trang collection chưa nằm trong phạm vi áp dụng của rule. (Lần đầu chuyên gia kết luận do theme lỗi; kiểm định trả hồ sơ, chuyên gia kiểm lại cấu hình rule và sửa.)',
      solution: 'Hướng dẫn CS thêm trang collection vào phạm vi áp dụng của rule ẩn giá. Không cần code.',
      checks: [{ what: 'store', result: 'Trang sản phẩm đã ẩn giá với khách vãng lai; /collections/all vẫn hiện giá.' }, { what: 'admin', result: 'Rule ẩn giá chỉ chọn trang sản phẩm.' }],
      needs: ['Tài khoản test có tag wholesale để kiểm lại phía khách đã đăng nhập'],
      devhub: null,
      intake: { type: 'bug', apps: ['Lock'], crossApp: false, summary: 'Trang collection vẫn hiện giá với khách chưa đăng nhập', missing: ['tài khoản test'] },
      review: { verdict: 'ok', confidence: 'medium', changed: [], missed: [], claims: [{ claim: 'Rule chỉ chọn trang sản phẩm', verdict: 'confirmed', evidence: '(demo) admin Lock' }] },
      comment: `Root Cause: Không phải lỗi app: rule ẩn giá cho khách chưa đăng nhập hiện chỉ áp cho trang sản phẩm, trang collection chưa được chọn nên vẫn hiện giá.
Solution: Thêm trang collection vào phạm vi áp dụng của rule ẩn giá rồi lưu lại.
Technical Details:
- Store: demo-lock-store, rule ẩn giá cho khách chưa đăng nhập.
- Đã kiểm: trang sản phẩm ẩn giá đúng, /collections/all vẫn hiện giá.
Result: Chờ CS/khách cập nhật rule; cần thêm một tài khoản test có tag wholesale để kiểm lại phía khách đã đăng nhập. Nhờ CS doublecheck lại trên store khách giúp mình nhé.`,
    },
    escalations: [{ kind: 'needs-info', text: 'Cần hỏi CS/khách: tài khoản test có tag wholesale để kiểm lại sau khi khách đăng nhập' }],
    reviewFirst: { claim: 'Theme collection-card render giá trước khi app ẩn giá', verdict: 'wrong', fix: 'Rule chưa chọn trang collection', evidence: '(demo) admin Lock: Apply on = Product pages' },
    chatReply: '(Demo) Đã kiểm tra lại: tag của khách vãng lai không liên quan; chỉ cần thêm trang collection vào rule.',
  },
  {
    key: 'SBCB2BBS-9003', app: 'Quote', priority: 'Normal', reporter: 'CS (demo)',
    title: 'Question (Quote): Giá trong quote có lấy giá B2B Custom Pricing của app Solution không?',
    prefetch: { comments: 2, crisp: 30 }, images: { saved: 0, failed: 0 },
    steps: [
      ['clerk', 4, '2 comment, 30 tin Crisp', 'Lễ tân', 0],
      ['receptionist', 6, 'question · liên app Quote+Solution', 'Thủ thư', 0.01],
      ['librarian', 8, '4/12 tiền lệ · 2/40 bài học', 'Chuyên gia Quote', 0.07],
      ['analyst', 24, 'question · hỏi Solution', 'Chuyên gia Solution', 0.96],
      ['consult', 16, 'trả lời high: giá CP/PL không tự vào quote', 'Chuyên gia Quote', 0.52, 'Solution'],
      ['followup', 9, 'cập nhật · tin cậy high', 'Kiểm định', 0.31],
      ['reviewer', 15, 'ok · 6/6 khẳng định đúng', 'Biên tập', 0.58],
      ['editor', 7, 'đúng template', 'Giám đốc', 0.05],
    ],
    analysis: {
      task: 'SBCB2BBS-9003', app: 'Quote', store: 'demo-quote-store.myshopify.com', type: 'question', confidence: 'high',
      summary: 'Khách hỏi giá trong form báo giá có tự dùng giá B2B (Custom Pricing) của app Solution không.',
      rootCause: 'Không phải lỗi: mặc định Quote dùng giá Shopify; giá B2B của Solution chỉ vào quote khi bật tích hợp giá với B2B Solution.',
      solution: 'Trả lời khách: bật tích hợp giá với B2B Solution trong cài đặt của Quote nếu muốn quote dùng giá Custom Pricing / Price List.',
      checks: [{ what: 'admin', result: 'Tích hợp giá với B2B Solution đang tắt.' }],
      needs: [],
      devhub: null,
      questions: [
        { q: 'Giá trong quote có tự lấy giá Custom Pricing của B2B Solution không?', answer: 'Không tự lấy. Chỉ khi bật tích hợp giá với B2B Solution trong cài đặt của Quote thì giá trong quote mới theo rule CP/PL đang áp cho khách.',
          answerEn: 'Not by default. Quote prices follow your B2B Solution Custom Pricing / Price List rules only after the B2B Solution pricing integration is turned on in the Quote settings.', verified: true, verdict: 'confirmed', evidence: '(demo) chuyên gia Solution + code Quote' },
      ],
      consults: [{ app: 'Solution', question: 'Solution có đẩy giá CP/PL sang app Quote khi khách tạo quote không?', answer: 'Không tự đẩy. Quote chỉ đọc giá B2B khi bật tích hợp giá; khi đó giá lấy theo rule CP/PL đang áp cho khách.', evidence: '(demo) monorepo origin/master', confidence: 'high' }],
      intake: { type: 'question', apps: ['Quote', 'Solution'], crossApp: true, crossWhy: 'giá B2B nằm ở Solution', summary: 'Hỏi quote có dùng giá B2B không', missing: [] },
      review: { verdict: 'ok', confidence: 'high', changed: [], missed: [], claims: [{ claim: 'Mặc định quote dùng giá Shopify', verdict: 'confirmed', evidence: '(demo)' }] },
      comment: `Root Cause: Không phải lỗi, khách hỏi giá trong quote có tự dùng giá B2B Custom Pricing của app Solution không.
Solution:
- Giá trong quote có tự lấy giá Custom Pricing không: Không tự lấy; chỉ khi bật tích hợp giá với B2B Solution trong cài đặt của Quote thì giá quote mới theo rule CP/PL của khách.
Technical Details:
- Store hiện đang tắt tích hợp giá với B2B Solution.
Hướng dẫn gửi khách (EN):
- Not by default. Quote prices follow your B2B Solution Custom Pricing / Price List rules only after the B2B Solution pricing integration is turned on in the Quote settings.
Result: Nhờ CS doublecheck lại trước khi gửi khách giúp mình nhé.`,
    },
    chatReply: '(Demo) Đã kiểm tra lại: Volume Pricing cũng theo cùng tích hợp này; kết luận giữ nguyên.',
  },
];

const blockOf = (key, purpose, code) => [`// [${key}] autofix-boss ${new Date().toISOString().slice(0, 10)} START — CHỜ XÁC NHẬN — ${purpose}`, ...code.split('\n').map((l) => (l ? `// ${l}` : '//')), `// [${key}] END`].join('\n');

// a small fake storefront screenshot for the trial / live pictures
export function demoShot(name) {
  const ok = !['trial-before.png', 'live-before.png', 'live-before.gif'].includes(name);
  const title = { 'trial-before.png': 'Trước: cart drawer hiện giá gốc', 'trial-after.png': 'Sau khi chạy code: giá VP', 'live.png': 'Store thật sau khi thêm code',
    'live-before.png': 'Store thật trước khi thêm code', 'live-before.gif': 'Video trước (demo)', 'live-after.gif': 'Video sau (demo)' }[name] ?? name;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
<rect width="480" height="300" fill="#f6f5f2"/><rect width="480" height="40" fill="#1d2026"/><text x="16" y="26" fill="#fff" font-family="sans-serif" font-size="15">demo-b2b-dawn.myshopify.com · DEMO</text>
<rect x="250" y="40" width="230" height="260" fill="#fff" stroke="#ddd"/><text x="266" y="72" font-family="sans-serif" font-size="16" font-weight="bold" fill="#222">Giỏ hàng</text>
<rect x="266" y="90" width="56" height="56" fill="#cfd8e3"/><text x="334" y="110" font-family="sans-serif" font-size="13" fill="#222">Wholesale mug × 24</text>
<text x="334" y="134" font-family="sans-serif" font-size="15" fill="${ok ? '#1f8a5b' : '#b33'}" font-weight="bold">${ok ? '$6.80 (VP −15%)' : '$8.00'}</text>
${ok ? '' : '<line x1="334" y1="140" x2="420" y2="140" stroke="#b33" stroke-width="2" stroke-dasharray="4 3"/>'}
<text x="266" y="200" font-family="sans-serif" font-size="13" fill="#555">Tạm tính</text><text x="400" y="200" font-family="sans-serif" font-size="14" fill="#222" font-weight="bold">${ok ? '$163.20' : '$192.00'}</text>
<rect x="16" y="60" width="210" height="150" fill="#e9e5dc"/><text x="28" y="240" font-family="sans-serif" font-size="14" fill="#333">${title}</text>
<text x="28" y="264" font-family="sans-serif" font-size="12" fill="${ok ? '#1f8a5b' : '#b33'}">${ok ? 'check = true · 0 lỗi console' : 'check = false (còn lỗi)'}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// the server's own rules (lib/shadow.mjs) for a demo item: computed only, nothing written
async function preview(it, posted) {
  try {
    const r = await fetch('/api/shadow/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ analysis: it.analysis, verify: it.verify, escalations: it.escalations, storeShots: it.storeShots, trial: it.trial, devhub: it.devhub, chat: it.chat, ...(posted != null ? { posted } : {}) }) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export function createDemo({ speed = 1, onChange = () => {}, auto = () => false, handoff = () => true } = {}) {
  const shadowLog = []; // demo tasks finished in this tab: decision + what you did (not in the real board)
  let T = 0; // demo clock in seconds (scaled by speed)
  let rate = speed;
  const timers = [];
  const items = new Map();
  const at = (sec) => new Date(Date.now() - sec * 1000).toISOString();
  const later = (sec, fn) => timers.push({ t: T + sec, fn });

  function fresh(def, n) {
    return {
      demo: true, key: def.key, title: def.title, app: def.app, priority: def.priority, reporter: def.reporter, due: '', source: 'auto',
      state: 'pending', createdAt: at(120 + n * 60), updatedAt: new Date().toISOString(), analysis: null, report: '', comment: null, devhub: null,
      bossStatus: null, office: null, escalations: [], chat: [], denials: [], costUsd: null, caseDir: `data/tasks/${def.key} (demo, không có thật)`,
    };
  }
  const reset = () => {
    timers.length = 0;
    TASKS.forEach((def, n) => items.set(def.key, fresh(def, n)));
    onChange();
  };

  // byItself: started by auto-analysis, so (as in the app) the BOSS status is not moved
  function startAnalysis(it, byItself = false) {
    const def = TASKS.find((x) => x.key === it.key);
    Object.assign(it, { state: 'queued', auto: byItself, autoAt: null, bossStatus: byItself ? null : { state: 'moving' }, startedAt: new Date().toISOString(), error: null, office: null, escalations: [] });
    later(byItself ? 1 : 2.5, () => {
      if (!byItself) it.bossStatus = { state: 'moved', via: 'token' };
      it.state = 'analyzing';
      it.prefetch = def.prefetch;
      it.images = def.images;
      it.run = { t0: T, def };
    });
  }

  // steps of a running analysis from the demo clock
  function officeAt(it) {
    const { t0, def } = it.run;
    const e = T - t0;
    let acc = 0;
    let finished = true;
    const steps = def.steps.map(([role, dur, note, to, cost, app]) => {
      const start = acc;
      acc += dur;
      const state = e >= acc ? 'done' : e >= start ? 'running' : 'waiting';
      if (state !== 'done') finished = false;
      const a = app ?? (['analyst', 'redo', 'followup'].includes(role) ? def.app : null);
      const s = { id: app ? `${role}:${app}` : role, role, app: a, name: stepName(role, a), model: MODEL[role] ?? 'opus', state, to };
      if (state !== 'waiting') s.startedAt = at(e - start);
      if (state === 'done') Object.assign(s, { note, seconds: Math.round(dur * 6), costUsd: cost });
      const acts = role === 'consult' ? ACTIONS.consult : ['reviewer', 'review2'].includes(role) ? ACTIONS.reviewer : ['analyst', 'redo', 'followup'].includes(role) ? ACTIONS[def.app] : null;
      if (acts && state !== 'waiting') {
        const ran = Math.min(e, acc) - start;
        const n = Math.max(1, Math.floor(ran * 0.8));
        s.tools = n;
        // newest first: action k happened k / 0.8 s after the step started
        s.recent = Array.from({ length: Math.min(n, 10) }, (_, i) => {
          const k = n - 1 - i;
          return { at: at(e - start - k / 0.8), text: acts[k % acts.length] };
        });
      }
      return s;
    });
    return { steps, finished };
  }

  function finishAnalysis(it, steps) {
    const def = TASKS.find((x) => x.key === it.key);
    const a = structuredClone(def.analysis);
    if (def.reviewFirst) a.review.claims = [def.reviewFirst, ...a.review.claims];
    Object.assign(it, {
      state: 'review', run: null, office: steps, analysis: a, finishedAt: new Date().toISOString(),
      costUsd: Math.round(steps.reduce((s, x) => s + (x.costUsd ?? 0), 0) * 100) / 100,
      report: `## Báo cáo (DEMO, dữ liệu giả)\n\n1. Tóm tắt task: ${a.summary}\n2. Nguyên nhân: ${a.rootCause}\n3. Cách giải quyết: ${a.solution}\n\nTiền lệ, code và store trong báo cáo này đều là dữ liệu minh hoạ.`,
      comment: { state: 'draft', text: a.comment }, devhub: a.devhub ? { state: 'proposed' } : null, escalations: def.escalations ?? [],
      verify: a.questions ? { state: 'done', confirmed: a.questions.length, corrected: 0, unsure: 0, missed: [] } : null,
    });
    preview(it).then((p) => {
      if (p) it.shadow = { ...p.shadow, demo: true };
      onChange();
    });
  }
  // after a demo comment is posted: what the app would do on BOSS (status, worklog), shown only
  function posted(it) {
    it.comment = { ...it.comment, state: 'posted' };
    if (!handoff()) return;
    it.handoff = { at: new Date().toISOString(), demo: true };
    preview(it).then((p) => {
      it.handoff = { ...it.handoff, status: { state: 'moved', from: 'In Progress' }, log: { state: 'logged', minutes: p?.minutes ?? 30, day: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) } };
      onChange();
    });
  }

  // the buttons of a demo task
  function act(key, action, body = {}) {
    const it = items.get(key);
    if (!it) return;
    const def = TASKS.find((x) => x.key === key);
    const a = it.analysis;
    switch (action) {
      case 'approve': if (['pending', 'failed'].includes(it.state)) startAnalysis(it); break;
      case 'cancel': Object.assign(it, { state: 'pending', run: null, office: null, bossStatus: null, autoAt: T + 30 }); break; // not straight back in
      case 'skip':
      case 'done':
        it.state = action === 'done' ? 'done' : 'skipped';
        if (it.shadow) {
          const text = it.comment?.state === 'posted' ? it.comment.text : null;
          const row = { key, title: it.title, app: it.app, at: new Date().toISOString(), shadow: it.shadow, skipReason: action === 'skip' ? body.reason ?? null : null, edit: null };
          shadowLog.unshift(row);
          if (text != null) preview(it, text).then((p) => (row.edit = p?.edit ?? null, onChange()));
        }
        later(25, () => items.set(key, fresh(def, TASKS.indexOf(def)))); // back in the queue for the next demo
        break;
      case 'comment':
        it.comment = { state: 'posting', text: body.text ?? it.comment?.text ?? '' };
        later(3, () => posted(it));
        break;
      case 'devhub': if (a?.devhub) devhubWrite(it, body.code ?? a.devhub.code); break;
      case 'trial': {
        const code = body.code || it.devhub?.code || a?.devhub?.code;
        it.trial = { state: 'running', at: new Date().toISOString() };
        later(7, () => (it.trial = { state: 'passed', at: new Date().toISOString(), code, shots: ['trial-before.png', 'trial-after.png'], url: `https://${a.store}${a.devhub.test.path}`,
          before: { check: false, errors: 0, blocked: 3 }, after: { check: true, errors: 0, blocked: 3 } }));
        break;
      }
      // one click: new DevHub version with the code active, checked on the store (all in this tab, nothing sent)
      case 'deploy':
        if (!a?.devhub) break;
        it.devhub = { state: 'deploying', mode: 'live', at: new Date().toISOString() };
        later(4, () => (it.devhub = { ...it.devhub, state: 'checking', domain: a.store, app: 'bss-b2b-solution', previousVersion: 12, version: 13, block: `// [${it.key}] support-agent START — ĐÃ DUYỆT\n${body.code ?? a.devhub.code}\n// [${it.key}] END` }));
        // "thêm code DevHub + comment": the comment waits, then goes out with the store before/after
        if (body.comment) it.comment = { state: 'waiting', text: body.comment.text ?? '', attach: body.comment.attach ?? [] };
        later(12, () => {
          it.liveFiles = ['live-after.gif', 'live-before.gif', 'live-before.png', 'live.png'];
          it.devhub = { ...it.devhub, state: 'live', note: 'Store thật: hết lỗi, không có lỗi console mới', at: new Date().toISOString() };
          if (it.comment?.state === 'waiting') it.comment = { ...it.comment, state: 'posting', attach: [...new Set([...(it.comment.attach ?? []), ...it.liveFiles])] };
        });
        later(15, () => it.comment?.state === 'posting' && posted(it));
        break;
      case 'restore':
        if (it.devhub?.mode !== 'live') break;
        it.devhub = { ...it.devhub, state: 'restoring' };
        later(4, () => (it.devhub = { ...it.devhub, state: 'reverted', note: 'Bạn đã khôi phục version 12', at: new Date().toISOString() }));
        break;
      case 'enable':
        if (it.devhub?.state !== 'written') break;
        it.devhub = { ...it.devhub, live: { state: 'enabling' } };
        later(3, () => (it.devhub = { ...it.devhub, live: { state: 'checking' } }));
        later(9, () => (it.devhub = { ...it.devhub, live: { state: 'live', at: new Date().toISOString(), shot: true, version: 13, previousVersion: 12 } }));
        break;
      case 'ask':
        it.chat = [...(it.chat ?? []), { role: 'user', text: body.text ?? '', at: new Date().toISOString() }];
        it.asking = true;
        later(8, () => {
          if (!it.asking) return;
          it.asking = false;
          it.chat = [...it.chat, { role: 'assistant', text: def.chatReply, at: new Date().toISOString(), costUsd: 0.21 }];
        });
        break;
      case 'askstop': it.asking = false; break;
      default: break;
    }
    it.updatedAt = new Date().toISOString();
    onChange();
  }
  function devhubWrite(it, code) {
    const a = it.analysis;
    it.devhub = { state: 'running' };
    later(4, () => (it.devhub = { state: 'written', domain: a.store, version: 12, previousVersion: 11, code, block: blockOf(it.key, a.devhub.purpose, code) }));
  }

  // ~4 updates a second
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    T += ((now - last) / 1000) * rate;
    last = now;
    let changed = false;
    for (const x of timers.filter((x) => x.t <= T)) {
      timers.splice(timers.indexOf(x), 1);
      x.fn();
      changed = true;
    }
    // auto-analysis on: a waiting task starts by itself, one every few seconds
    let next = 3;
    for (const it of items.values()) {
      if (it.state !== 'pending') continue;
      if (!auto()) {
        it.autoAt = null;
        continue;
      }
      it.autoAt ??= T + next;
      next += 4;
      if (T >= it.autoAt) {
        startAnalysis(it, true);
        changed = true;
      }
    }
    for (const it of items.values()) {
      if (it.state !== 'analyzing' || !it.run) continue;
      const { steps, finished } = officeAt(it);
      if (finished) finishAnalysis(it, steps);
      else it.office = steps;
      it.updatedAt = new Date().toISOString();
      changed = true;
    }
    if (changed) onChange();
  }, 250);

  reset();
  return {
    items: () => [...items.values()],
    shadowLog: () => shadowLog,
    act,
    reset,
    setSpeed: (s) => (rate = s),
    speed: () => rate,
  };
}
