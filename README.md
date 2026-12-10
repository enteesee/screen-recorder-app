# Smart Screen Recorder

Ứng dụng quay màn hình và biên tập video thông minh kiểu Screen Studio (giao diện tiếng Việt): quay màn hình độ nét cao không dính con trỏ gốc, ghi đồng bộ quỹ đạo chuột & cú click theo timeline, tự động zoom & lia máy (pan) mượt 60fps với bộ ổn định camera, hỗ trợ tỉ lệ khung xuất đa nền tảng, cắt đầu/cuối video, và xuất MP4 hoặc GIF chất lượng cao.

Chạy native trên **macOS và Windows**: giao diện editor dùng chung (**React / TypeScript / Vite**), lõi native viết bằng **Rust (Tauri 2)**, compositor đa luồng sub-pixel + **FFmpeg**.

## Mới ở v0.2.14 (bản test)

- **Bộ lọc màu**: chỉnh sáng, tương phản, bão hòa, ấm/lạnh và preset Gốc/Rõ màu/Ấm/Lạnh/Đen trắng/Sepia cho toàn video, theo đoạn thời gian và theo vùng khoanh màn hình; preview và bản xuất dùng cùng thông số, lưu vào project.
- **Timeline kiểu DaVinci Resolve**: kéo mục để đổi thời điểm, kéo mép để trim, Alt/Option+kéo để nhân đôi, Ctrl/Cmd+C/V sao chép/dán tại playhead, Alt/Option+V dán thuộc tính có chọn nhóm thuộc tính.
- **Giao diện sắp xếp lại**: panel trái Quay/Thêm/Màu/Khung/Lớp, inspector chỉ hiện thuộc tính đối tượng đang chọn, panel Xuất riêng, khử setting lặp; thêm phần **? Trợ giúp** mô tả cách dùng và phím tắt.
- **Sửa lỗi audit P0/P1**: xuất đóng băng hình/cắt cuối video không còn tự xoá thành phẩm, Windows DPI scale, khoanh vùng khi zoom, GIF tối đa 720p, keycap, undo/redo mốc zoom, autosave draft và lệch preview/export.
- **Release Windows + macOS**: 1 ZIP Windows x64 và 1 ZIP macOS Universal (Intel + Apple Silicon), macOS đóng gói sẵn helper ScreenCaptureKit và FFmpeg; bản macOS chưa notarize nên Gatekeeper có thể yêu cầu mở thủ công.

## Mới ở v0.2.13 (bản test)

- **Sửa viền vùng nổi bật hiện suốt video trong preview**: viền + tay kéo đổi cỡ nay chỉ hiện trong khoảng start–end của vùng, kể cả khi vùng đang được chọn; trước start/sau end preview ẩn hoàn toàn như bản xuất.

## Mới ở v0.2.12 (bản test)

- **Đặt vị trí mốc zoom bằng toạ độ X/Y**: thêm mốc zoom trong editor xong mốc được chọn ngay; inspector hiện 2 ô **Vị trí X (%)** và **Vị trí Y (%)** để nhập chính xác chỗ zoom (0–100% khung hình), preview cập nhật ngay, lưu vào project và bản xuất áp dụng đúng toạ độ. Áp dụng cả mốc click thật lúc quay.
- **Release chỉ để file ZIP**: tải ZIP, giải nén rồi chạy installer bên trong; không còn file `.exe` trực tiếp trên GitHub Release.

## Mới ở v0.2.11 (bản test)

- **Sửa nạp video không xuất được**: "Nạp video từ máy…" nay dùng hộp thoại native lấy đường dẫn thật (trước dùng trình chọn tệp trình duyệt nên không có path gốc, nút Xuất bị khóa). Vùng nổi bật + tick zoom chuột ở v0.2.10 bên dưới.

## Mới ở v0.2.10 (bản test)

- **Vùng nổi bật**: khoanh vùng trên preview theo thời điểm — vùng chọn giữ nét, nền ngoài phủ tối (dim 55% mặc định, đổi màu/độ đậm) và/hoặc làm mờ (blur tuỳ chọn, mặc định tắt), viền màu #35A7FF dày 2px bo góc 6px (đổi màu/dày/bo góc, liền/nét đứt), fade vào 180ms/ra 150ms; video chạy tiếp mặc định, tuỳ chọn đóng băng hình theo từng vùng; nhiều vùng hợp nhất mask, dim không cộng dồn. Preview và xuất khớp.
- **Tick Zoom theo chuột** ở cài đặt Quay + inspector Camera: tắt là quay/chiếu màn hình bình thường, không sinh cụm zoom.

