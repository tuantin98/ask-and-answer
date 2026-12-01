# Ask & Answer – Real-time Q&A / Quiz App

Ứng dụng thi trả lời câu hỏi thời gian thực (lấy cảm hứng từ Buzzin.live), cho phép người chơi gửi **câu trả lời dạng văn bản**. Server đo thời gian phản ứng tính từ lúc Host bấm "Mở câu hỏi".

- **Backend:** Node.js + Express + Socket.io
- **Frontend:** HTML/CSS/JavaScript thuần (không cần build)
- **Dữ liệu:** lưu trong bộ nhớ server (mất khi tắt server)

## Cài đặt & chạy

Yêu cầu: Node.js 18 trở lên (kiểm tra bằng `node -v`).

```bash
npm install
```

```bash
npm start
```

(tương đương `node server.js`; dùng `npm run dev` để tự khởi động lại khi sửa code)

Mở trình duyệt:

| Vai trò | Địa chỉ |
|---|---|
| Host (người ra đề) | http://localhost:3000/host |
| Player (người chơi) | http://localhost:3000/ |

Đổi cổng: `PORT=4000 npm start` (PowerShell: `$env:PORT=4000; npm start`).

### Chơi với điện thoại cùng mạng Wi-Fi
1. Xem IP máy tính: `ipconfig` (Windows) → dòng *IPv4 Address*, ví dụ `192.168.1.10`.
2. Người chơi mở `http://192.168.1.10:3000/` (có thể gửi link `http://192.168.1.10:3000/?room=MÃPHÒNG` để điền sẵn mã).
3. Nếu không vào được, cho phép Node.js qua Windows Firewall.

## Đưa lên online (Render)

