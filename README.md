# 连段成篇 · Ôn thi Viết Thư tín Thương mại Tiếng Trung (30分)

Ứng dụng web ôn tập và chấm thi dạng bài **连段成篇 (Sắp xếp đoạn văn thành bức thư hoàn chỉnh - 30 điểm)** môn Viết Thư tín Thương mại Tiếng Trung (商务汉语信函), hỗ trợ lưu trữ cơ sở dữ liệu đơn giản (SQLite) và quản lý kho giáo trình đầy đủ (**Thêm / Xem / Sửa / Xóa / Sao lưu JSON**).

## Tính năng chính

- **Kho Giáo Trình (Lưu DB bền vững)**:
  - Lưu trữ các bài thư mẫu trực tiếp vào **SQLite** (`data/onthi.db`, dùng `node:sqlite` tích hợp sẵn trong Node.js, tự động dự phòng sang JSON file nếu môi trường không có `node:sqlite`, và fallback `LocalStorage` khi mở tĩnh).
  - **Tìm kiếm & lọc** theo tên bài, loại thư (`询盘信`, `报盘信`, `订货信`, `索赔信`, `邀请函`, ...), hoặc nội dung chữ Hán.
  - **Sửa giáo trình**: Chỉnh sửa trực tiếp tên bài, phân loại, nội dung 6 đoạn và nhãn vai trò (`标题`, `称呼`, `正文`, `祝颂语`, `落款`, `日期`, `落款与日期`) ngay từ Kho Giáo Trình hoặc cửa sổ Xem mẫu.
  - **Xóa giáo trình**: Xóa bài khỏi kho và đồng bộ cập nhật DB với hộp thoại xác nhận.
  - **Sao lưu / Nhập đề JSON**: Xuất toàn bộ kho đề ra file `.json`, nhập hàng loạt, hoặc đồng bộ dữ liệu cũ từ `LocalStorage` lên DB chỉ với 1 lần bấm.
- **Thêm & Tự động tách 6 đoạn**:
  - Dán nguyên văn bức thư từ giáo trình, tự động nhận diện cấu trúc `标题 (1) – 称呼 (1) – 正文 (3) – 落款与日期 (1)` (hoặc bỏ `标题` để dành 4 đoạn cho `正文`) và tách thành đúng 6 đoạn mà không làm thay đổi nội dung gốc.
- **Phòng Thi (30分 = 5分 × 6)**:
  - **Chế độ 1 — Sắp xếp nhanh**: Điền số thứ tự (1–6) vào ô trống bên cạnh từng đoạn (các đoạn giữ nguyên vị trí, không tự nhảy), tính giờ và chấm điểm theo từng vị trí.
  - **Chế độ 2 — Thi thử 答题卡**: Nhìn đề xáo trộn bên trái, tích đánh dấu đoạn đã chép, gõ lại chữ Hán theo 6 vị trí và nhập dãy số thứ tự (`写出序号`), chấm điểm tự động bằng thuật toán **LCS Character Diff** tô màu từng chữ đúng/sai/thiếu.
  - Hiển thị **Đáp án chuẩn định dạng Thư tín Thương mại (标准格式)** sau khi nộp bài.

## Cấu trúc dự án

```text
.
├── data/               # Thư mục lưu file SQLite DB (onthi.db)
├── public/
│   ├── index.html      # Giao diện chính (Tailwind CSS CDN + 4 màn hình)
│   ├── styles.css      # CSS tùy chỉnh cho bố cục đề thi & kéo thả
│   ├── splitter.js     # Thuật toán tách đoạn thư tín chuẩn 5 thành phần (6 đoạn)
│   └── app.js          # Logic frontend, API client & bộ chấm điểm LCS
├── src/
│   └── db.js           # Tầng DB đơn giản (node:sqlite + fallback JSON)
├── tests/
│   └── app.test.js     # Bộ test API & DB dùng node:test
├── server.js           # HTTP server tĩnh + REST API (/api/letters)
├── package.json
├── .gitignore
└── README.md
```

## Yêu cầu & Cài đặt

- **Node.js >= 22.5.0** (khuyến nghị Node 24+, không cần cài đặt thêm thư viện ngoài / `node_modules`).

### Chạy ứng dụng

```bash
npm start
```

Mặc định server chạy tại `http://127.0.0.1:3000` (có thể đổi qua biến môi trường `PORT` và `HOST`).

### Chạy kiểm thử (Tests)

```bash
npm test
```

## REST API

- `GET /api/health` — Kiểm tra trạng thái server & DB engine (`sqlite` / `json`).
- `GET /api/letters` — Lấy danh sách toàn bộ giáo trình trong kho.
- `GET /api/letters/:id` — Lấy chi tiết một giáo trình.
- `POST /api/letters` — Thêm giáo trình mới (yêu cầu `title` và đủ 6 `segments`).
- `PUT /api/letters/:id` — Cập nhật / sửa giáo trình trong kho.
- `DELETE /api/letters/:id` — Xóa giáo trình khỏi kho.
- `POST /api/letters/import` — Nhập nhiều giáo trình từ mảng JSON.

## Đẩy dự án lên GitHub

```bash
git add .
git commit -m "Build Chinese exam practice app with SQLite DB and CRUD"
git branch -M main
git remote add origin https://github.com/<username>/<repo-name>.git
git push -u origin main
```