## Mới ở v0.2.6

- **Cắt đoạn ripple + tách đoạn**: I/O hoặc Shift+kéo chọn đoạn, Ctrl+B tách, Delete/X xóa đoạn và nội dung còn lại tự dồn lại (hình, tiếng, zoom, chữ, overlay đều khớp); danh sách đoạn đã xóa khôi phục từng đoạn, Ctrl+Z hoàn tác, lưu vào project.
- **Độ phân giải xuất thật**: 720p/1080p/1440p/Gốc (mặc định Gốc giữ nguyên nguồn, trần 2560, không phóng to giả) — gỡ khóa cứng 1280x720 cũ khiến video mờ. Preset không ghi đè độ phân giải đã chọn; nén Chất lượng CRF 17 cho nét chữ.
- **Vùng mờ dữ liệu nhạy cảm**: kéo khung trên màn hình, blur/pixelate + cường độ, theo thời điểm, bám nội dung khi zoom; preview và xuất khớp.
- **Hiện tổ hợp phím tắt**: ghi Ctrl/Alt+phím khi quay trên Windows (không ghi gõ thường), keycap dưới khung hình, bật/tắt + chỉnh cỡ.
- **Tùy biến xuất nâng cao** (thu gọn): CRF tự chọn hoặc bitrate đích, encoder preset, FPS tự chọn, keyframe 2s, màu Rec.709, ước lượng dung lượng; nền màu/ảnh tự chọn từ máy, bóng đổ bật/tắt + cường độ. Mọi tùy biến lưu project.

## Mới ở v0.2.5

- **Chèn ảnh/video overlay** lên video chính: kéo-thả hoặc nút chèn, kéo vị trí/chỉnh cỡ trên canvas, bo góc/bóng/độ mờ, thứ tự lớp, hiện theo timeline; video overlay phát đồng bộ, lặp, bật tiếng tùy chọn; lưu vào project, thiếu file thì chọn lại. Preview và xuất khớp nhau.
- **Phong cách 1 chạm** (6 preset nền kiểu macOS + padding + zoom + chuột), **preset xuất nội bộ** (Nội bộ nhẹ / Nội bộ nét / GIF nhẹ), **undo/redo** Ctrl+Z/Y, kéo-thả project/ảnh/video vào cửa sổ.
- **Giao diện Sáng/Tối/Theo hệ thống**, tay kéo chỉnh chiều cao timeline và bề ngang panel (nhớ kích thước), empty state rõ.
- **Phím tắt pro**: J/K/L, I/O đặt cắt, mũi tên từng frame, Ctrl+scroll zoom timeline, `?` bảng phím tắt; tùy chọn ẩn chuột khi đứng yên.

## Mới ở v0.2.0

- Tên app tiếng Anh **Smart Screen Recorder** nhất quán ở cửa sổ, file cài và tài liệu.
- Chọn màn hình quay (đa màn hình) và kéo khoanh vùng ROI — chỉ ghi đúng vùng đã chọn, chuột/zoom/highlight khớp tọa độ vùng.
- Xuất có thanh tiến trình % thật; chọn FPS (15/24/30/60) và mức nén Nhẹ/Cân bằng/Chất lượng (mặc định 30fps + Cân bằng cho file nhẹ hơn).
- Kiểu con trỏ (Cổ điển/Trắng/Tím/Chấm), cỡ con trỏ, màu highlight click, tùy chọn chỉ hiện chuột khi click hoặc hiện mọi lúc.
- Chèn nhiều đoạn chữ theo thời điểm trên timeline (phím T), chỉnh vị trí/cỡ/màu; chữ hiện trong preview và nướng vào video xuất.

---

## Tính năng hiện có

