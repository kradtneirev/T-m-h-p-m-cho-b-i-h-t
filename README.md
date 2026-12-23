🎸 Tìm Hợp Âm Nhanh Siêu Cấp
Extension Chrome giúp tự động nhận diện bài hát đang phát trên YouTube/Spotify và mở ngay tab Hợp Âm Chuẩn tại màn hình chính.

✨ Tính năng nổi bật
AI-Powered: Sử dụng Gemini API để phân tích tiêu đề cực chuẩn, nhận diện được cả Mashup, Liên khúc và các video Concert khó nhằn.

Cơ chế dự phòng (Fallback): Tự động chuyển sang Regex nếu API lỗi hoặc hết quota.

Customizable: Tự thêm luật ngoại lệ (Exceptions) cho các bài hát đặc thù mà không cần sửa code.

Tìm nhiều trang: Tìm lần lượt trên Hợp Âm Chuẩn → Hợp Âm Việt → Ultimate Guitar. Trang trước không có bài khớp thì tự chuyển sang trang sau; không trang nào có thì quay về kết quả tìm kiếm của Hợp Âm Chuẩn để bạn tự chọn.

Smart Scrolling: Tự động cuộn trang web Hợp Âm Chuẩn xuống đúng vị trí phần lời và hợp âm để bạn cầm đàn là chơi ngay.

Chống chọn nhầm: Thuật toán chấm điểm thông minh, tự động "ngậm miệng" nếu không tìm thấy bài hát chính xác thay vì chọn bài bậy.

🚀 Cách cài đặt cho nhà phát triển
Clone dự án này về máy.

Mở Chrome, truy cập chrome://extensions/.

Bật Chế độ dành cho nhà phát triển (Developer mode) ở góc trên bên phải.

Nhấn Tải tiện ích đã giải nén (Load unpacked).

Chọn thư mục chứa dự án này.

⚙️ Cấu hình API Key
Nhấn vào icon của extension trên thanh công cụ, chọn Tùy chọn (Options).

Lấy API Key miễn phí tại Google AI Studio.

Dán Key vào ô cài đặt và nhấn Lưu, rồi bấm Kiểm tra AI để chắc chắn key chạy được.

Ô Model có thể để trống: extension tự thử gemini-3.5-flash-lite, gemini-3.6-flash, gemini-3.1-flash-lite. Khi AI lỗi, icon hiện chữ "AI!" và trang Tùy chọn ghi rõ lý do (key sai, hết lượt miễn phí, model ngừng...).

🛠 Cách đóng góp ngoại lệ (Local)
Nếu bạn thấy bài hát nào đó nhận diện sai, hãy vào phần Tùy chọn (Options) của extension:

Nhập các từ khóa nhận diện trên YouTube (phân cách bằng dấu phẩy).

Nhập tên bài hát và ca sĩ chuẩn mà bạn muốn tìm kiếm.

Nhấn Thêm ngoại lệ.

🧪 Chạy test
Cần Node 18+: node tests/run-tests.js (giả lập Chrome, không cần mở trình duyệt).
