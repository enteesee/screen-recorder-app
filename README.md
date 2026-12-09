# Quay Màn Hình Thông Minh

App quay màn hình + edit thông minh kiểu Screen Studio: quay màn hình, ghi lại
click và đường chuột theo timeline, tự zoom mượt vào vị trí click, thêm vòng
highlight quanh chuột, làm mượt chuyển động, xuất video MP4.

Chạy được trên **macOS và Windows**: giao diện editor dùng chung
(React/TypeScript), lõi native viết bằng Rust (Tauri 2), quay/xuất video bằng
FFmpeg.

## Tính năng hiện có

- Quay màn hình thật trên macOS (FFmpeg avfoundation, không dính con trỏ gốc),
  đồng thời ghi click + đường chuột thật theo timeline, lưu metadata JSON
  cạnh file video trong `~/screen-recorder-app/recordings/`.
- Editor tiếng Việt: preview có zoom tự động theo cụm click, vòng highlight
  khi click, làm mượt đường chuột, nền gradient, timeline có mốc click và
  đoạn zoom, thêm/xóa mốc zoom bằng tay, chỉnh độ zoom/thời lượng giữ
  zoom/kích thước highlight/mức làm mượt.
- Nạp video có sẵn, tạo video mẫu bằng FFmpeg để thử hiệu ứng.
- Xuất video MP4 thật bằng FFmpeg: crop/zoom mượt theo đoạn click + vòng
  highlight tại điểm click.

## Còn thiếu / lộ trình

- Windows: module capture đã tách riêng tại `src-tauri/src/capture/windows.rs`
  (Windows Graphics Capture + Raw Input + WASAPI), cần máy Windows/VM để
  triển khai và build bản Windows.
- macOS: nâng cấp ScreenCaptureKit native (frame GPU, audio hệ thống),
  hiện quay chưa có tiếng; export chưa vẽ lại con trỏ vector và chưa có
  background/padding trong file xuất (preview đã có).
- Webcam PiP, phụ đề tiếng Việt, ký số/notarization khi phân phối.

## Chạy dev trên Mac

Yêu cầu: Node 22, Rust (rustup), FFmpeg trong PATH hoặc `~/.local/bin/ffmpeg`.

```bash
npm install
npm run tauri dev
```

Lần đầu quay, macOS hỏi quyền **Screen Recording**: cấp quyền cho app trong
System Settings > Privacy & Security > Screen Recording rồi mở lại app.

## Build bản release trên Mac

```bash
npm install
npm run tauri build
```

File `.app` nằm trong `src-tauri/target/release/bundle/macos/`.

## Build Windows

Trên máy Windows (hoặc máy ảo Windows) cài Visual Studio Build Tools
(workload C++), Rust, Node 22, FFmpeg, rồi:

```powershell
npm install
npm run tauri build
```

## Kiến trúc

- `src/` — editor React/TypeScript (timeline, preview, hiệu ứng).
- `src-tauri/src/lib.rs` — lệnh native: thông tin nền tảng, quay màn hình,
  ghi click/chuột, tạo video mẫu, xuất video.
- `src-tauri/src/capture/` — lõi capture tách theo hệ điều hành
  (`macos.rs`, `windows.rs`).
- Nguyên tắc: không nướng con trỏ vào video gốc; metadata click/cursor lưu
  riêng để mọi hiệu ứng sửa được sau khi quay. Preview và export dùng chung
  thuật toán gom cụm click → đoạn zoom.