Repo có sẵn [`render.yaml`](render.yaml) để deploy lên [Render](https://render.com) (gói Free, region Singapore).

1. Đăng nhập Render bằng tài khoản GitHub.
2. **New → Blueprint** → chọn repo này → **Apply**. Render tự đọc `render.yaml`, chạy `npm ci` rồi `npm start`.
3. Khi deploy xong sẽ có link dạng `https://ask-and-answer-xxxx.onrender.com`:
   - Host: `https://…onrender.com/host`
   - Player: `https://…onrender.com/`
4. Mỗi lần push lên nhánh `main`, Render tự deploy lại.

Lưu ý:
- **Gói Free tự ngủ** sau khoảng 15 phút không có truy cập; lần mở đầu tiên mất 30–60 giây để khởi động. Nên mở trang trước buổi chơi vài phút.
- Phòng và đáp án nằm trong RAM: server **ngủ, khởi động lại hoặc deploy lại** thì mọi phòng đều mất.
- Chỉ chạy **1 instance** (không bật scale), vì các phòng không được chia sẻ giữa nhiều server.

## Ngôn ngữ

Cả trang Người chơi và Host có ô chọn ngôn ngữ ở góc trên bên phải: **Tiếng Việt**, **English**, **Français**. Lựa chọn được lưu trên trình duyệt; lần đầu truy cập sẽ theo ngôn ngữ của trình duyệt (mặc định Tiếng Việt). Mỗi người chọn ngôn ngữ riêng, không ảnh hưởng người khác.

Thêm/sửa bản dịch trong `public/js/i18n.js`. Server chỉ trả về mã lỗi (vd. `nameTaken`), client tự dịch.

## Cách chơi
1. Host mở `/host` → bấm **TẠO PHÒNG** → đọc mã phòng cho người chơi.
2. Người chơi nhập mã phòng + họ tên → **VÀO PHÒNG**. Ô trả lời bị khóa, hiển thị "Đang chờ Host mở câu hỏi...".
3. Host chọn dạng câu hỏi: **Tự luận** (người chơi tự viết) hoặc **Trắc nghiệm**. Với trắc nghiệm, Host phải điền 2–8 lựa chọn (dòng trống được bỏ qua), đánh dấu đáp án đúng, và có thể cho phép chọn nhiều đáp án. Host nhập nội dung câu hỏi (không bắt buộc, tối đa 2000 ký tự) hoặc đọc câu hỏi, rồi bấm **MỞ CÂU HỎI** → người chơi thấy câu hỏi và ô trả lời được mở. Nội dung không sửa được cho đến khi **XÓA LƯỢT**.
4. Với câu trắc nghiệm, người chơi chọn đáp án rồi bấm **GỬI**; đáp án đúng chỉ được gửi tới người chơi khi Host khóa câu hỏi. Với câu tự luận, người chơi chọn dạng trả lời rồi nhập đáp án:
   - **Văn bản**: tối đa 500 ký tự, Enter để gửi, Shift+Enter để xuống dòng.
   - **Code**: tối đa 5000 ký tự, giữ nguyên thụt lề; Enter xuống dòng, Tab thụt lề (Esc rồi Tab để rời ô), Ctrl/Cmd+Enter để gửi. Code chỉ được hiển thị, không bao giờ được chạy.

   Bấm **GỬI** → ô khóa lại, hiện "Đã gửi thành công! Thời gian: X.XX giây". Bên dưới có mục **Câu trả lời của bạn** để xem lại các đáp án đã gửi trong câu hiện tại (vẫn còn khi tải lại trang; được xóa khi Host bấm XÓA LƯỢT). Mỗi người chỉ gửi 1 lần/câu.
5. Màn hình Host hiện câu trả lời ngay lập tức, người nhanh nhất ở trên cùng. Câu trả lời dạng code có nút **Sao chép**, code dài hơn 12 dòng được thu gọn.
6. **KHÓA / DỪNG** để tạm ngừng nhận đáp án; bấm **MỞ LẠI** để tiếp tục câu hiện tại (giữ nguyên danh sách đã trả lời, đồng hồ chạy tiếp). Câu trắc nghiệm không mở lại được vì khóa sẽ hiện đáp án đúng. **XÓA LƯỢT** là cách duy nhất để xóa câu hỏi, danh sách trả lời và chờ câu tiếp theo.

Host hoặc người chơi tải lại trang vẫn tự động vào lại phòng cũ. Phòng bị xóa sau 10 phút nếu Host rời đi.

## Cấu trúc thư mục

```
├── server.js            # Express + Socket.io, toàn bộ logic phòng/lượt chơi
├── package.json
├── render.yaml          # Cấu hình deploy lên Render
└── public/
    ├── index.html       # Giao diện Player  (/)
    ├── host.html        # Giao diện Host    (/host)
    ├── css/style.css
    └── js/
        ├── i18n.js      # Bản dịch Tiếng Việt / English / Français + nút chọn ngôn ngữ
        ├── player.js
        └── host.js
```

## Các sự kiện Socket.io

| Sự kiện | Chiều | Mô tả |
|---|---|---|
| `host:create` | Host → Server | Tạo phòng, trả về mã phòng |
| `host:rejoin` | Host → Server | Lấy lại phòng sau khi tải lại trang |
| `host:start` | Host → Server | Mở câu hỏi mới kèm `question`, `type` (`free` hoặc `choice`), `options`, `correct`, `multiChoice` (lưu `startTime = Date.now()`), hoặc mở lại câu đang khóa (giữ đáp án, bỏ qua thời gian tạm dừng) |
| `host:lock` | Host → Server | Khóa/tạm dừng, không nhận đáp án nữa |
| `host:reset` | Host → Server | Xóa câu hỏi và đáp án, về trạng thái chờ |
| `player:join` | Player → Server | Vào phòng với mã + tên (tên không được trùng) |
| `player:answer` | Player → Server | Gửi đáp án `text` kèm `type` (`text` hoặc `code`), hoặc `choices` với câu trắc nghiệm; server tính `responseTime = (Date.now() - startTime) / 1000` |
| `round:state` | Server → Players | Trạng thái lượt (`idle` / `open` / `locked`) và nội dung câu hỏi |
| `host:answer` | Server → Host | Một đáp án mới (đẩy ngay khi nhận) |
| `host:snapshot` | Server → Host | Toàn bộ trạng thái phòng |
| `host:players` | Server → Host | Danh sách người chơi đang online |
| `room:closed` | Server → Players | Phòng đã đóng |

Thời gian phản ứng do **server** tính, nên không phụ thuộc đồng hồ máy người chơi và không thể gian lận từ phía client. Thời gian này có bao gồm độ trễ mạng của từng người chơi.
