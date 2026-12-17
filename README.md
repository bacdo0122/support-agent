# Phòng Support (support-office)

Dashboard chạy local: hàng đợi Help Desk BOSS của 3 app (Solution / Quote / Lock), worklog của bạn, và các phiên Claude Code đang chạy (nhận qua hooks, đẩy lên trình duyệt bằng SSE).

Không cần cài thư viện: Node ≥ 22.

## Chạy

```bash
cp .env.example .env      # điền BOSS_TOKEN
npm start                 # http://127.0.0.1:4317
npm test
```

`BOSS_TOKEN` là personal access token của BOSS MCP (`https://boss.bss-b2b.solutions/mcp`), cần quyền `mcp:task:search` và `mcp:task:worklog:read`. Không có token thì app vẫn chạy, chỉ thiếu phần BOSS.

## Cách hoạt động

- `lib/boss.mjs`: MCP client tối giản (Streamable HTTP): `initialize` một lần, sau đó `tools/call`; tự đi theo `nextCursor`.
- `lib/poller.mjs`: mỗi `BOSS_POLL_SECONDS` gọi `search_tasks` cho các task **Todo** (trạng thái khác không hiển thị; đổi trong `QUEUE_STATUSES`) và `search_worklogs` của bạn; so với lần trước để báo task Todo mới, lên Urgent, hoặc không còn ở Todo. Lần trước lưu ở `data/state.json`.
- `lib/sessions.mjs`: nhận JSON của hook Claude Code ở `POST /hooks`, giữ trạng thái từng phiên (đang làm / chờ duyệt / đang nghỉ / đã đóng), bắt mã `SBCB2BBS-xxxx` từ prompt hoặc từ lời gọi tool BOSS.
- `GET /events`: SSE (`snapshot`, `boss`, `session`, `feed`). `GET /api/state`: JSON. `POST /api/poll`: tải BOSS ngay.

## Hàng đợi duyệt (task Todo mới giao cho bạn → phân tích → duyệt solution)

Mặc định (`AUTO_ANALYZE=1`) bước 1–2 tự chạy, không cần bạn duyệt: task mới vào hàng đợi là phân tích ngay, **không** đổi status trên BOSS (task vẫn ở Todo). Từ 27/11/2026 bấm Duyệt cũng không đổi status: phân tích không bao giờ chuyển Todo → In Progress, bạn tự chuyển khi cần. Bật/tắt ngay trên trang bằng nút **Tự động phân tích** ở thanh trên cùng (lưu ở `data/settings.json`, giữ qua lần khởi động lại; `AUTO_ANALYZE=0` chỉ là giá trị mặc định khi chưa từng bấm). Tắt thì task mới vẫn vào hàng đợi nhưng nằm ở "chờ duyệt phân tích" cho tới khi bạn bấm Duyệt. Bước 3 (comment, DevHub) luôn cần bạn duyệt.

**Giới hạn mỗi ngày** (`dailyBudgetUsd` trong `data/settings.json`, mặc định `DAILY_BUDGET_USD=30`): task tự chạy lần lượt từng task, task Urgent/High và sắp hết hạn trước. Khi các lần chạy Claude của app bắt đầu trong ngày (mọi task, cả chat) đã tốn tới mức này, task mới nằm ở "chờ duyệt" kèm ghi chú và tự chạy sang ngày hôm sau; bạn bấm Duyệt thì vẫn chạy ngay. Nút trên cùng hiện "Tự động phân tích: Bật · $đã dùng/$giới hạn". Số $ là con số Claude Code báo; khi dùng gói Claude, giới hạn thật là quota 5 giờ dùng chung với CLI.

1. `lib/poller.mjs` thấy task **mới giao cho bạn ở trạng thái Todo** (hoặc vừa quay lại Todo) → `lib/pipeline.mjs` đưa vào panel "Hàng đợi duyệt" ở trạng thái *chờ bạn duyệt phân tích*. Chưa chạy gì. Task Todo có từ trước: bấm "Đưa vào hàng đợi" ở bảng "Giao cho tôi".
2. Bấm **Duyệt** → task vào hàng phân tích, status trên BOSS giữ nguyên (Todo vẫn là Todo). Server **đọc sẵn** task, comment (kèm file đính kèm) và đoạn Crisp quanh ngày tạo task (lùi tối đa 21 ngày trước đó), đổi HTML thành chữ thường (giữ link, code, ảnh), tải mọi ảnh vào `boss-autofix-logs/img/<ID>/`, rồi đưa tất cả vào prompt để Claude không mất các lượt đầu đọc lại (Claude vẫn tự đọc thêm phần bị cắt hoặc task tiền lệ). Luật của app chỉ gửi phần hợp với loại task (luật cài module chỉ cho task install). Phiên phân tích chỉ nạp các tool cần dùng (`--tools`). Các bước máy móc qua Claude (ghi/bật DevHub) chạy **Sonnet**; phân tích, hỏi lại và kiểm chứng vẫn chạy model mặc định (`CLAUDE_MODEL`, Opus). Sau đó chạy `claude -p "/analyze-boss-task <ID>"` với **`--permission-mode auto`, giống khi chạy trong CLI**: được dùng Bash (git fetch/log/show để đọc `origin/master`, ls, cat, curl), Grep/Read, subagent, WebFetch, `devhub_read`, chrome-devtools; hook `boss-browser-guard` vẫn giữ store khách chỉ đọc. Chỉ cấm những việc phải chờ bạn duyệt: comment, ghi DevHub, đổi task, sửa file, git commit/push, gõ/điền trên trình duyệt. Mỗi lần một task. Kết quả (tóm tắt, nguyên nhân, solution, bản nháp comment, code DevHub nếu có) hiện trong thẻ task, kèm **báo cáo đầy đủ của skill (mở sẵn)**, số ảnh đã tải và danh sách thao tác bị chặn (nếu có, kết quả có thể thiếu bằng chứng).
   Trong lúc phân tích, Claude tự kiểm tra bằng **Chrome của bạn qua chrome-devtools**, chỉ đọc. Mỗi việc mở một tab riêng và đóng khi xong:
   - Task liên quan order/checkout/giá/thuế/shipping/email/quote/API lỗi: tra **Sentry tự host** (`sentry.bss-b2b.solutions`, GET API rồi đọc snapshot). Chrome phải đăng nhập SSO Sentry sẵn.
   - Lỗi hiển thị/hành vi trên storefront: mở **store khách** và xem console, network, snapshot, screenshot.
   - Không click, không fill, không `evaluate_script`. Store có mật khẩu hoặc cần đăng nhập thì ghi là không kiểm tra được.
   - File lưu ở `boss-autofix-logs/{img,sentry,store}/<TASK-ID>/`; server tạo sẵn thư mục trước mỗi lần chạy.
   - Kết quả hiện ở mục "Đã kiểm tra" trong thẻ.
   **Task hỏi cách dùng:**
   - Phân tích tách **từng câu hỏi**. Mỗi câu được trả lời thẳng: câu đầu là kết luận, kèm căn cứ (code `file:line`, knowledge, task đã Resolved, hoặc store/admin chỉ đọc). Không có căn cứ thì ghi "chưa chắc", không đoán.
   - Sau đó một **phiên Claude mới, độc lập** (chỉ đọc) tự đọc lại task. Phiên này tìm câu bị sót hoặc hiểu sai, rồi tự mở căn cứ để kiểm từng câu trả lời: đúng / sửa / chưa chắc.
   - Câu trả lời đã sửa và comment viết lại thay cho bản nháp. Comment theo mẫu: Tóm tắt / Câu hỏi n / Trả lời / Hướng dẫn gửi khách (EN) / Nguồn.
   - Thẻ hiện từng câu với nhãn ✓ / ✎ / ?. Kiểm chứng lỗi thì giữ bản đầu và ghi rõ.
   Kết quả chưa đúng ý: gõ câu hỏi vào ô **"Hỏi lại Claude về kết quả này"** trong thẻ (Ctrl+Enter để gửi). Câu hỏi được gửi vào **cùng phiên phân tích** (`claude -p --resume <session>`, vẫn chỉ đọc), nên Claude có đủ ngữ cảnh lần đầu. Nếu kết luận thay đổi, Claude trả về khối JSON mới. Thẻ tự cập nhật tóm tắt, nguyên nhân, solution, bản nháp comment và code DevHub, chỉ với phần chưa gửi/ghi. Nếu không đổi thì chỉ trả lời. Mỗi lần một câu, có nút Dừng. Câu hỏi và câu trả lời lưu trong thẻ.
