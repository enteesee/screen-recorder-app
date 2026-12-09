# Guide kiến trúc (tham chiếu AI, 09/12/2026)

Nguồn: hỏi qua Antigravity CLI (agy) trên máy Muse trong lượt triển khai đầu.
Bước hỏi ChatGPT qua trình duyệt do parent agent phụ trách bổ sung nếu cần;
nội dung dưới đây đã được đối chiếu với RESEARCH.md và kiểm chứng bằng build thật.

## Điểm chính từ guide

1. **Kiến trúc 4 lớp**: capture engine Rust (trait chung, backend macOS/Windows),
   motion/compositor dùng chung preview+export, editor React, export orchestrator
   + FFmpeg sidecar. Project phi phá hủy: video gốc + events.jsonl + project.json.
2. **macOS**: ScreenCaptureKit là đích đến (ẩn cursor native, audio hệ thống,
   loại trừ cửa sổ app, VideoToolbox). Quyền TCC: Screen Recording
   (CGPreflight/CGRequest, thường phải relaunch sau khi cấp), Input Monitoring
   cho CGEventTap, Microphone khi bật mic. Ký Developer ID + notarization để
   quyền TCC không mất sau update.
3. **Windows**: Windows Graphics Capture (tắt cursor, tắt viền vàng, DPI
   PerMonitorV2), Raw Input + GetCursorPos cho tọa độ tuyệt đối, WASAPI
   loopback + mic 2 track, xử lý loopback im lặng bằng silence theo QPC.
4. **Đồng bộ timestamp**: một đồng hồ monotonic duy nhất (mach_continuous_time
   trên Mac, QPC trên Windows), neo t0 ở frame đầu, lưu PTS thật (VFR),
   chống trôi audio, tọa độ chuột chuẩn hóa 0..1.
5. **Auto zoom**: gom cụm click (Δt < 1.5–2s), lead-in trước click, hold sau
   click, pan mượt thay vì zoom out/in, critically damped spring, dead-zone
   55–65%, kẹp biên crop. Cursor: One-Euro/Catmull-Rom, khóa điểm click
   ±80ms, vẽ cursor vector + bóng, nhún khi nhấn, ripple highlight, tự ẩn
   khi đứng yên.
6. **Export**: tránh zoompan/crop FFmpeg cho toàn bộ hiệu ứng (jitter 1px,
   khó bo góc/shadow/ripple); chuẩn là GPU compositor (wgpu) render frame rồi
   pipe vào FFmpeg sidecar encode/mux. FFmpeg bản LGPL cho app thương mại.

## Áp dụng trong bản hiện tại

- Đã áp dụng: tách module capture theo OS, metadata click/cursor chuẩn hóa
  0..1 lưu JSON cạnh video, gom cụm click → đoạn zoom dùng chung thuật toán
  preview/export, lead-in + hold, easing smoothstep, kẹp tâm zoom, highlight
  ripple, làm mượt đường chuột, nền gradient + padding + bo góc + bóng đổ ở
  preview, quay không dính cursor gốc (avfoundation capture_cursor=0).
- Chưa áp dụng (lộ trình): ScreenCaptureKit native thay avfoundation, audio
  hệ thống/mic, spring camera + dead-zone, One-Euro + khóa điểm click,
  wgpu compositor cho export (hiện export bằng crop động + drawbox highlight
  của FFmpeg — chạy thật nhưng chưa mịn bằng compositor), Windows capture
  thật, ký số/notarization.
