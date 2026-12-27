# DocFix PDF

Ứng dụng Windows sửa lỗi trang PDF scan: xóa vạch đen hai mép, đường kẻ ngang qua dấu mộc đỏ, đường kẻ tím và đốm mực. Giữ nguyên lớp OCR và cấu trúc PDF/A. Sửa từng file hoặc cả thư mục (kết quả ghi sang thư mục mới, file gốc không đổi).

- `npm install`, rồi `npm start` để chạy thử
- `npm run dist` để tạo bộ cài trong `release/`

Thuật toán sửa ảnh nằm ở `src/lib/imageRepair.ts`, phần đọc và ghi PDF ở `src/lib/pdfProcessor.ts`, phần gọi Gemini ở `electron/gemini.ts`.

Xử lý thư mục nằm ở `src/components/FolderBatch.tsx`, các luồng sửa ảnh ở `src/lib/repairPool.ts`, giao diện mùa và lễ hội ở `src/themes/`.