3. Duyệt lần hai, từng việc riêng:
   - **Duyệt & comment lên task**: gửi đúng nội dung trong ô (bạn sửa được) dưới dạng HTML theo template Root Cause / Solution / Result / Technical Details. Gửi bằng `BOSS_TOKEN`.
   - Nếu phân tích có đề xuất code DevHub, nút **Duyệt** đổi thành "Duyệt: comment lên task + thêm code DevHub". Bấm nút đó thì vừa comment, vừa **tự thêm code vào DevHub**. Muốn thêm code mà không comment thì bấm "Chỉ thêm code DevHub".
     - Code lấy từ ô code, bạn sửa được trước khi duyệt.
     - **Giữ nguyên code DevHub đang có**, chỉ nối thêm một block mới ở cuối.
     - Block mới do server tạo: mọi dòng đều comment, có nhãn `// [<ID>] autofix-boss <ngày> START — CHỜ XÁC NHẬN … // [<ID>] END`. Bật code vẫn bằng `/autofix-boss confirm <ID>`.
     - Việc ghi do một phiên Claude làm qua MCP `boss` (token của app; `devhub_read` / `devhub_write`, `support_key="js"`). Profile chỉ có 2 tool đó.
     - Trước khi lưu, Claude ghi lại version DevHub hiện tại. Sau khi lưu, Claude đọc lại và kiểm tra code cũ còn nguyên, block mới đã có. Không xác nhận được thì thẻ báo "Cần kiểm tra lại DevHub", kèm version để restore.
     - Không ghi khi:
       - App không nằm trong `DEVHUB_APPS` (mặc định `Lock`).
       - Phân tích không có domain `.myshopify.com`.
       - DevHub đã có block của task.
       - Store Lock là **bản cũ**: HTML storefront có `bss-ltap-hide-price`. Với shop bản cũ, lưu DevHub làm app ghi snippet vào theme khách.
       - Không mở được storefront hoặc store có mật khẩu.
     - Solution: theo code `monorepo` (`support.service.ts` → `storefront-sync.service.ts`), khi lưu thì app chỉ ghi DB và app metafield, không ghi theme. Muốn bật thì đặt `DEVHUB_APPS=Lock,Solution`. Quote chưa có DevHub.
   - **Task cài module vào theme** (Install CP/PL/VP… vào draft theme): phân tích làm theo cách team đã làm ở các task Resolved (5575, 5558, 4919, 4710). Claude lấy ID theme đích (link preview, Crisp, admin chỉ đọc), mở theme đó bằng `?preview_theme_id=`, đọc `themeConfig.ts` trong monorepo, dò selector thật trên từng trang (collection, sản phẩm, search, quick view, mini cart, cart) rồi soạn code DevHub dùng `window.bssB2BHooks.filters['custom:config_theme/installation']`, **chỉ chạy khi `Shopify.theme.id` là theme đích** (live theme không bị ảnh hưởng). App không tự bật app embed hay sửa Liquid (đó là sửa theme): việc nào cần thì ghi thành hướng dẫn cho khách/CS trong comment. Thử fix chạy trên trang sản phẩm của theme đích (`?preview_theme_id=`), sau đó duyệt/ghi/bật như mọi code DevHub khác. `.env` hiện đặt `DEVHUB_APPS=Lock,Solution`.
   - **Thử fix trước khi bật** (`lib/trial.mjs`): khi phân tích đề xuất code DevHub kèm `devhub.test` (gồm `path`, `check` = biểu thức JS trả `true` khi hết lỗi, và `ready` tuỳ chọn), server tự chạy thử ngay sau khi phân tích xong.
     - Thử bằng **Chrome headless riêng**, profile trống, khách vãng lai. Mọi request khác GET/HEAD/OPTIONS đều bị chặn, nên trang và code không ghi được gì lên store.
     - Lần 1 là trang như khách thấy: `check` phải ra `false`, tức là tái hiện được lỗi.
     - Lần 2 là cùng trang có code đề xuất: `check` phải ra `true` và không có lỗi console mới. Với **B2B Solution**, code được chèn vào `<script id="bss-b2b-customize">` ngay trong HTML (bản trang chỉ ở máy), đúng chỗ app embed in code DevHub, trước khi app khởi tạo; nhờ vậy thử được cả code cài đặt (hook `custom:config_theme/installation`). Trang không có script đó nghĩa là app embed chưa bật trên theme → "không có kết quả". App khác: chạy code sau khi trang tải xong.
     - Thẻ hiện ảnh trước và sau, cùng kết luận: ĐẠT / chưa đạt / không tái hiện được / không có kết quả (vd store có mật khẩu).
     - Trang, biểu thức kiểm tra và code sửa được ngay trong thẻ, rồi bấm "Thử lại". Đường dẫn chỉ nhận path trên đúng domain của store.
     - Nếu code bị sửa trước khi vào DevHub, server tự thử lại với đúng code trong DevHub.
     - Ảnh lưu ở `boss-autofix-logs/store/<ID>/`.
   - **Bật code trên store**, sau khi block đã nằm trong DevHub:
     - Bấm nút này nghĩa là bạn xác nhận, giống `/autofix-boss confirm`.
     - Claude bỏ comment **đúng block của task**, đổi nhãn thành `ĐÃ XÁC NHẬN <ngày>`. Phần còn lại của DevHub giữ nguyên, có kiểm tra độ dài sau khi lưu.
     - Sau đó server mở store thật (không chạy code gì) tối đa 3 lần, cách nhau 20 / 30 / 60 giây vì có cache:
       - Hết lỗi, không có lỗi console mới: báo "Code đang chạy trên store".
       - Có lỗi console mới: **tự comment lại block** (theo autofix-boss 3B-xác nhận bước 3).
       - Vẫn chưa thấy hết lỗi: để nguyên code và báo bạn xem lại.
     - Nút chỉ hiện "Bật code trên store" khi lần thử **ĐẠT với đúng code trong DevHub**. Trường hợp khác phải bấm hai lần "Bật dù chưa thử đạt".
4. "Xong" hoặc "Bỏ qua" để ẩn thẻ. Trạng thái lưu ở `data/pipeline.json`; việc đang chạy khi server tắt sẽ hiện là lỗi để chạy lại, không coi là xong.

### Học từ task (`lib/learn.mjs`)

1. **Phản hồi:**
   - Khi bấm Xong hoặc Bỏ qua, app ghi lại task. Nút Bỏ qua hỏi thêm lý do: sai nguyên nhân/solution, đã xử lý ở chỗ khác, không cần xử lý, khác.
   - App đọc comment đầu tiên **của bạn** trên BOSS (`read_task_comments`, cờ `isMine`) và so với bản nháp: giữ nguyên / sửa một phần / viết lại. Chỉ tính khi comment được đăng **từ thẻ duyệt của app**; bạn tự viết ở chỗ khác (CLI, BOSS) thì ghi là *tự viết ngoài app*, task không có bản nháp thì *app không có bản nháp*. Hai loại này không tính là app sai.
   - Trong 7 ngày sau đó, cứ 30 phút app đọc lại comment, vì bạn có thể comment muộn hoặc CS trả lời thêm. Task quay lại Todo thì đánh dấu "bị mở lại".
   - Dữ liệu lưu ở `data/feedback.json`.
2. **Bài học:**
   - Một lượt Claude Sonnet chạy khi có dấu hiệu phân tích chưa tốt: bạn sửa hoặc viết lại bản nháp, bỏ qua vì sai, phải hỏi lại trong chat, kiểm chứng phải sửa câu trả lời, thử fix hoặc bật code không đạt, hoặc task bị mở lại.
   - Lượt này không dùng tool nào, mất khoảng $0.03 và rút ra 0–3 bài học ngắn.
   - Bài học nằm ở `data/lessons.json`, **chờ bạn duyệt** trong panel "Học từ task". Bạn sửa được nội dung trước khi duyệt.
   - Chỉ bài học đã duyệt mới được thêm vào prompt phân tích, của đúng app hoặc mục "Chung".
3. **Kho case:**
   - Mỗi task có comment của bạn thành một case trong `data/cases.json`: triệu chứng và câu trả lời bạn đã đăng.
   - Nguyên nhân do app phân tích chỉ được giữ trong case khi bạn không viết lại bản nháp.
   - Khi phân tích, app đưa vào prompt tối đa 5 case giống nhất (cùng app, trùng từ khoá), kèm đường dẫn file để Grep thêm.

Lần đầu chạy, app học luôn từ các task cũ đã xong hoặc đã bỏ qua trong hàng đợi (backfill). `LESSON_MODEL` mặc định là `sonnet`.

Các thao tác này chỉ nhận từ trang mở ở `http://127.0.0.1:4317` hoặc `localhost` trên chính máy đó (kiểm tra `Origin`, JSON, không qua proxy), nên trang web khác hay máy qua Tailscale không bấm hộ được.

Biến `.env`: `PIPELINE=0` để tắt, `CLAUDE_BIN`, `CLAUDE_CWD` (mặc định thư mục cha của app, tức `BSS`), `CLAUDE_MODEL` (mặc định `opus`), `ANALYZE_TIMEOUT_MIN` (mặc định 30).

### Kho tiền lệ của team (`lib/teamcases.mjs`)

- Server đồng bộ các task **Resolved của cả team** (180 ngày, sau đó mỗi 6 giờ chỉ lấy task mới hoặc vừa đổi): triệu chứng (description đã bỏ dòng mẫu) và câu trả lời của TS (comment có Root Cause / Solution… của người `-TS`/`-DEV`, giữ nguyên code). Lưu ở `data/team-cases.json` và `data/team-cases.jsonl` (mỗi dòng một task, để Claude Grep).
- Mỗi lần phân tích, 5 task giống nhất (BM25 theo title + triệu chứng, ưu tiên cùng app) được đưa sẵn vào prompt, kèm câu trả lời TS (tối đa 1.800 ký tự mỗi task). Claude vẫn phải kiểm chứng có cùng nguyên nhân trước khi dùng.
- Cùng với đó: các bài học đã duyệt **liên quan nhất** tới task (không còn là 20 bài mới nhất), và 2 comment **thật của bạn** cùng app/loại task làm mẫu giọng văn, độ dài cho bản nháp comment.

### Chấm mù độ chuẩn (`lib/evaluate.mjs`, `scripts/eval.mjs`)

```
node --env-file=.env scripts/eval.mjs --n 12            # 12 task bạn đã trả lời, chia đều theo loại
node --env-file=.env scripts/eval.mjs --n 8 --team 6    # thêm 6 task gần nhất của team
node --env-file=.env scripts/eval.mjs --keys SBCB2BBS-5570,SBCB2BBS-5583
node --env-file=.env scripts/eval.mjs --dry             # chỉ xem sẽ chấm task nào
```

- Phân tích lại task đã Resolved **như task mới**: chỉ có comment, tin Crisp, ảnh trước lúc có câu trả lời; task đó và tiền lệ Resolved sau mốc đó bị loại khỏi kho; hook `scripts/eval-guard.mjs` chặn mọi lần đọc lại chính task, Crisp của task, DevHub, file kho/nhật ký của app.
- Một phiên Claude khác chấm theo ý (không theo câu chữ) so với comment thật: nguyên nhân, cách xử lý, từng câu hỏi, chi tiết bịa, ý bỏ sót, kết luận **duyệt được / sửa nhẹ / sai**, điểm 0–10.
- In bảng theo loại task, gồm số ca "sai mà tự tin cao" (thứ sẽ lọt qua nếu tự duyệt theo độ tự tin). Kết quả lưu `data/eval/<run>.json`. Chỉ đọc: không ghi BOSS, DevHub hay store. Lưu ý: code đọc là `origin/master` hiện tại, có thể đã có fix của chính task đó.

## Phòng ban: mỗi task qua nhiều nhân viên (lib/office.mjs)

Mặc định (`OFFICE=1`) phân tích một task không còn là một phiên Claude duy nhất mà là các vai nối tiếp, mỗi vai một phiên riêng, model và quyền riêng, cùng làm trên một **hồ sơ** `data/cases/<TASK-ID>/`:

| Vai | Model | Làm gì | Ghi vào hồ sơ |
|---|---|---|---|
| Thư ký hồ sơ | code | Task, comment, Crisp, ảnh server đã đọc sẵn | `task.md` |
| Lễ tân | Haiku, không tool | Phân loại, liên app, thông tin thiếu | `intake.json` |
| Thủ thư | Sonnet, không tool | Chọn tiền lệ (≤5 trong 12 ứng viên) và bài học (≤12 trong 40) thật sự khớp, nêu giả thuyết cần kiểm trước | `precedents.md` |
| Chuyên gia <app> | Opus | `/analyze-boss-task` + **gói kiến thức của đúng app** (`knowledge/apps/<App>.md`) + bản đồ tính năng | `report.md`, `analysis.json` |
| Kiểm định | Opus | Tự kiểm từng khẳng định (nguyên nhân, cơ chế, tên setting, câu trả lời, code DevHub) bằng nguồn tự mở; sửa hoặc đánh "chưa chắc / sai" | `review.json` |
| Biên tập | Sonnet, không tool | Viết comment 4 mục từ kết luận đã kiểm định, theo giọng các comment bạn đã đăng; sai template thì viết lại 1 lần. Vẫn sai thì app tự xếp từng dòng của comment chuyên gia vào 4 mục, không đổi chữ (`fitCommentTemplate`, thẻ task báo "app đã tự xếp lại"); áp cả khi chat sửa comment | `comment.md` |

- Bàn giao giữa các vai: `messages.jsonl`; việc tự quyết khi một vai lỗi (Thủ thư lỗi → dùng tiền lệ theo từ khoá; Kiểm định lỗi → hạ tin cậy tối đa medium; Biên tập không đạt → giữ comment của chuyên gia): `decisions.jsonl`. Kết luận cuối: `analysis.final.json`.
- Kiểm định thay cho bước kiểm chứng câu hỏi cũ và áp cho mọi loại task; "sai" thì tin cậy về low.
- Thẻ task có khối **Phòng ban xử lý**: từng vai, model, trạng thái, thời gian, chi phí, các khẳng định kiểm định chưa xác nhận.
- Không vai nào ghi ra ngoài: comment, DevHub, status vẫn chờ bạn duyệt như trước. `OFFICE=0` để quay về một phiên.
- Chấm mù dùng cùng luồng; `--office 0` chấm luồng cũ để so sánh, `--app Solution` chỉ lấy task của một app.

