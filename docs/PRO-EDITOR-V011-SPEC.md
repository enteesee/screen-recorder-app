# Spec v0.1.1 — nhánh feature/pro-editor-v011

App Tauri 2 + React/TS. Giữ nguyên phong cách UI đẹp hiện tại (dark, gradient, panel phải, timeline dưới), chỉ thêm tính năng. Không phá vỡ tính năng cũ: quay thật, zoom theo click, ripple, aspect 16:9/9:16/1:1, GIF, trim, cursor smoothing, camera ổn định. Code phải build được: `npm run build` (tsc + vite) sạch lỗi. Rust phải hợp lệ cú pháp (cargo check nếu chạy được trên Linux; code Windows/macOS đặt sau cfg đúng).

## 1. Tên app tiếng Anh
- productName, window title, index.html title, README heading: "Smart Screen Recorder".
- shortDescription/longDescription tiếng Anh ngắn gọn. Version 0.1.1 (package.json, tauri.conf.json, Cargo.toml).
- UI: tiêu đề/header hiển thị "Smart Screen Recorder". Các nhãn mới viết tiếng Anh ngắn gọn, nhất quán.

## 2. Chọn màn hình + kéo vùng ROI để quay
- Backend command `list_monitors` trả danh sách màn: id, name, x, y, width, height, primary, scale. Windows: EnumDisplayMonitors/GetMonitorInfoW (cfg windows). macOS: CGGetActiveDisplayList + CGDisplayBounds (cfg macos, FFI như code hiện có). Linux/khác: trả 1 màn giả lập từ screen_size để UI không vỡ.
- `start_recording` nhận thêm tham số tùy chọn: monitor_id, roi {x,y,width,height} theo tọa độ chuẩn hóa 0..1 trong màn đã chọn (null = toàn màn). Tương thích ngược khi không truyền.
- Windows capture (capture/windows.rs): chọn đúng monitor theo id/index thay vì luôn primary; nếu có ROI thì crop frame theo ROI khi ghi (hoặc ghi vùng ROI bằng cách cắt texture/frame trước encode — chọn cách đơn giản nhất mà đúng, ghi rõ trong code comment). Tọa độ cursor/click ghi vào metadata phải chuẩn hóa theo ROI (0..1 trong vùng quay), click ngoài ROI bỏ qua hoặc clamp — chọn bỏ qua click ngoài, cursor clamp vào biên.
- macOS helper sck-record.swift: nhận tham số display id + crop rect (SCStreamConfiguration sourceRect) nếu khả thi; nếu không chắc API, vẫn nhận tham số và áp sourceRect theo points. Cursor logger trong lib.rs: chuẩn hóa theo ROI + offset màn đã chọn.
- UI: nút "Select area" mở overlay toàn cửa sổ app mô phỏng màn đã chọn (tỉ lệ đúng), kéo chuột khoanh vùng, hiện kích thước px ước tính, nút "Full screen" để bỏ ROI, dropdown chọn màn (Monitor 1/2... kèm độ phân giải, đánh dấu Primary). Vùng đã chọn hiển thị khung + nút xóa. Khi bấm Record thì truyền monitor + ROI xuống backend.

## 3. Progress bar khi xuất (ffmpeg)
- Backend export phát sự kiện Tauri `export-progress` {percent: 0..100, frame, total_frames} trong lúc compositor/ffmpeg chạy (tính theo frame đã xử lý / tổng frame). export_video nhận AppHandle để emit. Throttle emit (mỗi ~1% hoặc 100ms).
- UI: thanh progress bar đẹp hiện % + trạng thái "Exporting… 42%" khi đang xuất, ẩn khi xong/lỗi, dùng listen từ @tauri-apps/api/event. Không chặn UI.

## 4. Config FPS + nén nhẹ
- ExportOptions thêm: fps (24/30/60, mặc định 60 MP4, GIF giữ 15), quality preset: "high" | "balanced" | "small" ánh xạ CRF + preset x264 (vd high: crf 18 preset medium; balanced: crf 23 preset fast; small: crf 28 preset veryfast + giới hạn chiều rộng tối đa 1280 nếu lớn hơn). Áp thật vào lệnh ffmpeg trong export.rs (thay crf/preset/fps cứng hiện tại).
- UI: select FPS + select Quality trong panel xuất, kèm gợi ý dung lượng tương đối (High/Balanced/Small — file nhẹ hơn).

## 5. Style chuột
- ExportOptions thêm cursor_style: "mac" (hiện tại) | "windows" (mũi tên trắng viền đen kiểu Windows) | "dot" (chấm tròn) | "ring" (vòng tròn), cursor_size (hệ số 0.75/1/1.5/2 hoặc slider), highlight_color (hex) cho ripple.
- export.rs vẽ cursor theo style trong compositor (sửa hàm vẽ cursor hiện tại, giữ supersampling/sắc nét, click press effect). Preview React vẽ tương ứng (SVG/CSS) để khớp.
- UI: select style, slider size, color input cho highlight.

## 6. Chèn text theo thời điểm timeline
- Kiểu TextOverlay {id, text, start, end, x, y (0..1 trong khung video), font_size, color, bg (nền mờ bật/tắt)}.
- UI: nút "Add text" thêm text tại thời điểm playhead hiện tại (mặc định hiện 3s), danh sách text overlay sửa được: nội dung, start/end (số giây), vị trí preset (top/center/bottom + trái/giữa/phải hoặc x/y slider), cỡ chữ, màu, xóa. Marker trên timeline cho từng text. Preview hiện text đúng thời điểm khi phát/tua.
- Export: truyền text_overlays xuống backend; compositor vẽ text lên frame trong khoảng start..end (kể cả khi trim: trừ trim_start). Vẽ chữ trong Rust không thêm crate nặng nếu tránh được: dùng font bitmap tối giản tự vẽ? Ưu tiên: nếu đã có cách render chữ (kiểm tra export.rs) thì dùng; nếu không, dùng ffmpeg drawtext filter với font hệ thống (Windows: C:/Windows/Fonts/arial.ttf, macOS: /System/Library/Fonts/Helvetica.ttc, Linux DejaVu) — escape text đúng. Chọn cách chạy được cả preview lẫn export khớp nhau tương đối. Ghi rõ cách làm trong báo cáo.

## 7. Tick hiện chuột
- cursor_visibility: "always" | "click-only". Click-only: chỉ hiện cursor trong cửa sổ quanh click (vd từ 0.35s trước đến 0.8s sau click, fade in/out mượt), ripple vẫn hiện. Áp cả preview + export.
- UI: checkbox/radio "Show cursor only on click".

## Nghiệm thu
- npm run build sạch. cargo check nếu môi trường cho phép (ghi rõ nếu thiếu lib hệ thống Linux).
- Không commit node_modules/dist/target. Không sửa main. Báo cáo: file đổi, cách làm ROI/text/progress, giới hạn chưa test Windows/mac thật.
