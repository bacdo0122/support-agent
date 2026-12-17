// Quy trình theo loại lỗi (30/11/2026): the approved lessons and the team's resolved cases, grouped by SYMPTOM into
// checklists. The receptionist picks the one that fits a task; the specialist gets all of it (ordered checks, causes by
// how often, fixes used, when to hand over) and says which checks it did; the reviewer looks for skipped checks.
// data/playbooks.json: [{id, app, title, symptoms, checks:[{n, check, how}], causes:[{cause, signs, fix}], escalate:[],
//   lessons:[lesson id], cases:[task key], state: proposed|approved|rejected, createdAt, approvedAt}]
// Read fresh every time (small file); written by the server (approve/reject) and by scripts/playbooks.mjs (drafts).
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';

const FILE = 'playbooks.json';

export function createPlaybooks({ dir, now = () => new Date().toISOString() }) {
  const path = join(dir, FILE);
  const load = async () => {
    try {
      const x = JSON.parse(await readFile(path, 'utf8'));
      return Array.isArray(x) ? x : [];
    } catch {
      return [];
    }
  };
  const save = async (list) => {
    const tmp = `${path}.tmp`;
    await writeFile(tmp, JSON.stringify(list, null, 1));
    await rename(tmp, path);
  };
  return {
    path,
    load,
    async approved(app = null) {
      return (await load()).filter((p) => p.state === 'approved' && (!app || p.app === app || p.app === 'Chung'));
    },
    // drafts from the builder: new ids added as proposed; an id you already decided on is left alone
    async addDrafts(drafts) {
      const list = await load();
      let added = 0;
      for (const d of drafts) {
        const i = list.findIndex((p) => p.id === d.id);
        if (i >= 0 && list[i].state !== 'proposed') continue;
        const p = { ...d, state: 'proposed', createdAt: now() };
        if (i >= 0) list[i] = p;
        else list.push(p);
        added++;
      }
      await save(list);
      return { added, total: list.length };
    },
    async act(id, action, patch = null) {
      const list = await load();
      const p = list.find((x) => x.id === id);
      if (!p) throw Object.assign(new Error('Không có quy trình này'), { status: 404 });
      if (action === 'approve') Object.assign(p, patch && typeof patch === 'object' ? clean(patch) : {}, { state: 'approved', approvedAt: now() });
      else if (action === 'reject') p.state = 'rejected';
      else if (action === 'restore') p.state = 'proposed';
      else if (action === 'delete') list.splice(list.indexOf(p), 1);
      else throw Object.assign(new Error('Thao tác không hợp lệ'), { status: 400 });
      await save(list);
      return p;
    },
  };
}

// only the fields you may edit from the page
function clean(x) {
  const out = {};
  for (const k of ['title', 'symptoms']) if (typeof x[k] === 'string') out[k] = x[k].slice(0, 2000);
  for (const k of ['checks', 'causes', 'escalate']) if (Array.isArray(x[k])) out[k] = x[k].slice(0, 30);
  return out;
}

// For the receptionist: one line per approved playbook
export function playbookMenu(list) {
  if (!list?.length) return '';
  return `\n\n## Quy trình theo loại lỗi (chọn tối đa 2 cái khớp TRIỆU CHỨNG của task, không khớp thì để trống)\n${list.map((p) => `- ${p.id} [${p.app}]: ${p.title} — ${String(p.symptoms ?? '').slice(0, 220)}`).join('\n')}`;
}

// For the specialist and the reviewer: the whole playbook(s)
export function playbookText(list, { exclude = [] } = {}) {
  if (!list?.length) return '';
  const one = (p) => [
    `### ${p.title} (${p.id}, ${p.app})`,
    `Triệu chứng: ${p.symptoms ?? ''}`,
    'Các bước kiểm (theo thứ tự):',
    ...(p.checks ?? []).map((c, i) => `  ${c.n ?? i + 1}. ${c.check}${c.how ? ` — cách kiểm: ${c.how}` : ''}`),
    'Nguyên nhân hay gặp (thường gặp trước):',
    ...(p.causes ?? []).map((c) => `  - ${c.cause}${c.signs ? ` · dấu hiệu: ${c.signs}` : ''}${c.fix ? ` · xử lý: ${c.fix}` : ''}`),
    ...((p.escalate ?? []).length ? ['Chuyển người khi:', ...p.escalate.map((e) => `  - ${e}`)] : []),
    ...((p.cases ?? []).filter((k) => !exclude.includes(k)).length ? [`Tiền lệ: ${p.cases.filter((k) => !exclude.includes(k)).slice(0, 8).join(', ')}`] : []),
  ].join('\n');
  return `\n\n## Quy trình theo loại lỗi (Lễ tân chọn; làm ĐỦ các bước kiểm theo thứ tự)\n${list.map(one).join('\n\n')}\n${PLAYBOOK_RULES}`;
}

export const PLAYBOOK_RULES = `- Quy trình là DANH SÁCH KIỂM, không phải kết luận: làm lần lượt từng bước (bước không áp cho task này thì ghi "n/a" kèm lý do), kết luận theo bằng chứng. Task không khớp quy trình thì ghi fits=false và làm như bình thường.
- Trong khối JSON cuối thêm: "playbook":{"id":"…","fits":true|false,"why":"vì sao khớp/không","steps":[{"n":1,"done":true|false|"n/a","result":"thấy gì / vì sao bỏ"}]}.`;

export const PLAYBOOK_REVIEW = `- Có "Quy trình theo loại lỗi": đối chiếu analysis.playbook.steps với các bước kiểm. Bước bị bỏ (done=false hoặc thiếu) mà có thể đổi kết luận → thêm claim "Đã kiểm đủ các bước quy trình <id>" verdict "unsure" (fix: bước nào cần làm), hoặc tự làm bước đó nếu làm được trong phạm vi chỉ đọc. Bước bỏ có lý do hợp lý hoặc không ảnh hưởng kết luận thì bỏ qua.`;