## Hooks

Đã khai báo trong `~/.claude/settings.json` cho SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, SubagentStop, SessionEnd:

```bash
curl -s -m 1 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:4317/hooks 2>/dev/null || true
```

Hook chạy `async`, nên khi server tắt thì Claude Code không bị chậm hay báo lỗi. Muốn tắt: xoá khối `hooks` trong file đó hoặc dùng `/hooks`.

Server chỉ nghe trên `127.0.0.1` vì sự kiện hook chứa lệnh và đường dẫn file.

Cài hooks trên máy khác: `node scripts/install-hooks.mjs` (chạy lại nhiều lần vẫn an toàn, có backup `settings.json.bak`; gỡ bằng `--remove`).

## Văn phòng isometric

Tab "Văn phòng" (`public/office.js`, canvas, không dùng thư viện): mỗi phiên Claude Code là một người ngồi ở phòng của app (lấy theo task hoặc theo tên thư mục), phiên đang chờ bạn có bong bóng "! Chờ duyệt", phiên xong lượt ra phòng nghỉ, trợ lý (subagent) đứng cạnh bàn. Task BOSS ở trạng thái Todo là khách xếp hàng trước quầy mỗi phòng (áo đỏ = Urgent). Bấm vào một người để xem chi tiết; nút "Toàn màn hình" để treo trên màn hình phụ.

Mỗi task trong "Hàng đợi duyệt" là một agent: đi vào từ cửa cuối hành lang, tới ngồi ở phòng của app task đó (không rõ app thì phòng chung), làm việc khi đang chuyển status / phân tích / gửi comment / ghi DevHub, giơ bong bóng "Chờ duyệt" khi cần bạn (duyệt solution, lỗi), và đi ra cửa khi task được bấm Xong hoặc Bỏ qua. Bấm vào agent → "Xem trong hàng đợi".

Toà nhà còn có phòng giám đốc: giám đốc là bạn, nhãn trên đầu cho biết có bao nhiêu phiên đang chờ bạn duyệt. Khu phố xung quanh (`public/city.js`) gồm 4 con đường với ngã tư, đèn giao thông, vạch qua đường, các toà nhà, dãy cửa hàng, bãi đỗ xe, công viên có hồ và đài phun nước, xe cộ (buýt, ô tô, taxi, xe tải, van, cảnh sát, cấp cứu, xe máy, xe đạp) và người đi bộ. Đèn giao thông chạy theo chu kỳ 14 giây ở mỗi ngã tư (hướng dọc xanh thì hướng ngang đỏ, có vàng ở giữa); xe dừng trước vạch khi đèn đỏ (và khi vàng nếu còn kịp phanh), xếp hàng sau xe trước, rồi tăng tốc khi xanh (`signal()` và `drive()` trong `public/city.js`). Khung mặc định ôm sát toà nhà văn phòng (khu phố hiện ở mép, thu nhỏ hoặc kéo để xem) và cao tới gần hết màn hình. Thu nhỏ dưới 65% thì chỉ còn nhãn của phiên chờ duyệt và giám đốc.

### Trao đổi giữa các vai, ngân sách, "Cần bạn quyết"

- **Lễ tân** (Haiku, không tool) đọc hồ sơ trước Thủ thư: loại task, app liên quan, task có liên app không, thông tin còn thiếu (`intake.json`). Chuyên gia nhận phân loại này làm gợi ý.
- **Hỏi chéo**: chuyên gia ghi `askOtherApp` (tối đa 2 câu) khi cần biết chắc về app khác → chuyên gia app đó (gói kiến thức của app đó, chỉ đọc) trả lời → chuyên gia chính cập nhật kết luận **trong cùng phiên** (`consults.json`).
- **Kiểm định trả hồ sơ**: kết luận bị đánh "sai" → chuyên gia làm lại 1 lần trong cùng phiên với các điểm kiểm định nêu → kiểm định lần 2. Vẫn sai thì đưa lên bạn.
- **Ngân sách mỗi task** `OFFICE_BUDGET_USD` (mặc định 6): đã tiêu quá thì bỏ qua hỏi chéo / làm lại / kiểm định lần 2 và đưa lên bạn.
- **Cần bạn quyết** (đầu Hàng đợi duyệt): một danh sách mọi việc chờ bạn: duyệt phân tích, duyệt solution/comment, bật code DevHub, lỗi, và những gì văn phòng đẩy lên (ngân sách, liên app chưa hỏi được, kiểm định sai/chưa kiểm, thiếu thông tin). Bấm một dòng để tới thẻ task. Các việc đẩy lên cũng nằm trong `escalations.json` của hồ sơ.

### Card "Phòng ban" (cột phải) và tiến trình trực tiếp

- Các phiên có dùng tool (Chuyên gia, hỏi chéo, Kiểm định, làm lại) chạy `claude -p --output-format stream-json --verbose`: mỗi lần gọi tool (cả của trợ lý con, đánh dấu ↳) được báo ngay, server gom cập nhật tối đa 1 lần/giây. Kết quả cuối, chi phí, session, thao tác bị chặn đọc từ dòng `result` như trước. Vai không dùng tool vẫn chạy `--output-format json`.
- Card **Phòng ban** dưới card Hoạt động: **Chờ bạn cấp quyền / quyết** (duyệt, lỗi, việc văn phòng đẩy lên, và phiên Claude Code đang chờ bạn cho phép qua hooks) và **Nhân viên**: ai đang làm task nào, đã chạy bao lâu, bao nhiêu lần gọi tool, việc vừa làm, mở rộng để xem 10 việc gần nhất. Nhãn trên đầu nhân viên trong văn phòng cũng là việc vừa làm thật.

### Văn phòng theo phòng ban (khi `OFFICE` bật)

- Mỗi phòng app (Solution, Quote, Lock) có **Chuyên gia** ngồi bàn đầu. Các vai khác có phòng riêng: **Thư viện** (Thủ thư), **Lễ tân** (quầy cạnh cửa ra vào), **Phòng hồ sơ** (Thư ký hồ sơ), **Kiểm định**, **Biên tập**. **Phòng chung** còn 4 bàn cho phiên Claude Code không thuộc app nào; **Phòng nghỉ** cho phiên đang rảnh. Không còn căn tin. Nhân viên luôn ngồi bàn riêng, màn hình sáng và gõ phím khi có hồ sơ; nhãn trên đầu là tên vai và model.
- Mỗi task trong hàng đợi là một **tập hồ sơ vàng** (đỏ = Urgent) nằm trên bàn của vai đang xử lý, **bay** sang bàn vai kế tiếp khi bàn giao; việc cần bạn (chờ duyệt phân tích, chờ duyệt solution, lỗi) thì hồ sơ chồng trên **bàn giám đốc** và nhãn giám đốc đếm số việc chờ bạn. Phóng to ≥130% để thấy mã task trên hồ sơ.
- Vai vừa xong việc nói **bong bóng** với vai kế tiếp trong 8 giây (vd "#5562 → Kiểm định: question · tin cậy high").
- Bấm vào nhân viên: vai trò, model, hồ sơ đang giữ, nút "Xem trong hàng đợi".
- Sau khi duyệt: thử fix, hỏi lại, ghi/bật DevHub là việc của Chuyên gia app; đăng comment là việc của Biên tập.
- **Demo** cho thuyết trình: `http://<máy>:4317/?demo=1` (xem mục "Demo đầy đủ" bên dưới).

## Demo đầy đủ (`?demo=1`)

`public/demo.js`: 3 task giả đi trọn quy trình như task thật, hiện ở Hàng đợi duyệt, "Cần bạn quyết", card Phòng ban và văn phòng:
- **SBCB2BBS-9001 (Solution, Urgent)**: VP không hiện trong cart drawer → đủ 6 vai, Kiểm định sửa solution → comment 4 mục + code DevHub (hook cài đặt, chỉ chạy trên theme live) → Thử fix ĐẠT (ảnh minh hoạ trước/sau) → Bật code → "Code đang chạy trên store".
- **SBCB2BBS-9002 (Lock)**: Kiểm định đánh sai → Chuyên gia làm lại → Kiểm định lần 2 → việc đẩy lên bạn "Thiếu thông tin".
- **SBCB2BBS-9003 (Quote, câu hỏi)**: Lễ tân đánh dấu liên app → Chuyên gia Quote hỏi chéo Chuyên gia Solution → cập nhật kết luận → câu trả lời + bản tiếng Anh cho khách.

Nút **Tự động phân tích (demo)** trên đầu trang (ở chế độ demo chỉ điều khiển task demo, không đổi cài đặt thật của server; lúc mở trang lấy theo cài đặt thật): bật thì task demo đang chờ tự chạy phân tích sau vài giây, không đổi status BOSS, như task mới với tự động phân tích; tắt thì chờ bạn bấm Duyệt. Các bước sau đó dừng chờ bạn bấm (Duyệt & comment, Thử fix, Bật code, Hỏi lại, Xong/Bỏ qua); task bấm Xong sẽ quay lại hàng đợi sau một lúc để demo lần sau. Tốc độ mặc định chậm (một lượt phân tích ~1,5–2 phút); dải DEMO trên cùng đổi 0.5× / 1× / 2× / 4× và "Đặt lại demo"; hoặc `?demo=1&speed=2`.

An toàn: chỉ khi URL có `demo`, nút của task 9001–9003 được xử lý ngay trong tab (`act()` không gửi gì lên server), link task không trỏ tới BOSS, ảnh thử fix là hình vẽ sẵn. Task thật vẫn hiện và thao tác bình thường cùng lúc.

## Dùng từ máy khác trong cùng mạng LAN

`.env`: `HOST=0.0.0.0` và `LAN_KEY=<mã truy cập>`. Máy khác mở `http://<IP máy chạy app>:4317`, nhập mã một lần (cookie giữ 90 ngày), sau đó xem, duyệt và thao tác như trên máy này.
- Không có cookie đúng thì mọi trang/API trả 401/403; thao tác chỉ nhận từ chính trang app (kiểm tra `Host` là IP/tên của máy, `Origin` cùng trang, JSON).
- `POST /hooks` (sự kiện Claude Code): máy chạy app gửi tự do; máy khác trong LAN phải kèm khoá hook (`X-Hook-Key`, server in ra khi khởi động, sinh từ `LAN_KEY`; khoá này chỉ gửi được sự kiện, không mở được trang). Cài trên máy khác (cần Node):
  `curl -s -o install-hooks.mjs http://<IP>:4317/install-hooks.mjs && node install-hooks.mjs --url http://<IP>:4317 --key <khoá hook> --name "<tên máy>"`
  Phiên của máy đó hiện trong app dạng `<thư mục> (<tên máy>)`. Gỡ: `node install-hooks.mjs --remove`.
- Đổi `LAN_KEY` rồi khởi động lại để đăng xuất mọi máy khác. `HOST=127.0.0.1` để đóng lại. Thêm tên máy (vd `may-nha.local`) vào `LAN_HOSTS` nếu muốn mở bằng tên thay vì IP.

## Xem từ nhiều máy (nhà + công ty) qua Tailscale

Mỗi máy chạy server và hooks của riêng nó; trang mở ở máy nào cũng kết nối thêm tới máy kia và gộp lại (máy tắt thì hiện "offline").

