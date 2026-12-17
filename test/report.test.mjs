import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyReport } from '../lib/report.mjs';

const day = '2026-11-25';
const at = (h, m = 0) => new Date(2026, 10, 25, h, m).toISOString(); // local time on that day
const yesterday = new Date(2026, 10, 24, 10).toISOString();

test('báo cáo: what the app did, what you posted, what waits, CS replies, lessons, money of that day', () => {
  const items = [
    { key: 'K-1', title: 'Giá', app: 'Lock', state: 'done', startedAt: at(9), costUsd: 2.5, autoPost: { kind: 'comment', state: 'posted', firedAt: at(10, 5) },
      comment: { state: 'posted', at: at(10, 5) }, handoff: { status: { state: 'moved', from: 'Todo' }, log: { state: 'logged', minutes: 40 } } },
    { key: 'K-2', title: 'Nút', app: 'Solution', state: 'done', startedAt: at(11), costUsd: 3, autoPost: { kind: 'devhub', state: 'reverted', firedAt: at(11, 30), note: 'store thật chưa thấy hết lỗi' }, comment: { state: 'held' } },
    { key: 'K-3', title: 'Câu hỏi', app: 'Quote', state: 'review', startedAt: at(13), costUsd: 1, autoPost: { kind: 'comment', state: 'scheduled', at: at(14, 30) } },
    { key: 'K-4', title: 'Bug', app: 'Lock', state: 'review', startedAt: yesterday, costUsd: 9, autoPlan: { action: 'none', block: ['chưa tái hiện lỗi (không vào được store/admin)'] } },
    { key: 'K-5', title: 'Mật khẩu', app: 'Lock', state: 'review', startedAt: at(15), costUsd: 1, analysis: { needsAccess: { kind: 'storefront-password', store: 's.myshopify.com' } } },
    { key: 'K-6', title: 'Bạn đăng', app: 'Lock', state: 'review', startedAt: at(8), costUsd: 1, comment: { state: 'posted', at: at(9, 15) } },
    { key: 'K-7', title: 'Ngân sách', app: 'Lock', state: 'pending', note: 'Hôm nay app đã dùng hết $30' },
    { key: 'D-1', demo: true, state: 'review', startedAt: at(9), costUsd: 100 },
  ];
  const follow = {
    'K-8': { key: 'K-8', title: 'Đã giao', status: 'CS Review', after: [{ at: at(12), author: 'Lena', text: 'still not working', worry: true }] },
    'K-9': { key: 'K-9', title: 'Mở lại', status: 'Todo', after: [], reopened: { at: at(16) } },
    'K-10': { key: 'K-10', title: 'Lâu', status: 'CS Review', after: [], stale: 5, assignee: 'An' },
  };
  const lessons = [
    { state: 'approved', auto: true, approvedAt: at(10), text: 'bài A', fromTask: 'K-1', app: 'Lock' },
    { state: 'rejected', autoDropped: true, rejectedAt: at(11), text: 'bài B', autoCheck: { kind: 'duplicate' } },
    { state: 'proposed', text: 'bài C' },
  ];
  const r = dailyReport({ day, items, follow, lessons, shadow: { min: 15, board: [{ label: 'Câu hỏi', wouldDone: 3, rate: 1, verdict: 'data', topBlocks: [['độ chắc medium', 2]] }] }, budget: { dailyUsd: 30, spentUsd: 99 } });
  assert.deepEqual(r.counts, { analysed: 5, autoComments: 1, autoDevhub: 1, mine: 1, waiting: 4, cs: 2, spentUsd: 8.5, dailyUsd: 30, pendingLessons: 1 });
  const sec = Object.fromEntries(r.sections.map((s) => [s.id, s.rows]));
  assert.match(sec.did[0].text, /Tự đăng comment lúc 10:05 · Todo → CS Review, log 40 phút/);
  assert.match(sec.did[1].text, /đã tự khôi phục DevHub \(store thật chưa thấy hết lỗi\), comment chưa đăng/);
  assert.equal(sec.did[1].level, 'bad');
  assert.match(sec.mine[0].text, /Bạn duyệt và đăng comment lúc 09:15/);
  assert.deepEqual(sec.waiting.map((x) => x.key), ['K-3', 'K-4', 'K-5', 'K-7'], 'waiting whatever day it started; demo left out');
  assert.match(sec.waiting[0].text, /Sẽ tự đăng comment lúc 14:30/);
  assert.match(sec.waiting[1].text, /chưa tái hiện lỗi/);
  assert.match(sec.waiting[2].text, /password storefront \(s\.myshopify\.com\)/);
  assert.match(sec.cs[0].text, /Lena: still not working ⚠/);
  assert.match(sec.cs[1].text, /mở lại/);
  assert.match(sec.stale[0].text, /5 ngày không ai động tới · đang giữ: An/);
  assert.deepEqual(sec.lessons.map((x) => x.text.split(':')[0]), ['Tự duyệt', 'Tự loại (trùng)']);
  assert.match(sec.shadow[0].text, /Câu hỏi: 3\/15 task có kết quả · đúng 100% · hay chờ vì: độ chắc medium/);
  assert.match(r.md, /^# Báo cáo cuối ngày 2026-11-25/);
  assert.match(r.md, /\[K-1\]\(https:\/\/boss\.bss-b2b\.solutions\/tasks\/K-1\)/);
});

test('báo cáo: a quiet day says so in each section', () => {
  const r = dailyReport({ day, items: [], follow: {}, lessons: [] });
  assert.equal(r.counts.analysed, 0);
  for (const s of r.sections) assert.equal(s.rows.length, 0);
  assert.match(r.md, /_Hôm nay app chưa tự đăng/);
});
