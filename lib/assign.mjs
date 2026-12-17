// "Assign cho tôi": gives a BOSS task to you (BOSS_USER_ID), changing only its assignee, with the app's BOSS token.

const ID = /^[0-9a-f]{24}$/;
const KEY = /^[A-Z0-9]+-\d+$/;

export function createAssigner({ client, userId }) {
  const busy = new Set();
  const enabled = ID.test(userId ?? '');

  async function assign(key) {
    if (!enabled) throw Object.assign(new Error('Chưa đặt BOSS_USER_ID trong .env'), { status: 400 });
    if (!KEY.test(key)) throw Object.assign(new Error('Mã task không hợp lệ'), { status: 400 });
    if (busy.has(key)) throw Object.assign(new Error('Đang assign task này'), { status: 409 });
    if (!client) throw Object.assign(new Error('Chưa có BOSS_TOKEN'), { status: 400 });
    busy.add(key);
    try {
      await client.callTool('update_task', { task: key, assignee_id: userId });
      return { state: 'assigned', via: 'token' };
    } catch (err) {
      throw Object.assign(new Error(err.message), { status: 502 });
    } finally {
      busy.delete(key);
    }
  }

  return { enabled, assign };
}