1. Cài Tailscale trên Windows ở cả hai máy, đăng nhập cùng một tài khoản. Bật HTTPS trong trang quản trị Tailscale (DNS → HTTPS Certificates).
2. Trên mỗi máy (PowerShell): `tailscale serve --bg 4317` → ghi lại địa chỉ `https://<tên-máy>.<tailnet>.ts.net`. Không dùng `tailscale funnel` (sẽ mở ra internet).
3. `.env` mỗi máy: `MACHINE_NAME` (Nhà / Công ty), `PEERS` = địa chỉ của máy kia, `BOSS_TOKEN`.
4. Xem từ điện thoại hoặc máy bất kỳ trong tailnet: mở địa chỉ của một trong hai máy.

`POST /hooks` từ chối mọi request đi qua proxy (có `X-Forwarded-For` hoặc `Tailscale-User-Login`), nên chỉ máy đó gửi được sự kiện cho chính nó.

## Assign cho tôi

Mỗi card ở tab **Danh sách task** có nút **Assign cho tôi**: đổi người xử lý task trên BOSS thành bạn (`update_task` chỉ với `assignee_id`, không đổi status hay gì khác). Cần `BOSS_USER_ID` (id 24 ký tự của bạn trên BOSS) trong `.env`; không có thì nút không hiện. Xong thì app làm mới BOSS: task vào mục "Giao cho tôi" và được đưa vào hàng đợi như task mới giao (tự phân tích nếu đang bật, không thì chờ bạn duyệt).

## Nhật ký văn phòng (cột phải)

Thay cho danh sách nhân viên: mỗi hồ sơ (5 hồ sơ gần nhất, hồ sơ đang chạy mở sẵn) có
- thanh các bước (✓ xong, vòng vàng nhấp nháy = đang làm, ✕ lỗi), rê chuột xem model, thời gian, ghi chú;
- đoạn trao đổi giữa các vai (`Lễ tân → Thủ thư: …`), lấy từ `messages.jsonl` của hồ sơ (server gửi kèm thẻ ở `it.talk`); bấm tin để xem đủ;
- dòng của người đang làm: thời gian, số tool, việc đang làm, mở "việc gần nhất" để xem 10 thao tác cuối;
- việc "Cần bạn quyết" của hồ sơ.
Phần "Chờ bạn cấp quyền / quyết" có nút duyệt vẫn ở đầu card. Bản đồ văn phòng vẫn vẽ nhân viên như cũ.

## Store khách: app làm như CLI, admin chỉ đọc

- Phiên phân tích chạy với `BOSS_GUARD_APP=1`; hook `~/.claude/hooks/boss-browser-guard.py` (`app_mode_check`) quyết định:
  - **Storefront**: được click, gõ, `evaluate_script`, `handle_dialog` để tái hiện như người mua (chọn variant, add to cart, đổi số lượng, đăng nhập tài khoản test ở `/account/login`, mở khoá `/password`).
  - **Không tạo dữ liệu thật cho merchant**: chặn mọi thao tác ở checkout, `/account/register`, `/contact`, các trang reset/activate; chặn gõ email ngoài `/account/login`; chặn JS gửi request (fetch/XHR/submit...); chặn upload file.
  - **Shopify admin** (`*.shopify.com`, `<shop>/admin`, checkout, shop.app): không click/gõ/JS gì cả, chỉ đọc bằng URL + snapshot. Ngoại lệ duy nhất: bấm "Log in" collaborator ở Partner Dashboard (như CLI).
  - **BOSS / app này**: không thao tác (DevHub chỉ ghi ở bước bạn duyệt).
- Các tool đó nằm trong danh sách cho phép của profile `analyze` nên chế độ auto không hỏi lại; claude-in-chrome vẫn tắt vì hook không kiểm soát được nó.
- Không có password storefront / tài khoản test / không vào được admin → `needsAccess` (kind `storefront-password`, `customer-login`, `admin-login`) → "Cần bạn quyết · Mở store": gõ password rồi "Gửi password", hoặc tự mở khoá/đăng nhập trong Chrome của bạn (app dùng chung Chrome) rồi bấm "Tôi đã … trong Chrome". Chuyên gia làm tiếp trong cùng phiên (`pipeline.unlock`).
- Password chỉ nằm trong prompt gửi Claude (transcript phiên Claude ở ~/.claude/projects vẫn có), app không lưu: chữ nào trùng password trong trả lời và danh sách bị từ chối đều thành `•••`.
- Còn sót: một nút "gửi" trên trang thường (form quote, đơn đăng ký B2B ở /pages/...) hook không nhận ra được; luật phân tích cấm bấm, nhưng đó là luật cho Claude, không phải chặn cứng.

## Văn phòng bằng tiếng Anh

