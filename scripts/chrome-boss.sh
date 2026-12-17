#!/usr/bin/env bash
# Chrome riêng cho tự động hoá (chrome-devtools MCP nối vào bằng --browserUrl http://127.0.0.1:9333):
# profile riêng ~/.config/chrome-boss, chỉ nghe trên 127.0.0.1, nên không có popup "Allow remote debugging".
# Đã chạy rồi thì không làm gì. Bật lúc đăng nhập máy (~/.config/autostart/chrome-boss.desktop) và do server
# Phòng Support bật lại khi thấy cổng không trả lời.
PORT="${CHROME_BOSS_PORT:-9333}"
DIR="${CHROME_BOSS_DIR:-$HOME/.config/chrome-boss}"
if curl -sf -m 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null; then exit 0; fi
mkdir -p "$DIR"
nohup google-chrome --user-data-dir="$DIR" --remote-debugging-port="$PORT" --remote-debugging-address=127.0.0.1 \
  --no-first-run --no-default-browser-check --restore-last-session >/dev/null 2>&1 &
for _ in $(seq 1 20); do
  curl -sf -m 1 "http://127.0.0.1:${PORT}/json/version" >/dev/null && exit 0
  sleep 0.5
done
echo "Chrome riêng chưa mở được cổng ${PORT}" >&2
exit 1
