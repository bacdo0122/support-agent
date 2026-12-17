// English for everything the office view shows. The rest of the app stays Vietnamese, so text that comes from the
// server (tool actions, handoff notes, role names) is translated here, right before the office draws it.

const ROLES = [
  [/Thư ký hồ sơ/g, 'Records Clerk'],
  [/Lễ tân/g, 'Receptionist'],
  [/Thủ thư/g, 'Librarian'],
  [/Kiểm định lần 2/g, 'Reviewer (2nd pass)'],
  [/Kiểm định/g, 'Reviewer'],
  [/Biên tập/g, 'Editor'],
  [/Giám đốc/g, 'Director'],
  [/Trưởng phòng/g, 'Manager'],
  [/Chuyên gia (Solution|Quote|Lock)(?: \((làm lại|cập nhật)\))?/g, (_, app, extra) => `${app} Specialist${extra ? (extra === 'làm lại' ? ' (redo)' : ' (update)') : ''}`],
  [/Chuyên gia/g, 'Specialist'],
];

const PHRASES = [
  // tool actions (lib/sessions.mjs describeTool)
  [/^(↳ )?Chạy lệnh:/, '$1Run:'],
  [/^(↳ )?Đọc /, '$1Read '],
  [/^(↳ )?Sửa /, '$1Edit '],
  [/^(↳ )?Tìm:/, '$1Search:'],
  [/^(↳ )?Mở web:/, '$1Open:'],
  [/^(↳ )?Tra web:/, '$1Web search:'],
  [/^(↳ )?Gọi trợ lý/, '$1Subagent'],
  [/^(↳ )?Dùng skill/, '$1Skill'],
  [/^Công cụ$/, 'Tool'],
  // handoff notes (lib/office.mjs, public/demo.js)
  [/không đọc được task, chuyên gia tự đọc/g, 'task not readable, the specialist reads it'],
  [/không có ứng viên/g, 'no candidates'],
  [/không có phân tích/g, 'no analysis'],
  [/không ra được JSON/g, 'no JSON'],
  [/viết lại 1 lần cho đúng template/g, 'rewritten once to fit the template'],
  [/đúng template/g, 'template OK'],
  [/chưa đạt/g, 'not OK'],
  [/giữ bản của chuyên gia/g, "kept the specialist's draft"],
  [/khẳng định đúng/g, 'claims OK'],
  [/tin Crisp/g, 'Crisp messages'],
  [/tiền lệ/g, 'precedents'],
  [/bài học/g, 'lessons'],
  [/tin cậy/g, 'confidence'],
  [/liên app/g, 'cross-app'],
  [/thông tin/g, 'info'],
  [/thiếu/g, 'missing'],
  [/trả lời/g, 'answer'],
  [/cập nhật/g, 'updated'],
  [/làm lại/g, 'redo'],
  [/hỏi/g, 'asked'],
  [/sửa/g, 'fixed'],
  [/(\d+) ảnh/g, '$1 images'],
  [/→ trả hồ sơ/g, '→ sent back'],
  [/xong/g, 'done'],
  // job texts and states (public/app.js)
  [/cần bạn cho phép/g, 'needs your permission'],
  [/chờ bạn cho phép/g, 'waiting for your permission'],
  [/duyệt phân tích/g, 'approve analysis'],
  [/duyệt solution/g, 'approve solution'],
  [/^lỗi:/, 'error:'],
];

export function en(text) {
  let s = String(text ?? '');
  for (const [re, to] of [...ROLES, ...PHRASES]) s = s.replace(re, to);
  return s;
}
