# Việc giao Antigravity (user giám sát trong Antigravity IDE)

Muse guide, Antigravity code, Muse QC. Đọc README.md + docs/GPT-GUIDE.md trước.

Ưu tiên tiếp theo, theo thứ tự:
1. Nâng cấp capture macOS sang ScreenCaptureKit (ẩn cursor, audio hệ thống),
   xin quyền Screen Recording đúng cách, hướng dẫn relaunch sau khi cấp quyền.
2. Camera spring + dead-zone, cursor One-Euro + khóa điểm click, cursor vector.
3. Export bằng compositor (wgpu) + FFmpeg sidecar: nền/padding/bo góc/bóng đổ
   và ripple tròn trong file xuất, khớp preview.
4. Capture Windows: Windows Graphics Capture + Raw Input + WASAPI loopback.
5. Webcam PiP, phụ đề tiếng Việt.

Luật: không nướng cursor vào video gốc; metadata click/cursor lưu riêng;
preview và export dùng chung thuật toán; build + chạy thử thật sau mỗi phần;
không commit file quay/node_modules/target.