- **Quay màn hình native đa nền tảng (không dính con trỏ gốc):**
  - **macOS:** dùng **ScreenCaptureKit** native (helper Swift `sck-record`) kết hợp bắt vị trí chuột & cú click thật qua CoreGraphics (không cần quyền Accessibility/Input Monitoring).
  - **Windows:** dùng **Windows Graphics Capture (WGC)** + Direct3D11 + Media Foundation H.264 (`src-tauri/src/capture/windows.rs`) + Win32 cursor/click polling.
  - Lưu file video gốc kèm metadata `*.clicks.json` trong `~/screen-recorder-app/recordings/` (Windows: `%USERPROFILE%\screen-recorder-app\recordings\`) để mọi hiệu ứng đều chỉnh sửa lại được sau khi quay.
- **Camera zoom & pan mượt 60fps (đồng nhất preview và export):**
  - Nội suy **Quintic C2 (sub-pixel bilinear)**, xuất **60fps** tự động khi video nguồn đủ mượt (30fps với nguồn 30fps).
  - **Ổn định camera pan** (tùy chỉnh bằng thanh trượt *Độ ổn định camera*):
    - **Dead zone (vùng an toàn 55–65% khung nhìn):** click nằm trong vùng an toàn thì giữ nguyên tâm camera, không lia theo.
    - **Hysteresis & chống đảo hướng:** chỉ pan khi độ lệch tâm đủ ngưỡng, tự gộp các cú click luân phiên hai phía gần nhau vào chung một khung tĩnh nếu vừa, pan bằng đường cong quintic chậm (0,9–1,4s tùy khoảng cách).
- **Con trỏ & hiệu ứng chuyên nghiệp:**
  - Vẽ lại con trỏ macOS supersampling 4x sắc nét (nhún nhẹ khi click), làm mượt quỹ đạo chuột nhưng vẫn khóa chính xác tọa độ tại thời điểm click.
  - Vòng tròn ripple highlight nở mượt theo từng cú click, nền gradient 135°, lề khung (padding), bóng đổ mềm và bo góc anti-aliased.
- **Tỉ lệ khung xuất đa nền tảng:** chọn **Gốc / 16:9 / 9:16 / 1:1** trực tiếp trên giao diện và khi xuất — nền gradient lấp đầy toàn bộ khung hình, màn hình quay giữ nguyên tỉ lệ gốc **không méo hình**.
- **Xuất MP4 & GIF:**
  - **MP4 (H.264 60fps):** giữ nguyên track âm thanh gốc (AAC) nếu có.
  - **GIF (15fps):** giới hạn kích thước hợp lý theo tỉ lệ khung, dùng `palettegen` (`stats_mode=diff`) + `paletteuse` (`sierra2_4a`) cho màu đẹp, chữ rõ và dung lượng gọn.
- **Cắt đầu/cuối video (Trim In/Out):** kéo tay cầm cắt trực tiếp trên timeline hoặc bấm *Đặt đầu / Đặt cuối* tại vị trí thanh phát; cả preview lẫn file xuất (video, âm thanh, cụm camera) đều tôn trọng đoạn đã cắt.
- **Công cụ editor:** timeline có lane cụm zoom và mốc click, thêm/xóa mốc zoom thủ công, nạp video có sẵn hoặc tạo nhanh clip kiểm thử 14s bằng FFmpeg.

---

## Lộ trình phát triển (Roadmap)

- **Webcam PiP:** lớp camera góc màn hình bo tròn/bo góc có bóng đổ.
- **Phụ đề tự động tiếng Việt:** nhận diện giọng nói và chèn phụ đề đồng bộ timeline.
- **Thu âm hệ thống & micro:** hoàn thiện WASAPI loopback (Windows) và ScreenCaptureKit audio (macOS).
- **Ký số & phân phối:** code signing / notarization cho bản cài macOS và Windows.

---

## Cài đặt nhanh trên Windows (tải bản cài sẵn — khuyên dùng)

Nếu chỉ cần cài và dùng ngay trên **Windows 10/11 (64-bit)** — đặc biệt trên máy công ty hạn chế mạng — bạn **không cần cài Rust, Node.js hay FFmpeg**:

1. Mở trang **[GitHub Releases](https://github.com/enteesee/screen-recorder-app/releases)** và tải **1 file ZIP duy nhất** (`*x64-setup.zip`), rồi giải nén.
2. **Đã kèm sẵn FFmpeg:** bộ cài đã đóng gói sẵn `ffmpeg.exe` bên trong (app tự động ưu tiên dùng FFmpeg đóng gói kèm trước khi tìm trong `PATH`), **không phải tải hay cài thêm FFmpeg**.
3. Chạy file `.exe` vừa giải nén để cài ứng dụng.
   - **Cảnh báo Windows SmartScreen:** vì ứng dụng chưa được ký chứng chỉ số thương mại, Windows có thể hiện hộp thoại *"Windows protected your PC"* — bấm **More info (Thông tin thêm)** → **Run anyway (Vẫn chạy)** để tiếp tục cài đặt.
   - *(Windows 11 đã có sẵn WebView2 Runtime; trên Windows 10 cũ nếu mở app bị trắng, hãy cài thêm Microsoft Edge WebView2 Runtime.)*

> **Phát hành bản cài mới (cho maintainer):** đẩy tag dạng `v*` (ví dụ `git tag v0.1.0 && git push origin v0.1.0`) hoặc chạy thủ công workflow **Windows Build (NSIS)** trong tab *Actions* kèm `release_tag` — GitHub Actions sẽ tự tải FFmpeg essentials chính thức, đóng gói bộ cài NSIS vào file ZIP và đính kèm ZIP lên GitHub Release (không để `.exe` trực tiếp).

---

## Hướng dẫn build từ mã nguồn trên Windows (từng bước)

*(Chỉ cần thực hiện nếu bạn muốn tự biên dịch hoặc phát triển trên Windows; người dùng cuối chỉ cần tải bản cài sẵn ở mục [GitHub Releases](#cài-đặt-nhanh-trên-windows-tải-bản-cài-sẵn--khuyên-dùng) phía trên.)*

Thực hiện lần lượt các bước dưới đây trên máy **Windows 10/11 (64-bit)**:

### Bước 1: Cài Visual Studio Build Tools (C++)
1. Tải **Build Tools for Visual Studio 2022** tại: <https://visualstudio.microsoft.com/visual-cpp-build-tools/>
2. Chạy trình cài đặt, tích chọn workload **"Desktop development with C++"** (bao gồm MSVC v143, Windows 10/11 SDK và `link.exe`).
3. Cài xong, khởi động lại terminal (hoặc khởi động lại máy nếu trình cài yêu cầu).

### Bước 2: Cài Rust (MSVC toolchain)
1. Tải và chạy `rustup-init.exe` tại: <https://rustup.rs/>
2. Chọn cài đặt mặc định (toolchain **`stable-x86_64-pc-windows-msvc`**).
3. Mở **PowerShell mới** và kiểm tra:
   ```powershell
   rustc --version
   cargo --version
   ```

### Bước 3: Cài Node.js 22 (LTS)
1. Tải bản cài **Node.js 22 LTS (x64)** tại: <https://nodejs.org/> (hoặc dùng `winget install OpenJS.NodeJS.LTS`).
2. Mở PowerShell mới và kiểm tra:
   ```powershell
   node -v   # cần >= v22.x
   npm -v
   ```

### Bước 4: Cài FFmpeg và thêm vào `PATH`
- **Cách nhanh nhất (winget):**
  ```powershell
  winget install Gyan.FFmpeg
  ```
- **Cách thủ công:** tải bản `ffmpeg-release-essentials.zip` từ <https://www.gyan.dev/ffmpeg/builds/>, giải nén vào `C:\ffmpeg`, rồi mở *Edit the system environment variables* → **Path** → thêm `C:\ffmpeg\bin`.
- Đóng và mở lại PowerShell, kiểm tra:
  ```powershell
  ffmpeg -version
  ```
  *(Nếu không muốn thêm vào PATH, bạn có thể đặt biến môi trường `FFMPEG_PATH=C:\ffmpeg\bin\ffmpeg.exe`.)*

### Bước 5: Clone mã nguồn và cài gói phụ thuộc
```powershell
git clone https://github.com/enteesee/screen-recorder-app.git
cd screen-recorder-app
npm install
```

### Bước 6: Chạy chế độ phát triển (dev)
```powershell
npm run tauri dev
```
Lần đầu biên dịch các crate Rust (`tauri`, `windows`) sẽ mất vài phút; các lần sau chạy nhanh hơn nhiều.

### Bước 7: Build bộ cài đặt Windows (NSIS `.exe`)
```powershell
npm run tauri build
```
Sau khi build thành công, bộ cài đặt NSIS nằm tại:
```text
src-tauri\target\release\bundle\nsis\*.exe
```
Chạy file `.exe` này để cài ứng dụng lên Windows.

### Các lỗi thường gặp trên Windows & cách xử lý

1. **Thiếu WebView2 Runtime (app mở lên trắng hoặc báo thiếu `WebView2Loader`):**
   - Windows 11 thường có sẵn; trên Windows 10 hãy tải và cài **Microsoft Edge WebView2 Evergreen Standalone Installer** tại: <https://developer.microsoft.com/en-us/microsoft-edge/webview2/>.
2. **Lỗi thiếu C++ workload / `linker 'link.exe' not found`:**
   - Mở lại **Visual Studio Installer** → *Modify* trên Build Tools → đảm bảo đã tích **"Desktop development with C++"** (có *MSVC build tools* và *Windows SDK*), sau đó mở lại PowerShell và chạy lại `npm run tauri build`.
3. **App báo "Thiếu FFmpeg" hoặc lỗi không xuất được video/GIF:**
   - Chạy `where ffmpeg` trong PowerShell. Nếu không tìm thấy, kiểm tra lại mục `PATH` chứa thư mục `...\ffmpeg\bin` rồi **mở lại PowerShell / app** để nhận biến môi trường mới.
4. **Windows SmartScreen cảnh báo "Windows protected your PC" khi chạy file cài `.exe`:**
   - Do bản build tự biên dịch chưa được ký chứng chỉ số thương mại (EV Code Signing). Chọn **More info (Thông tin thêm)** → **Run anyway (Vẫn chạy)**.

---

## Chạy dev & build trên macOS

Yêu cầu: **Node 22**, **Rust (`rustup`)**, **FFmpeg** trong `PATH` hoặc `~/.local/bin/ffmpeg` (hoặc `/opt/homebrew/bin/ffmpeg`), Xcode Command Line Tools.

```bash
npm install
npm run tauri dev
```

Build bản release trên Mac:
```bash
npm install
npm run tauri build
```
File `.app` nằm trong `src-tauri/target/release/bundle/macos/`.

Lần đầu quay màn hình, cấp quyền **Screen Recording** cho app trong *System Settings → Privacy & Security → Screen Recording* rồi mở lại app.

---

## Kiểm thử

```bash
npm run build
cargo test --release --manifest-path src-tauri/Cargo.toml
```

---

## Kiến trúc mã nguồn

- `src/App.tsx`, `src/styles.css` — giao diện editor React/TypeScript (preview đa tỉ lệ, timeline + trim in/out, bộ ổn định camera đồng nhất thuật toán với Rust).
- `src-tauri/src/lib.rs` — lệnh Tauri native: thông tin hệ thống, quay màn hình, ghi click/chuột, tạo clip mẫu, xuất MP4/GIF.
- `src-tauri/src/export.rs` — compositor đa luồng sub-pixel 60fps: bộ ổn định camera pan (dead zone, hysteresis, lookahead gộp click), tỉ lệ khung xuất, nền gradient + bóng đổ + bo góc, con trỏ macOS SDF, ripple, trim in/out, encode MP4/GIF qua FFmpeg.
- `src-tauri/src/capture/` — lõi quay màn hình tách theo hệ điều hành (`macos.rs`, `windows.rs`).
- `src-tauri/helper/` — helper Swift `sck-record` quay ScreenCaptureKit native trên macOS.
- `src-tauri/tauri.windows.conf.json`, `src-tauri/resources/` — cấu hình đóng gói tài nguyên riêng cho Windows (kèm `ffmpeg.exe` khi build trên CI).

---

## Nguồn & Giấy phép thành phần bên thứ ba

- **FFmpeg** (được đóng gói kèm trong bộ cài Windows `.exe` xây dựng trên GitHub Actions):
  - **Dự án gốc:** [FFmpeg](https://ffmpeg.org/)
  - **Nguồn bản build Windows chính thức:** [gyan.dev FFmpeg Builds](https://www.gyan.dev/ffmpeg/builds/) — gói `ffmpeg-release-essentials.zip` (có kiểm tra mã băm SHA-256 trong CI).
  - **Giấy phép:** **GNU General Public License v3.0 (GPLv3)** (do bản `essentials` của gyan.dev biên dịch với `--enable-gpl` cùng các thư viện GPL như `libx264`). Thông tin và toàn văn giấy phép được đóng gói kèm trong thư mục `resources/` của bản cài Windows.