Mọi chữ trong khung văn phòng là tiếng Anh: nhãn phòng (Records, Review, Editorial, Library, Reception, Common Room, Break Room, Director's Office), tên nhân viên (Records Clerk, Receptionist, Librarian, Solution/Quote/Lock Specialist, Reviewer, Editor, Director), thẻ việc đang làm, bong bóng bàn giao, popup khi bấm vào người, chú thích và nút điều khiển. Chữ do server gửi (thao tác tool, ghi chú bàn giao, tên vai) được dịch ngay trước khi vẽ bằng `public/office-en.js`; tiêu đề task giữ nguyên. Phần còn lại của app (thẻ task, Nhật ký văn phòng, hàng đợi duyệt) vẫn tiếng Việt.

## BOSS: mọi thứ dùng token của app

- Server gọi BOSS MCP (`BOSS_MCP_URL`) bằng `BOSS_TOKEN`: đọc task/worklog/Crisp, chuyển status, assign, đăng comment. Không còn đường dự phòng "qua Claude": token thiếu quyền thì thao tác báo lỗi.
- Mọi phiên `claude -p` của app nhận `--mcp-config lib/boss-mcp.json`: MCP server `boss` = `${BOSS_MCP_URL}` với header `Bearer ${BOSS_TOKEN}` (Claude tự thay từ biến môi trường, token không nằm trong file). Tool là `mcp__boss__*`; connector claude.ai `mcp__claude_ai_BOSS-SBC` bị cấm trong các phiên này. Mỗi phiên có quyền BOSS được dặn thêm: skill ghi tên tool connector thì dùng `mcp__boss__<tool>`.
- Token cần quyền: task (đọc, ghi, comment), worklog, user, Crisp, knowledge, work item, **DevHub đọc và ghi**.
- Hook `~/.claude/hooks/boss-browser-guard.py` ghi nhật ký thao tác ghi của cả `mcp__boss__*` (matcher PostToolUse trong `~/.claude/settings.json`).
- Claude CLI bạn tự chạy vẫn dùng connector như cũ.

## Token app / tổng (header)

Ô **Token app / tổng · 7 ngày** cạnh "Task đã log": token các phiên Claude của app / token của mọi phiên Claude Code trên máy này, 7 ngày gần nhất (tính cả hôm nay, giờ VN). Số lấy từ `ccusage` (`npx -y ccusage@20.0.51 session --json --offline --since …`, `lib/usage.mjs`), 10 phút một lần và khi bấm **Làm mới BOSS**. Phiên của app = phiên `claude -p` (entrypoint `sdk-cli` trong transcript) ở thư mục làm việc của app (`CLAUDE_CWD`, mặc định `/home/bss-group/BSS`); token của subagent ccusage tính vào phiên cha. Rê chuột lên ô để xem chi tiết: % của app, số phiên, token vào/ra/đọc cache/ghi cache và chi phí theo giá API (ước tính, không phải số tiền bị tính với gói thuê bao). "Tổng" là mức dùng thật trên máy, không phải giới hạn tuần của gói (ccusage không biết giới hạn đó). Phiên `claude -p` khác chạy cùng thư mục (vd cron autofix nếu bật lại) cũng bị tính là của app.

## Chạy nhanh hơn

- **Lễ tân và Thủ thư chạy song song** (Thủ thư không cần kết quả của Lễ tân); Chuyên gia chờ cả hai.
- **Làn nhanh**: Lễ tân đánh dấu `simple` (câu hỏi cách dùng đơn giản, không cần store/log/tái hiện, không liên app), không thiếu thông tin, và Thủ thư chọn được ít nhất 1 tiền lệ → Chuyên gia nhận thêm luật `FAST_LANE_RULES` (làm gọn, mỗi câu trả lời vẫn cần một căn cứ tự xem) và **không có bước Kiểm định**; thẻ ghi "Làn nhanh … không qua Kiểm định". Chuyên gia rời làn nhanh (có Kiểm định như thường) khi tự báo `notSimple`, cần hỏi app khác, hoặc tin cậy không phải `high`. Mọi quyết định ghi trong `decisions.jsonl` của hồ sơ.
- **Sentry và store chỉ khi cần**: Sentry chỉ khi kết luận cần bằng chứng từ server (một lần checkout/đặt hàng/submit cụ thể bị sai, lỗi API) mà code/cấu hình/tiền lệ chưa đủ; store chỉ khi phải thấy tận mắt (lỗi hiển thị chưa tái hiện, chưa rõ app embed, câu hỏi về chính store đó). Không làm thì ghi lý do vào `checks`.

## Chrome riêng cho tự động hoá (từ 25/11/2026)

chrome-devtools MCP (user scope, `~/.claude.json`) nối vào `--browserUrl http://127.0.0.1:9333`: một Chrome riêng, profile `~/.config/chrome-boss`, chỉ nghe trên 127.0.0.1, nên không còn popup "Allow remote debugging" (popup này làm phân tích không người trực bị timeout). `scripts/chrome-boss.sh` mở nó (đã mở thì thôi); tự chạy khi đăng nhập máy (`~/.config/autostart/chrome-boss.desktop`), và server kiểm mỗi 2 phút, tắt thì mở lại (`CHROME_BOSS=0` để tắt việc này). CLI cũng dùng Chrome này. Chrome riêng phải tự đăng nhập một lần: Shopify Partners (vào admin khách bằng collaborator), Sentry, Gmail bacdv@ (mã đăng nhập storefront). Hết phiên hoặc cần 2FA thì đăng nhập lại bằng tay; Claude không gõ mật khẩu. Quay lại cách cũ: `claude mcp remove chrome-devtools -s user && claude mcp add chrome-devtools -s user -- npx -y chrome-devtools-mcp@latest --autoConnect`.

## Kiểm store như /check-boss-store

- Khi mở store, chuyên gia đọc `~/.claude/skills/check-boss-store/SKILL.md` và làm đủ mục 2–5 (JS kiểm theme + app embed, console, network, phần tử, app bên thứ ba, khách vãng lai/đã đăng nhập, mẫu báo cáo) bằng tool chrome-devtools tương ứng; tóm tắt vào `checks` (store).
- Thay GIF: Chrome đang dùng không quay video được (`screencast_start`: "does not support screen recording"), nên chuyên gia chụp ảnh từng bước `boss-autofix-logs/store/<TASK>/step-01-<mo-ta>.png`… Thẻ task có mục **Ảnh kiểm store theo từng bước** (bấm ảnh để xem cỡ thật).
- Lễ tân đánh dấu `storefront` khi triệu chứng là thứ thấy trên storefront → chuyên gia BẮT BUỘC kiểm store (không vào làn nhanh). Kết quả chưa có lần kiểm store thật → chuyên gia làm thêm một lượt trong cùng phiên (bước "cập nhật" `followup:store`); vẫn chưa → "Cần bạn quyết · Kiểm store".

## Đính kèm ảnh khi duyệt comment

Ô comment trên thẻ task có mục **Đính kèm vào comment**: ảnh trong `boss-autofix-logs/store/<TASK>/` — các bước chuyên gia chụp (`step-NN-…png`), thử fix (`trial-before/after.png`), store thật sau khi bật code (`live.png`) — và **GIF các bước tái hiện** (ImageMagick `convert` ghép từ ảnh `step-…`, 1,5 giây/khung, thu nhỏ cho dưới 10 MB). Mặc định tick GIF (không có GIF thì 4 ảnh bước đầu), ảnh thử fix và ảnh store thật; tối đa 10 file. Khi bấm duyệt (thẻ task hoặc card bên phải), server tải từng file lên BOSS bằng token (`request_task_attachment_upload` → PUT) rồi đăng comment với `attachments`, cuối comment thêm dòng "Đính kèm: …". Một file tải lỗi thì không đăng comment (`lib/attach.mjs`). Tên file chỉ nhận đúng các mẫu trên, không đọc được file ngoài thư mục đó.

## Tab Bài học và tự duyệt bài học

- "Học từ task" nằm ở tab **Bài học** (cạnh Hoạt động); số trên tab = bài học chờ duyệt.
- Nút **Tự duyệt bài học** (header, lưu trong `data/settings.json`, mặc định tắt). Khi bật (`lib/learn.mjs` `checkForAuto` / `autoTick`, 5 phút một lần):
  - chỉ bài học có nguồn **"edit"** (rút ra chỉ từ việc bạn sửa bản nháp trước khi đăng) được xét; bài từ phân tích sai, task mở lại, hỏi lại, thử fix lỗi… vẫn chờ bạn;
  - bài gần trùng bài đã duyệt (độ giống chữ ≥ 60%) → không tự duyệt; còn lại một phiên Sonnet không tool soát (trùng ý, mâu thuẫn, chỉ đúng cho một store, mơ hồ) → không đạt thì ghi lý do trên thẻ;
  - đạt thì **tự duyệt sau 2 giờ** kể từ lúc bài học xuất hiện (thẻ ghi giờ), trong 2 giờ đó bạn duyệt/bỏ tay được; tối đa **10 bài/ngày**;
  - bài tự duyệt có nhãn **Tự duyệt** trong danh sách đã duyệt, bấm Xoá để gỡ khỏi các lần phân tích sau.
- Bài học cũ (trước khi có trường `source`) không bao giờ tự duyệt.

## DevHub: duyệt 1 lần, code chạy luôn, sai thì khôi phục

Thay cho flow cũ (ghi block dạng comment "CHỜ XÁC NHẬN" rồi bấm "Bật code"): cú bấm **Duyệt & thêm code DevHub (chạy luôn)** (bấm 2 lần) là lần xác nhận. Server làm bằng token BOSS (`lib/devhub.mjs`, không qua Claude):
1. Kiểm điều kiện như cũ (`DEVHUB_APPS`, domain `.myshopify.com`, Lock v2). Thử fix (Chrome riêng) đã chạy mà chưa đạt → nút thành "Thử fix chưa đạt: vẫn thêm".
2. Chụp + quay **store thật trước** (`live-before.png`, `live-before.mp4|gif`) ở trang kiểm tra (không có bài kiểm tra thì trang chủ).
3. Đọc version hiện tại + code cũ (lưu `devhub-before.js` trong thư mục store của task), bỏ block cũ của cùng task nếu có, nối block mới **đang chạy** `// [TASK] support-agent <ngày> START — ĐÃ DUYỆT …` / `// [TASK] END`, lưu 1 version mới, đọc lại phải khớp.
4. Kiểm tra store thật sau 20/40/60/90 giây (chụp `live.png`, quay `live-after.*`).
5. Có lỗi console mới hoặc trang không mở/kiểm tra được → **tự khôi phục** version trước (`devhub_write restore`; chưa có version thì lưu lại code cũ) rồi đọc lại. Hết lỗi → "Code đã chạy trên store". Chưa thấy hết lỗi (có thể cache) hoặc không có bài kiểm tra → giữ code, báo bạn, thẻ có nút **Khôi phục version N**.
6. Ảnh/video trước–sau tự vào mục **Đính kèm** của comment (mặc định tick). Nút comment không còn ghi DevHub.
Mỗi lần lưu/khôi phục ghi một dòng `devhub:save|restore` vào `boss-autofix-logs/actions.jsonl`.

Video: Chrome riêng của app gửi từng khung hình (CDP `Page.startScreencast`, `lib/video.mjs`); có `ffmpeg` thì ra **mp4**, chưa có thì **GIF** (ImageMagick). Cài ffmpeg: `sudo apt install -y ffmpeg` (không cần khởi động lại app). Cron/`/autofix-boss` vẫn giữ quy tắc ghi dạng comment.

## Tab "Task của tôi"

- Pool = **mọi task giao cho bạn đang Todo hoặc In Progress** trên BOSS (lọc theo `BOSS_ASSIGNEE`, không giới hạn ngày), tải lại mỗi vòng BOSS (2 phút) và ngay khi có task mới giao/đổi status.
- Mỗi dòng: status, priority, hạn (đỏ khi quá hạn/hôm nay), **đang ở đâu** trong văn phòng (Lễ tân, Thủ thư, chuyên viên…, chờ bạn duyệt, ngoài app), **việc cần bạn**, chi phí Claude. Bộ lọc: Chờ bạn / Todo / In Progress / Quá hạn, app, ô tìm.
- Bấm một dòng: dòng thời gian của task, ghép từ `data/history.jsonl` (chỉ ghi thêm: vào/rời pool, đổi status/priority/hạn, đổi phòng, comment, DevHub), các bước của lần phân tích gần nhất, và các thao tác ghi trong `boss-autofix-logs/actions.jsonl` có nhắc tới task.
- Task đã có trước khi bật lịch sử: ghi một lần chỗ hiện tại (ngày = lần đổi cuối).
- `?demo=1`: 3 task demo hiện trong pool.
- **Hàng đợi duyệt đã gộp vào đây** (tab mở mặc định): task trong hàng đợi duyệt luôn có dòng, kể cả khi BOSS chưa liệt kê. "Cần bạn quyết" nằm đầu tab. Dòng chờ bạn hoặc đang phân tích tự mở sẵn; bấm dòng để mở/đóng. Toast, văn phòng, "Cần bạn quyết" đều nhảy tới đúng dòng.
- Mỗi lúc chỉ mở **một dòng** (lúc vào: dòng cần bạn nhất). Dòng mở có tab con: **Duyệt** (thẻ duyệt, các nút như cũ) · **Phòng ban** · **Lịch sử**. Tab con mở sẵn: chờ bạn → Duyệt, đang chạy → Phòng ban, còn lại → Lịch sử.
- **Phòng ban** là một log nhóm theo nhân viên: mỗi phòng một dòng tiêu đề (✔/●/✖/○, giờ bắt đầu, model, thời gian, chi phí, số thao tác), dưới là `tool` (từng thao tác), `quyết` (quyết định), `→` (bàn giao) từ `data/cases/<KEY>/tools.jsonl`, `decisions.jsonl`, `messages.jsonl` + dữ liệu trực tiếp của trang. Phòng xong thu 1 dòng (bấm để mở), phòng đang làm luôn mở và cuộn theo dòng mới. Lọc: Tất cả / Chỉ trao đổi / Ẩn thao tác tool. Bấm 1 dòng dài để xem đủ.
- Bảng 5 cột: Task · Tiêu đề · App · Tình trạng (status · priority · hạn) · Cần bạn / đang ở đâu. Các ô số ở đầu tab là bộ lọc (bấm lần nữa để bỏ lọc). Chi phí nằm trên thanh tab con.
- **Tuổi task**: dưới Tình trạng có dòng `In Progress 2 ngày · bạn đụng 5 giờ trước`. "Đụng" = dòng gần nhất nhắc task trong `actions.jsonl` (Claude CLI hoặc app) hoặc comment/DevHub bạn duyệt trong app. Chưa ai đụng quá 1 ngày → vàng, quá 2 ngày → đỏ (vạch bên trái dòng), có ô lọc **để quá 1 ngày**. Không tính task đang phân tích và task chờ người khác.
- **Thông tin khách** (đầu dòng mở): tên shop · domain · quốc gia · gói Shopify · CS phụ trách · phút đã log · số lần mở lại; các app với gói (xanh = đang chạy, gạch = đã gỡ, app của task đậm); link Storefront · Shopify admin (link Partner → Log in) · Crisp · BOSS; danh sách task khác của khách. Lấy bằng token (`read_task`, `read_customer`, `read_customer_tasks`; domain lấy từ link Partner, không có thì từ hội thoại Crisp), lưu `data/taskinfo.json`: task đọc lại khi BOSS báo đổi, shop 6 giờ/lần. BOSS không có theme của store.
- Khung **Giao cho tôi** đã bỏ: task của bạn ở status khác (CS Review, Research…, cập nhật trong 7 ngày) nằm ở ô **đã giao CS** (mặc định không hiện trong danh sách). Lịch sử ghi cả lúc task rời / quay lại pool kèm status (vd `Status CS Review → Todo, vào pool`).
- **Đã giao CS** (thay cho "chờ người khác", 23/11/2026): app theo dõi mọi task **bạn đã comment trong 30 ngày** (dòng `add_task_comment` trong `actions.jsonl`, Claude CLI hoặc app) + task của bạn ở status khác, **bất kể ai đang giữ task**, tới khi task đóng. Mỗi task đọc lại 15 phút/lần, lần lượt từng task (`read_task` + `read_task_comments`, chỉ đọc), lưu `data/follow.json` (`lib/follow.mjs`).
  - **CS phản hồi**: có comment của người khác sau comment của bạn → dòng hiện tác giả + trích đoạn; chữ như "vẫn / chưa được / still / not working" hoặc có ảnh/video → vàng "có vẻ chưa xong". Toast + một dòng trong Lịch sử.
  - **CS mở lại**: task quay về Todo/In Progress (hoặc số lần reopen tăng) → dòng trong pool hiện "CS mở lại (CS Review → Todo)" kèm comment gần nhất.
  - **Đứng quá lâu**: ở status khác quá 3 ngày (`FOLLOW_STALE_DAYS`) không có comment hay đổi status → đỏ, gợi ý nhắc CS.
  - Đã đóng (Resolved/Cancel…) → hiện mờ 2 ngày rồi thôi đọc.
  - Ô lọc **CS phản hồi / mở lại** và **đã giao CS**; số trên tab tính cả task CS phản hồi. Dòng mở có tab con **Theo dõi CS** (người giữ, giờ bạn comment, các comment sau đó, nút **Đã xem** để tắt cờ, **Đọc lại BOSS ngay**). Lần đầu thấy một task: comment có sẵn không tính là mới.
- Khung bên phải thu thành **Đang chạy** (mỗi task một dòng + 3 dòng log mới nhất của phòng đang làm, bấm → mở dòng ở tab Phòng ban) và **Chờ bạn** (một dòng số task chờ bạn + phiên Claude Code xin quyền). Thẻ duyệt không còn bảng từng bước (đã ở tab Phòng ban), chỉ giữ phần Kiểm định.
- `tools.jsonl` mới ghi từ 2026-11-19: task phân tích trước đó chỉ có trao đổi và quyết định.

## Đăng nhập tài khoản khách bằng email support

- Khi cần khách đã đăng nhập mà task/Crisp không có tài khoản test, chuyên gia có thể đăng nhập storefront bằng `bacdv@bsscommerce.com` (env `BOSS_LOGIN_EMAIL`), khi store dùng tài khoản khách kiểu mới (mã gửi qua email). Không cần store có sẵn khách này: lần đầu đăng nhập Shopify tạo khách `bacdv@` trên store (bạn cho phép 19/11/2026); báo cáo và comment ghi rõ việc này. Khách mới không có tag/company B2B nên lỗi phụ thuộc tag vẫn cần tài khoản test của khách (`needsAccess`).
- Mã lấy từ Gmail trong Chrome của bạn: tab nền tới trang tìm `subject:code newer_than:1h`, đọc tiêu đề "NNNNNN is your code" của thư mới nhất từ store đó, đóng tab.
- Hook (`~/.claude/hooks/boss-browser-guard.py`, ngoài cron): trên trang đăng nhập khách (`shopify.com/authentication/…`, `account.<domain>/authentication…`) chỉ cho bấm, Enter, gõ đúng email support hoặc mã 6 số; trang tài khoản sau đăng nhập chỉ xem; Gmail trong phiên phân tích của app chỉ đọc.
- **Thêm tag cho khách `bacdv@`** (bạn cho phép 19/11/2026, không cần duyệt, không gỡ tag): lỗi cần khách có tag thì chuyên gia lấy tag từ cấu hình app trên store, vào admin (Partner → Log in), mở trang khách `bacdv@` (đường dẫn lấy từ danh sách khách, không bấm), thêm tag (Add tags → gõ → Add "<tag>"), rồi kiểm lại storefront. Hook chỉ mở khoá khi snapshot trang khách cho thấy ô email dưới "Edit customer" đúng `bacdv@bsscommerce.com`, và chỉ cho các thao tác thêm tag; mọi thao tác khác trong admin vẫn bị chặn; cron không được. Báo cáo/comment ghi rõ tag đã thêm.

## Một nút "thêm code DevHub + comment"

- Task có code DevHub đề xuất (và code chưa chạy trên store): chỉ còn nút **Duyệt: thêm code DevHub + comment** (mục Code DevHub; cũng là dòng "Cần bạn"). Một lần bấm (2 lần để chắc): app kiểm comment hợp lệ trước, rồi thêm code DevHub như cũ (chụp/quay store thật, lưu version mới, kiểm 4 lần, gây lỗi thì tự khôi phục).
  - Store thật **hết lỗi** → tự đăng comment, kèm file bạn tick + ảnh/video store thật trước/sau (tối đa 10 file).
  - **Chưa thấy hết lỗi / chưa kiểm tự động / đã khôi phục / ghi DevHub lỗi** → **không đăng**, comment ở trạng thái "Chưa đăng comment" kèm lý do; bạn xem lại, sửa nếu cần rồi tự bấm "Duyệt & comment".
  - Comment đang "chờ code DevHub" thì không đăng tay được (tránh đăng hai lần). Server dừng giữa chừng → comment chuyển sang "chưa đăng".
- Không muốn dùng code: nút phụ **Chỉ comment, không thêm code** (bấm 2 lần).
- Đăng comment **không bao giờ ghi DevHub** nữa (trước đây server vẫn ghi block dạng comment khi duyệt comment trên task có code).
- Dòng task bạn vừa bấm nút được giữ mở (không tự nhảy sang task khác đang chờ bạn).

## Chạy thử tự động (shadow) — bước đầu tới tự xử lý task

- Mỗi task phân tích xong, app ghi **"nếu được tự làm thì làm gì"** (`lib/shadow.mjs`, lưu ở `it.shadow` và bản ghi học `data/feedback.json`): tự đăng comment, thêm code DevHub + comment, hoặc chờ bạn kèm lý do. **Không đăng gì.** Thẻ task hiện dòng "Chạy thử tự động: …" trên ô comment.
- App chỉ "tự đăng" khi: comment đúng template 4 mục, độ chắc `high`, không thiếu quyền truy cập, kiểm chứng không phải sửa / không còn câu chưa chắc, Kiểm định `ok` và chắc `high`, không có code DevHub. Mục `needs` (việc hỏi CS/khách) chỉ hiện kèm, không chặn.
- Khi task xong (Xong / Bỏ qua), kết quả lấy từ phần học: bạn **giữ nguyên / sửa nhẹ / viết lại** bản nháp (độ giống ≥85% / ≥50% / thấp hơn), bỏ qua vì sai, CS **mở lại**, hay comment sau đó kiểu "vẫn lỗi".
- Tab **Bài học → Chạy thử tự động**: bảng theo loại task (câu hỏi, cấu hình, xung đột, bug, custom, cài đặt): số task, số app sẽ tự đăng, trong đó đúng (giữ nguyên/sửa nhẹ, không bị mở lại), sai, tỉ lệ đúng, **kết luận** (Chưa đủ dữ liệu / Chưa đạt / **Đạt ngưỡng**: ≥15 task có kết quả và ≥90% đúng), lý do chờ hay gặp; mở "Từng task" để xem từng quyết định. Task cũ (còn trong pipeline) được ghi quyết định một lần khi khởi động, đánh dấu "(ghi lại sau)".

- **Demo (`?demo=1`)**: task demo cũng có dòng "Chạy thử tự động", tính bằng đúng luật thật qua `POST /api/shadow/preview` (chỉ tính, không ghi gì; trả quyết định, số phút log ước tính, và độ giống bản nháp với comment đã đăng). Duyệt comment demo → dòng "Sau comment: … CS Review · đã log N phút" (giả lập, theo công tắc thật). Bấm Xong / Bỏ qua → tab Bài học có mục **Chạy thử tự động · task demo** (không tính vào bảng thật). Kết quả demo: 9003 (câu hỏi) app sẽ tự đăng, 9002 (cấu hình, chắc medium) và 9001 (bug, cần code DevHub, Kiểm định fix) app chờ bạn.

## Tự làm: tự đăng comment và tự thêm DevHub (từ 25/11/2026)

Nút **Tự làm** trên cùng (bật/tắt cả hai, cũng là nút dừng khẩn cấp; `autoComment` / `autoDevhub` trong `data/settings.json`). Luật ở `lib/shadow.mjs` `autoPlan`, chạy trong `lib/pipeline.mjs` (`considerAuto`, `autopilotTick` mỗi phút):
- **Comment** (task không có code DevHub): đủ mọi điều kiện của chạy thử (độ chắc high, Kiểm định ok, kiểm chứng không phải sửa, không thiếu quyền, comment đúng 4 mục và không do app tự xếp lại), và **đã tái hiện lỗi** khi task không phải câu hỏi: phân tích ghi `reproduced` = `yes` (kèm lần kiểm store/admin trong "checks" hoặc ảnh từng bước) hoặc `log` (kèm mục Sentry); `no` / `blocked` / không ghi thì chờ bạn thì thẻ task hiện "Tự làm: sẽ tự đăng comment lúc HH:MM" kèm nút **Chặn**. Hết 60 phút (`AUTO_COMMENT_DELAY_MIN`) mà bạn không chặn, không tự đăng/sửa thì app đăng, log time (không đổi status, từ 26/11) và đánh dấu Xong. Tối đa 5 comment tự đăng mỗi ngày (quá thì chờ hôm sau).
- **DevHub** (có code): thêm điều kiện thử fix trên store thật **đạt** (tái hiện được lỗi, code sửa hết, không lỗi console mới) đúng đoạn code đó, app được phép ghi DevHub (Lock v2 / Solution), code không đụng giỏ hàng/checkout. Khi đủ: làm ngay, không chờ, như nút "thêm code DevHub + comment": lưu version mới code chạy luôn, kiểm store thật; hết lỗi thì đăng comment và Xong. Không chứng minh được hết lỗi (live-unverified / live-unchecked) thì **tự khôi phục** version cũ và giữ comment. **24 giờ sau** kiểm lại store: trang không mở, lỗi quay lại hay lỗi console mới thì tự khôi phục. Tối đa 2 lần DevHub tự làm mỗi ngày.
- Comment do app tự đăng được tính là "app tự đăng" trong chạy thử (đúng cho tới khi CS mở lại hay báo vẫn lỗi), không tính là bạn giữ nguyên bản nháp.
- Cron 8h30 và `/autofix-boss` vẫn giữ luật cũ (code DevHub để comment, chờ xác nhận).

## Báo cáo cuối ngày (tab Báo cáo, từ 25/11/2026)

`lib/report.mjs` dựng từ dữ liệu app đã có (không gọi BOSS): số task phân tích và $ đã dùng trong ngày; **app đã tự làm** (tự đăng comment, tự DevHub và kết quả, CS Review + log time); kiểm lại DevHub sau 24 giờ; comment bạn tự duyệt; **đang chờ bạn** (sắp tự đăng, thiếu quyền, chưa tái hiện lỗi, comment bị giữ, hết ngân sách, phân tích lỗi); CS phản hồi hôm nay (vẫn lỗi, mở lại, đã đóng); task đã giao CS lâu không ai động tới; bài học tự duyệt / tự loại; chạy thử còn bao xa tới ngưỡng. Hôm nay dựng trực tiếp (tự tải lại mỗi 2 phút); lúc `REPORT_AT` (mặc định 17:30, thứ 2–6) app lưu `data/reports/<ngày>.md` + `.json` và báo trong nhật ký văn phòng; chọn ngày cũ ở ô chọn ngày. API: `GET /api/report?day=YYYY-MM-DD`, `GET /api/reports`.

## Sau comment: log time (status không đổi)

- **Từ 26/11/2026 app không tự chuyển status sang CS Review nữa**: bạn tự chuyển. Dòng dưới comment ghi "không đổi status (bạn tự chuyển)". Bật lại: `POST /api/settings {"autoStatus": true}` (lưu `data/settings.json`); khi đó áp dụng luật cũ bên dưới.

- Nút trên header **"Sau comment: log time"** (mặc định Bật, lưu `data/settings.json`). Ngay khi app đăng comment bạn duyệt (cả nút gộp DevHub + comment):
  - (chỉ khi bật `autoStatus`) status → **CS Review**, chỉ khi task đang Todo/In Progress (status người khác đặt như Research thì giữ);
  - **log time 30–60 phút** cho hôm nay: 30 phút + 10 nếu đã kiểm store + 5 thử fix + 10 code DevHub chạy + 5 kiểm chứng phải sửa + 5 task custom/bug + 5 nếu bạn chat hỏi lại, làm tròn 5, tối đa 60. **Không log** nếu hôm nay bạn đã log cho task đó (đọc `read_task_worklog`, so tên bạn trên BOSS).
- Kết quả hiện dưới comment đã đăng ("Sau comment: status In Progress → CS Review · đã log 40 phút") và một thông báo; lỗi (vd token không có quyền log) báo vàng, comment vẫn giữ đã đăng. Hai thao tác ghi vào `actions.jsonl` như các thao tác khác.

## Hồ sơ một task: `data/tasks/<KEY>/` (từ 23/11/2026)

Mọi thứ riêng của một task nằm trong một thư mục, ít file, đọc `case.md` trước:

| File | Nội dung |
|---|---|
| `case.md` | **Tóm tắt do app viết**, tự cập nhật vài giây sau mỗi thay đổi: status BOSS, ai đang giữ, store/link, trạng thái trong app, chi phí; kết luận (loại, độ chắc, Kiểm định, nguyên nhân, cách giải quyết, hỏi chéo, thiếu quyền, việc báo bạn); chạy thử tự động và bạn đã làm gì; comment (trạng thái + nội dung); sau comment (CS Review, log time); DevHub; sau khi giao CS (comment mới, mở lại, đứng lâu, đã đóng); diễn biến (60 dòng mới nhất, không gồm từng thao tác tool); danh sách file |
| `input.md` | Những gì nhân viên đọc: task (Thư ký hồ sơ) + tiền lệ và bài học (Thủ thư) |
| `report.md` | Báo cáo đầy đủ của chuyên gia (nối thêm sau hỏi chéo, kiểm store, làm lại) |
| `analysis.json` | Mọi kết luận trong một file, theo mục: `intake` (Lễ tân), `analyst` (Chuyên gia), `consults` (hỏi chéo), `review` / `review2` (Kiểm định), `comment` (Biên tập), `final` (cái thẻ duyệt hiện), `escalations` |
| `timeline.jsonl` | Mọi dòng về task theo thời gian, trường `kind`: `talk` (bàn giao), `decision`, `tool` (từng thao tác tool), `boss` (status/priority/hạn, comment CS, mở lại), `office` (đổi phòng, comment, DevHub) |
| `evidence/` | Link tới `boss-autofix-logs/img|store|sentry/<KEY>` (file giữ chỗ cũ vì skill CLI, cron và hook dùng chung) |

Dùng chung (không theo task): `lessons.json`, `team-cases.*`, `cases.json` (kho case), `settings.json`, `state.json` (hàng đợi BOSS), `taskinfo.json` (cache shop), `boss-autofix-logs/actions.jsonl` (mọi thao tác ghi, do hook ghi). `pipeline.json`, `feedback.json`, `follow.json` là dữ liệu làm việc của app (nhiều task một file); phần của từng task được chép vào `case.md`.

Chuyển đổi 23/11/2026 (`scripts/migrate-tasks.mjs`): 9 hồ sơ `data/cases/` + 270 dòng `data/history.jsonl` (79 task) → `data/tasks/`. Bản cũ giữ ở `data/cases.bak-20261123/`, `data/history.jsonl.bak-20261123`, `data/pipeline.json.bak-20261123`; xoá khi đã kiểm xong.

## Ảnh bằng chứng (từ 26/11/2026)

Ảnh thử fix (`trial-before/after.png`), store thật (`live-before.png`, `live.png`) và kiểm lại 24 giờ (`recheck.png`) do `lib/trial.mjs` chụp:
- **Đúng theme**: code chỉ chạy trên 1 theme (`test.themeId`, hoặc id mà code tự kiểm `Shopify.theme.id !== …`) → mở trang với `?preview_theme_id=<id>`.
- **Đúng chỗ**: `test.shot` (selector phần tử ảnh phải cho thấy) → cuộn tới, viền đỏ, chụp vùng quanh nó thay vì đầu trang. `test.steps` (`[{click}, {wait}]`, tối đa 6) làm trước khi kiểm tra và chụp (mở popup, tab, drawer).
- **Không bị che**: banner cookie, popup newsletter, thanh preview Shopify và lớp fixed lớn được ẩn trong tab chụp (không ẩn phần tử BSS hay phần tử cần chụp; không gửi gì lên store).
- **Ghi chú trên ảnh**: TRƯỚC/SAU, task, path, theme, kết quả kiểm tra, giờ chụp (phần tử ở sát đầu trang thì ghi chú nằm dưới).
- **Chứng minh hay không** (`shotProof`): chỉ khi kiểm tra chuyển từ còn lỗi → hết lỗi, phần tử `shot` có trong ảnh sau, và (Solution) trang có chỗ chạy code DevHub. Không đạt thì thẻ task ghi "Ảnh chưa chứng minh được: <lý do>", ảnh không được tick sẵn để gửi kèm, và comment tự đăng sau khi thêm DevHub không đính kèm ảnh store thật.
- Ảnh chụp từng bước lúc phân tích (`step-NN-….png`): luật trong `lib/claude.mjs` bắt đóng popup, cuộn tới và chụp đúng phần tử (take_screenshot theo uid), tên file nói điều ảnh chứng minh.

## Hồ sơ store, báo thiếu password sớm, soát comment (từ 27/11/2026)

- **Hồ sơ store** (`lib/shopprofile.mjs`): trước khi phân tích, app GET trang chủ storefront một lần (như khách vãng lai, không đăng nhập, kể cả trang `/password`) và đọc: script Solution v3/v5, gói (`planCode`), module bật/tắt (`shopModules`), setting "B2B rules for logged-in customers only", theme live, có Lock, có password, kiểu tài khoản khách (`/account/login`). Đưa vào luật Chuyên gia và Kiểm định như căn cứ đã kiểm; thẻ task hiện một dòng "Hồ sơ store". Chi tiết rule (tag, giá) vẫn phải đọc admin.
- **Báo sớm password**: storefront có password mà task/comment/Crisp không thấy password → thông báo ngay lúc bắt đầu, thẻ task đang phân tích có ô "Gửi sớm". Password giữ trong bộ nhớ, không lưu; chuyên gia hỏi (`needsAccess`) là app gửi vào cùng phiên. Admin cần 2FA thì vẫn chỉ biết sau khi chuyên gia thử.
- **Soát comment** (trong bước Biên tập, Sonnet): mỗi câu khẳng định sự thật trong comment cuối phải có căn cứ (claim kiểm định confirmed/corrected, phân tích đã kiểm, hồ sơ store). Thiếu căn cứ thì bỏ hoặc viết thành điều kiện. Kết quả soát làm hỏng template/luật thì giữ bản Biên tập. Danh sách câu bị bỏ/sửa hiện trong khối Kiểm định; lưu ở `data/tasks/<KEY>/` (factcheck).
- Comment: Result chỉ còn việc đang chờ; "thêm được hay không do đội phát triển quyết định" chỉ (và bắt buộc) khi `solutionCheck.missingFeature` (đã loại hết setting, module, DevHub, custom riêng shop). Nút **Phân tích lại (giữ bản cũ để so)** trên thẻ chờ duyệt.
- Task **"Question (Mattermost): …"**: comment là câu trả lời thẳng (câu mở + 1., 2., 3. theo thứ tự câu hỏi, tiếng Việt), không theo template 4 mục, không phần EN, không "Nhờ CS doublecheck". App không ép/không tự xếp lại template cho loại task này (Biên tập, soát comment, chạy thử).

## Quy trình theo loại lỗi (từ 30/11/2026)

- `node scripts/playbooks.mjs [--app Solution]`: Opus gom bài học đã duyệt + task Resolved của team theo TRIỆU CHỨNG thành các quy trình; Sonnet viết từng quy trình (các bước kiểm theo thứ tự, nguyên nhân hay gặp + cách xử lý + tiền lệ, khi nào chuyển người). Lưu `data/playbooks.json` ở trạng thái chờ duyệt; quy trình bạn đã duyệt/bỏ không bị ghi đè.
- Duyệt ở tab **Bài học → Quy trình theo loại lỗi**. Chỉ quy trình đã duyệt được dùng.
- Khi phân tích: Lễ tân chọn tối đa 2 quy trình khớp triệu chứng; Chuyên gia nhận toàn bộ quy trình, làm đủ các bước và ghi `playbook.steps` trong JSON (bước không áp dụng: "n/a"; không khớp: fits=false và làm như bình thường); Kiểm định đối chiếu bước bị bỏ có thể đổi kết luận. Thẻ task hiện "Quy trình: … · làm x/y bước".
- Prompt Claude dài hơn ~96 KB đi qua stdin (giới hạn một tham số dòng lệnh 128 KB).

## Độ chắc theo căn cứ (từ 30/11/2026)

`lib/confidence.mjs`: app tự đặt `confidence` từ căn cứ, không dùng mức model tự chấm (giữ ở `modelConfidence` để so). high chỉ khi không còn gì mở; một lý do "medium" là medium; một lý do "low" là low:
- low: Kiểm định đánh giá kết luận sai, hoặc có khẳng định sai.
- medium: chưa qua Kiểm định; khẳng định chưa chắc (config/app/platform/workaround/plan); Kiểm định phải sửa nguyên nhân/cách xử lý hoặc ≥3 khẳng định; Kiểm định không liệt kê khẳng định nào; thiếu quyền truy cập; lỗi storefront chưa kiểm store; câu trả lời chưa xác minh; bỏ bước quy trình; soát comment bỏ ≥2 câu; kết luận đổi qua chat sau Kiểm định.
- Làn nhanh (không Kiểm định): high chỉ khi mọi câu trả lời verified.
Thẻ task ghi "độ chắc (theo căn cứ): … vì …" và mức model tự chấm nếu khác; chạy thử/tự đăng dùng mức theo căn cứ.

### Tái hiện lỗi trước khi kết luận (30/11/2026)

`lib/repro.mjs` đọc một lần cho mọi nơi: task không phải câu hỏi chỉ "đã tái hiện" khi `reproduced` là `yes` (có lần kiểm store/admin thật hoặc ảnh store) hoặc `log` (có mục Sentry), và Kiểm định không nghi ngờ.
- **Độ chắc**: chưa tái hiện (no/blocked/not-needed/không ghi) hoặc Kiểm định chưa xác nhận → tối đa medium; ghi `yes`/`log` mà không có lần kiểm tương ứng, hoặc Kiểm định đánh sai → low.
- **Kiểm định**: luôn thêm claim "Đã tái hiện lỗi…", đối chiếu `reproduced.how` với `checks`; tự tái hiện được thì ghi `reproduced` mới (`by: "Kiểm định"`).
- **Biên tập**: chưa tái hiện → Root Cause viết "Nhiều khả năng …" + "Cần xác minh: …"; comment khẳng định chắc thì bị trả viết lại (`reproIssue`).
- **Cổng tự đăng** dùng cùng cách đọc; **thẻ task** có dòng "Tái hiện".

### Chưa chắc thì không gửi khách như điều chắc chắn (02/12/2026, sau 6212)

- **Code mới chưa chắc đã deploy** (`CLAIM_RULES` "app (code mới)" + Kiểm định): hành vi dựa vào commit merge trong ~30 ngày, hoặc chưa có tag release, thì phải kiểm đã deploy chưa. Không kiểm được thì thành claim "… đã chạy trên production" ở mức unsure.
- **Phụ thuộc** (Kiểm định): câu trả lời hoặc phương án đúng/sai tuỳ vào một claim unsure thì chính nó cũng unsure (`verified: false`), kèm `needs` ghi điều cần xác nhận trước khi gửi khách.
- **Phần gửi khách** (Biên tập): bản EN không được chứa điều dựa vào claim unsure. Hoặc viết có điều kiện ("once our team confirms…"), hoặc bỏ và ghi trong Result "Chờ … xác nhận … rồi mới gửi khách".
- **Soát comment**: đối chiếu riêng phần EN với các claim unsure.

### Ẩn popup trước khi chụp ảnh bằng chứng (03/12/2026, sau 6222)

`OVERLAY_JS` (`lib/trial.mjs`) ẩn bằng `display:none` trong tab thử: không bấm gì và không gửi request. Phần tử BSS, chỗ cần chụp và dòng chú thích của app không bao giờ bị ẩn.
- Bắt thêm popup khuyến mãi (`popup`, `klaviyo`, `privy`, `omnisend`, `attentive`, `alertdialog`), lớp nền tối phủ >60% màn hình, và hộp `fixed` nằm giữa màn hình (>6% diện tích). Header hoặc thanh dính ở mép không bị ẩn.
- Ảnh được chụp trước và sau khi thêm code, cả hai lần đều xử lý như sau:
  - lần chạy đầu để lại một observer, ẩn tiếp những popup hiện muộn (sau vài giây hoặc khi cuộn);
  - ngay trước lúc chụp, chờ 1,2 giây rồi chạy lại một lần.
- Luật chụp của Chuyên gia (chrome-devtools) cũng nêu thêm popup khuyến mãi và lớp nền, và yêu cầu kiểm lại ngay trước khi chụp.

## Độ chính xác: deploy, lời khách kể, version (từ 08/12/2026)
Rút từ lần chấm mù 4 task question (6281, 6254, 6186, 6180): chỗ app hay trượt là không biết version store, tin lời khách về cấu hình, và rào "chưa xác nhận đã deploy" cả với tính năng có từ lâu.
- Luật deploy (`CLAIM_RULES` "app (code mới)", `REVIEW_RULES`): chỉ rào khi commit ĐẦU TIÊN đưa hành vi vào (git log -S) mới trong ~30 ngày, chưa nằm trong tag release, hoặc phương án dựa vào thay đổi hành vi gần đây. Tính năng có từ lâu thì không rào; Kiểm định sửa nếu phân tích lỡ rào.
- Lời khách kể về cấu hình là lời kể: phải đối chiếu rule/admin/hồ sơ store. Chưa đọc được thì chia theo khả năng "nếu rule là A… nếu B…", ghi cần xem gì, không khuyên đổi setting theo lời kể. Kiểm định chấm claim đó "unsure".
- Version v3/v5 và gói: câu trả lời khác nhau theo version thì dùng đúng nhánh theo hồ sơ store; không có version thì chia theo version.
- Hồ sơ store (`profileText`) luôn có dòng PHIÊN BẢN (biết hoặc chưa biết) và dòng CHƯA BIẾT (rule cụ thể phải đọc admin), kể cả khi không đọc được storefront.
- Chưa làm: bộ chấm mù (`lib/evaluate.mjs`) vẫn không nạp hồ sơ store, nên điểm chấm mù thấp hơn khi chạy thật.


## Kiểm chứng trên dev store (từ 08/12/2026)
Câu hỏi dạng "nếu dùng version/module X thì …" hoặc workaround chưa ai thử: Chuyên gia/Kiểm định được THỬ thật trên store dev của bạn thay vì ghi "chưa test".
- Setting `devStore` (nút "Dev store: Tắt/Bật" trên đầu trang, `data/settings.json`), mặc định TẮT.
- Trước mỗi phân tích (`lib/devstore.mjs` `checkDevEnv`): cổng 4021/4066/4020, storefront `dev-bac-dv-store.myshopify.com` đọc được (version, gói, module), monorepo local đang ở nhánh/commit nào, trễ bao nhiêu commit so với origin/master. Môi trường hỏng → prompt ghi "KHÔNG dùng được", Chuyên gia ghi "chưa kiểm trên dev store" và không đoán; không đặt cờ guard.
- Quyền ghi: chỉ khi môi trường chạy mới đặt env `BOSS_GUARD_DEVSTORE=1` cho các phiên có tool (Chuyên gia, Kiểm định, hỏi app khác). Hook `~/.claude/hooks/boss-browser-guard.py` (sửa 08/12, bản gốc ở scratchpad `boss-browser-guard.py.bak-20261208`) chỉ cho `app_mode_check` bỏ qua đúng `dev-bac-dv-store` (admin.shopify.com/store/dev-bac-dv-store…, dev-bac-dv-store.myshopify.com); `dev-bac-dv-store-1`, ridgewood, store khách vẫn chặn. Mọi thao tác ghi vẫn vào `actions.jsonl` (PostToolUse).
- Kết quả: `analysis.devStoreChecks` [{question, setup, result, restored}]; thẻ hiện mục "Dev store". Lần thử `restored:false` hạ độ chắc xuống medium. Kiểm định coi đó là căn cứ cho claim `app`/`workaround` (ghi "dev store, commit X"), không phải bằng chứng production hay cấu hình store khách; check "dev store" không tính vào `checks` kiểm store khách (`storeChecked`).
- Giới hạn: chỉ kiểm được version/gói mà dev store đang chạy; code là bản máy local nên có thể khác production.

## Vào storefront có password bằng Preview (từ 08/12/2026)

Không có password của storefront (description, comment, Crisp đều không) thì Chuyên gia vào admin khách → Online Store → Themes → "Preview store" (hoặc "…" của theme → Preview). Shopify mở storefront bằng phiên admin, cookie giữ cho các trang sau.

- Hook `~/.claude/hooks/boss-browser-guard.py` (chế độ app) có ngoại lệ hẹp: chỉ `click`, chỉ trang danh sách Themes (`/store/<handle>/themes`), chỉ nút nhãn Preview hoặc nút mở menu theme ("Click for more theme actions"). Nhãn lấy từ `take_snapshot` ngay trước. Customize, Publish, Edit, mọi trang admin khác vẫn bị chặn.
- Cần tài khoản Chrome có quyền vào admin store đó. Không có quyền thì vẫn cần password (`needsAccess`).
- Thử thủ công: `python3 -I` với script kiểm trong scratchpad (15 trường hợp). Bản sao hook trước khi sửa: `scratchpad/boss-browser-guard.py.bak-preview`.

## Comment tham khảo và đo độ chính xác (từ 14/12/2026)

Mục đích: đo app đúng bao nhiêu % so với việc bạn tự làm trong Claude CLI.

- **Tự phân tích** (`autoAnalyze`): task mới giao cho bạn được phân tích ngay.
- **Comment tham khảo** (nút "Comment tham khảo" ở đầu trang, `autoReference` trong `data/settings.json`): sau khi phân tích xong (mặc định 10 phút, `AUTO_REFERENCE_DELAY_MIN`; bấm **Chặn** trên thẻ để dừng), app đăng một comment lên task, đầu comment có dòng "⚠️ Bản tham khảo do AI (Phòng Support) tự phân tích, chưa được người kiểm. Chỉ để tham khảo và đánh giá AI, không gửi nguyên văn cho khách." kèm độ chắc. Đăng cho mọi task có comment đúng template (độ chắc thấp vẫn đăng, ghi rõ trong dòng đầu); tối đa 15 comment/ngày.
  - Comment này **không phải comment của bạn**: không đổi status, không log time, không đổi `it.comment`; luồng duyệt và học cũ giữ nguyên. Lưu ở `it.reference` (`lib/reference.mjs`). Phân tích lại không đăng lại.
- **So sánh khi Resolved** (`lib/accuracy.mjs`, `data/accuracy.json`): mỗi 15 phút app đọc trạng thái các task đã đăng comment tham khảo. Task sang Resolved/Cancel: đọc comment cuối của bạn (comment của bạn không có dòng đánh dấu), Claude (Sonnet, không tool, khoảng $0,05) chấm riêng **nguyên nhân**, **phương án** (khớp / một phần / khác / không so được) và **dùng được không** (nguyên / sửa nhẹ / viết lại / nguy hiểm). Task đóng mà bạn không có comment nào khác thì "không có chuẩn", không tính.
  - ĐÚNG = nguyên nhân và phương án đều khớp, và bản AI dùng nguyên hoặc sửa nhẹ. SAI = khác hẳn hoặc nguy hiểm. Còn lại "đúng một phần".
- **Trang**: tab "Độ chính xác" (riêng, cạnh tab Báo cáo): bảng theo loại task (đã chấm, đúng, một phần, sai, % đúng, % khớp nguyên nhân, % khớp phương án, % dùng được, số lần AI báo high mà sai), từng task kèm lý do, nút "App đúng" / "App sai" để bạn chốt lại. Một loại cần ít nhất 15 task đã chấm mới đủ mẫu.
- **Lưu ý khi dùng**: làm xong và comment xong rồi mới đọc bản của app, nếu không số đo bị lệch. API: `GET /api/accuracy`, `POST /api/accuracy/<KEY>/override {verdict: correct|incorrect|null}`, `POST /api/accuracy/refresh`.

### Code DevHub trong comment tham khảo và khi chấm (từ 14/12/2026)
- Comment tham khảo kèm khối `<pre><code>` là code DevHub mà Chuyên gia soạn, ghi rõ "chưa chạy trên store khách, chưa được người duyệt". Không ghi gì vào DevHub.
- Khi task Resolved, bước chấm đọc lịch sử DevHub của store (phiên bản trong khoảng thời gian task, commit message có mã task hoặc do bạn lưu), lấy khối có marker `// [KEY] … START/END` hoặc các dòng mới so với phiên bản trước, rồi cho judge so với code AI. Kết quả: mục `code` (match/partial/differ/ai-only/mine-only/na), cột "Code khớp" trên bảng. `code: differ` coi như sai.
- Khi comment của bạn mơ hồ, judge gắn `standard: vague` và task đó **không tính đúng hay sai**: đếm riêng ở cột "Không so được" và loại khỏi % đúng. Override của bạn vẫn có hiệu lực.
- Nguồn chuẩn thứ hai: `lib/clisession.mjs` đọc các phiên Claude CLI của bạn (`~/.claude/projects/-home-bss-group-BSS`, bỏ phiên `claude -p` của app) có nhắc mã task từ lúc đăng comment tham khảo, lấy tin nhắn của bạn, lệnh, gọi devhub_write/comment. Judge dùng làm bằng chứng khi comment không nói rõ; không có comment nhưng có phiên CLI thì vẫn chấm. Ghép theo mã `SBCB2BBS-xxxx`, nên phiên không nhắc mã thì không được dùng.
- Điểm % từng task (`scoreOf` trong `lib/accuracy.mjs`): trung bình nguyên nhân, phương án và (khi một bên có code) code; khớp = 100%, một phần = 50%, còn lại 0%. Nguy hiểm = 0%. Bạn chốt đúng = 100%, sai = 0%. Chuẩn mơ hồ thì không có điểm. Cột "Điểm TB" trên bảng là trung bình các task đã chấm.

### Dừng để bạn đăng nhập (từ 14/12/2026)
- **Kiểm tra trước khi phân tích** (`lib/logins.mjs`): Chrome riêng (cổng 9333) mở thử Sentry (API), Gmail, Shopify Dev Dashboard, chỉ đọc nơi trang kết thúc (bị đẩy sang trang đăng nhập = đã đăng xuất), rồi đóng tab. Có đăng xuất thì task vào trạng thái **"Chờ bạn đăng nhập"**, chưa tốn tiền phân tích, có thông báo. Chrome không nối được thì không chặn. Kết quả sạch được nhớ 5 phút. Tắt bằng `SKIP_LOGIN_CHECK=1`.
- **Dừng giữa chừng**: chuyên gia gặp trang đăng nhập của Sentry/Gmail/Partners thì dừng ngay, ghi `needsAccess` kind `sentry-login` | `gmail-login` | `partners-login`; Kiểm định và Biên tập không chạy trên bản thiếu. Task chuyển "Chờ bạn đăng nhập", giữ phiên.
- **Đã đăng nhập, làm tiếp**: kiểm lại; nếu đã đăng nhập thì chuyên gia tiếp tục **đúng phiên đã dừng**, rồi Kiểm định, Biên tập chạy như thường (chi phí hai lần cộng lại). "Chạy không cần đăng nhập" bỏ qua kiểm tra và không dừng nữa. `admin-login` của store khách (xin quyền collaborator) giữ luồng cũ.
