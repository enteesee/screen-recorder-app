# Review kỹ thuật: `src/App.tsx` & `src-tauri/src/lib.rs`

Đối chiếu mã nguồn hiện tại của [`src/App.tsx`](../src/App.tsx) và [`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) (kèm liên kết trực tiếp với [`src/styles.css`](../src/styles.css) và [`src-tauri/helper/sck-record.swift`](../src-tauri/helper/sck-record.swift)) theo spec bắt buộc kiểu Screen Studio / FocuSee.

---

## 1. Bảng tổng hợp mức độ đạt theo Spec bắt buộc

| # | Hạng mục Spec | Preview (`App.tsx`) | Export (`lib.rs`) | Đánh giá |
|---|---|---|---|---|
| 1 | Click vị trí A zoom đúng vào đó | Chưa đạt (không kẹp biên; cụm >=2 click lệch sang trung bình) | Chưa đạt (sai chiếu tọa độ khi kẹp biên; sai biểu thức khi 2 đoạn chồng nhau) | **Chưa đạt — lỗi nặng** |
| 2 | Chuột có highlight vòng khi click | Chưa đạt (hiện trước click 0.55s; bám `cur` thay vì điểm click; chỉ 1 ripple) | Chưa đạt (dùng `drawbox` hình vuông tĩnh, không phải vòng tròn ripple) | **Chưa đạt** |
| 3 | Zoom mượt easing follow cụm click | Một phần (smoothstep cơ bản; nhảy đột ngột khi đoạn gần nhau; chưa pan trong cụm) | Một phần (smoothstep; chưa có spring/dead-zone; chồng đoạn gây vọt tâm) | **Chưa đạt** |
| 4 | Làm mượt đường chuột | Sơ khai (trộn 2 điểm lag <= 60ms, không khóa điểm click) | **Chưa có** (không nhận tham số `smoothing`, lấy mẫu 10Hz giật cục) | **Chưa đạt** |
| 5 | Cursor sắc nét | Tốt ở mức cơ bản (SVG vector bù `1/scale`), thiếu nhún click / tự ẩn | Chưa đạt (PNG raster `28x28` + mẫu 10Hz + không nhún/bóng đổ) | **Chưa đạt ở export** |
| 6 | Nền / padding / bo góc / bóng đổ | Lỗi khi zoom (`.screen` phình tràn che mất padding/bo góc/bóng đổ) | **Chưa có hoàn toàn** (chỉ crop+scale video trần) | **Chưa đạt** |
| 7 | Timeline chỉnh tay | Rất tối giản (chỉ seek, thêm 1 mốc tại `cur`, bấm chấm vàng xóa ngay) | Không nhận danh sách segment đã chỉnh tay | **Chưa đạt** |
| 8 | Panel config đầy đủ (zoom, hold, highlight, smoothing, nền) | Thiếu tùy chọn nền/padding/radius/shadow/màu highlight/cỡ cursor | `smoothing` và `bg` không được truyền xuống `export_video` | **Chưa đạt** |

---

## 2. Chi tiết các điểm chưa đạt trong `src/App.tsx`

### 2.1. Zoom lệch biên & vỡ khung nền/bo góc/bóng đổ khi zoom (`App.tsx:226-227`, `styles.css:25-26`)
- **Hiện trạng**:
  - `transform: scale(${scale}) translate(${(0.5 - cx) * 100}%, ${(0.5 - cy) * 100}%)` không kẹp `cx, cy` vào `[0.5 / scale, 1 - 0.5 / scale]`. Khi click gần mép (ví dụ `cx = 0.08`, `zoom = 2.0`), khung video bị đẩy lệch hẳn vào trong, lộ khoảng trống và lệch hoàn toàn so với `crop` của export.
  - Transform được đặt trực tiếp lên `.screen` (thẻ đang giữ `border-radius: 14px` và `box-shadow`), nên khi `scale > 1`, `.screen` phình to đè mất toàn bộ padding, bo góc và bóng đổ của `.stage`.
  - `styles.css:26` đặt `transition: transform .05s linear` xung đột với vòng `requestAnimationFrame`, gây trễ pha zoom so với video và cursor.
- **Đề xuất sửa**:
  1. Tách DOM thành 2 lớp: `.screen` (khung ngoài cố định giữ `border-radius`, `box-shadow`, `overflow: hidden`) và `.screen-viewport` bên trong nhận `transform` (không dùng CSS `transition`).
  2. Kẹp tâm zoom đồng nhất với export:
     ```ts
     const minC = 0.5 / scale;
     const maxC = 1 - minC;
     const cxEff = Math.min(maxC, Math.max(minC, cx));
     const cyEff = Math.min(maxC, Math.max(minC, cy));
     ```

### 2.2. Vòng highlight khi click sai thời điểm và sai vị trí (`App.tsx:128-129`, `248-254`)
- **Hiện trạng**:
  - Dùng `Math.abs(c.t / 1000 - time) < 0.55` nên vòng highlight xuất hiện **trước khi click 0.55s** (co vào rồi nở ra) thay vì chỉ bung ra từ thời điểm click.
  - Neo ripple theo `cur.x, cur.y` (chuột đang di chuyển) thay vì `c.x, c.y` (vị trí click A). Nếu chuột di chuyển ngay sau click, vòng tròn bị kéo lê sai chỗ.
  - Dùng `clicks.find(...)` nên bỏ sót khi double-click hoặc 2 click gần nhau.
- **Đề xuất sửa**:
  - Lọc mọi click thỏa `const dt = time - c.t / 1000; dt >= 0 && dt <= rippleDuration;` (ví dụ `0.5s`), render mỗi click tại `left: ${c.x * 100}%`, `top: ${c.y * 100}%`, bán kính nở mượt theo ease-out (`0.35 -> 1.35`) và `opacity` giảm từ `1 -> 0`.

### 2.3. Gom cụm click & chuyển đoạn zoom bị lệch tâm / nhảy giật (`App.tsx:25-38`, `121-126`)
- **Hiện trạng**:
  - Khi gộp cụm click (`last.cx = (last.cx + c.x) / 2`), cụm 2–3 click đứng im tại trung bình cộng nên **không zoom đúng điểm click A rồi pan sang click B**, đồng thời bị lệch trọng số nếu có >= 3 click.
  - `segments.find((s) => time >= s.start - 0.5 && time <= s.end + 0.5)`: khi 2 đoạn cách nhau < 1s (vùng chuyển tiếp chồng nhau), `.find()` giữ đoạn trước tới hết rồi **nhảy đột ngột (teleport)** sang đoạn sau.
  - Khi click gần đầu video (`start = 0`), `smooth((time - (-0.5)) / 0.5)` bằng `1.0` ngay tại `t = 0` nên bị nhảy zoom cứng.
- **Đề xuất sửa**:
  - Nâng cấp bộ tính camera (dùng chung logic giữa preview & export): một đoạn zoom chứa danh sách keyframes `(t, x, y)` của các click trong cụm, pan mượt bằng **critically damped spring** (hoặc cubic-bezier/quintic easing) kèm **dead-zone** (~55–65% vùng nhìn) thay vì gom thành 1 điểm trung bình chết.
  - Chuẩn hóa không chồng lấn vùng ramp-in/ramp-out (nếu 2 đoạn gần nhau thì giữ zoom và pan thẳng sang tâm mới thay vì zoom-out rồi zoom-in).

### 2.4. Làm mượt đường chuột quá sơ khai & lệch điểm click (`App.tsx:41-62`)
- **Hiện trạng**:
  - `cursorAt()` trộn `0.65 * now + 0.35 * before(t - smoothing * 0.06)` không lọc được rung tay tự nhiên, đồng thời kéo vị trí con trỏ bị lệch khỏi tọa độ click khi `smoothing` cao.
  - Tìm kiếm tuyến tính `O(N)` mỗi frame gây nặng CPU trên video dài.
  - `exportVideo()` (`App.tsx:184-190`) không truyền `smoothing` xuống backend.
- **Đề xuất sửa**:
  - Cài **One-Euro Filter** (hoặc Catmull-Rom + exponential smoothing) trên tập mẫu theo thời gian, kết hợp **khóa điểm click (click lock)** trong cửa sổ `±60ms` quanh `kind === "click"` để tại khoảnh khắc click con trỏ luôn khớp tuyệt đối vị trí A.
  - Đổi nội suy sang binary search `O(log N)` và gửi `smoothing` xuống `export_video`.

### 2.5. Lệch đồng bộ giữa `<video>` và playhead (`App.tsx:92-113`)
- **Hiện trạng**:
  - RAF tự cộng `dt` tách rời với `videoRef.current.currentTime`, chỉ ép seek lại khi lệch `> 0.35s` → trong lúc xem thử, cursor và zoom có thể lệch tới **350ms** so với khung hình video thật.
  - `importVideo` tạo `URL.createObjectURL(f)` nhưng không `revokeObjectURL` khi đổi file hoặc unmount.
- **Đề xuất sửa**:
  - Khi có `videoUrl` và đang phát, đọc thời gian trực tiếp từ `videoRef.current.currentTime` (ưu tiên `requestVideoFrameCallback` nếu có, fallback RAF đọc `v.currentTime`), chỉ dùng timer tự cộng khi ở chế độ bản mẫu không có video.
  - Lưu URL object cũ và gọi `URL.revokeObjectURL` khi thay thế/unmount.

### 2.6. Timeline chỉnh tay & Panel config chưa đầy đủ (`App.tsx:271-330`)
- **Hiện trạng**:
  - `segments` chỉ là giá trị dẫn xuất `useMemo` từ `events`, chưa có state `zoomSegments` cho phép chỉnh tay độc lập.
  - Thiếu thao tác kéo-thả đoạn zoom (di chuyển thời điểm, kéo 2 đầu resize `start`/`end`), thiếu chọn đoạn để sửa **độ zoom riêng** và **click trực tiếp lên preview để chọn tọa độ tâm (cx, cy)**, bấm nhầm chấm click là xóa luôn không có Undo.
  - Panel config thiếu kiểm soát cho **padding, border-radius, shadow, tỉ lệ khung hình xuất, màu/bật-tắt highlight, cỡ/bật-tắt cursor, tùy chọn nền nâng cao**; và mục "Nền khi xuất" hiện chỉ đổi preview mà không truyền vào `export_video`.
  - Type `PlatformInfo` ở `App.tsx:7` thiếu trường `backend: string` mà backend đang trả về (`lib.rs:26`).
- **Đề xuất sửa**:
  - Tách state `segments: ZoomSegment[]` (`{ id, start, end, zoom, targetX, targetY, auto }`) khởi tạo từ `buildSegments`, cho phép kéo/resize trên timeline, chọn đoạn để sửa tham số riêng + click trên stage để đặt tâm zoom, có Undo/Redo và nút "Tự động tạo lại từ click".
  - Bổ sung vào panel config & payload `ExportConfig` gửi sang Rust: `padding`, `borderRadius`, `shadow`, `background` (preset/solid/gradient/none), `aspectRatio`, `highlightColor`, `highlightEnabled`, `cursorScale`, `cursorEnabled`, `smoothing`, `segments`.

---

## 3. Chi tiết các điểm chưa đạt trong `src-tauri/src/lib.rs`

### 3.1. Lỗi toán học nghiêm trọng trong `export_video()`: sai tâm zoom & lệch vị trí click/cursor khi kẹp biên (`lib.rs:415-451`, `474-477`)
- **Hiện trạng**:
  1. **Cộng dồn `cx_expr`/`cy_expr` khi đoạn chồng lấn (`lib.rs:427-433`)**: `k_expr` dùng `max(...)` nhưng `cx_expr` lại cộng `+(cx - 0.5)*k` cho mọi segment. Nếu 2 đoạn giao nhau trong khoảng chuyển tiếp `0.5s`, tâm zoom bị cộng gộp vượt quá cả 2 điểm click và không khớp với `zoom_at(t)` (dùng `if k > k_best`).
  2. **Không kẹp biên khi chiếu tọa độ highlight & cursor (`lib.rs:437` vs `443-444`, `475-476`)**: `crop` kẹp khung hình trong `[0, iw - ow]` (tương đương `cx_clamped = cx.clamp(0.5/z, 1.0 - 0.5/z)`), nhưng công thức tính tọa độ highlight và cursor lại dùng `cx` chưa kẹp:
     ```rust
     let fx = 0.5 + (c.x - cx) * zc; // SAI khi cx < 0.5/zc hoặc cx > 1 - 0.5/zc
     ```
     Ví dụ click ở `x = 0.08` với `zoom = 2.0`: trên khung hình đã crop kẹp mép trái, điểm click nằm ở `0.16`, nhưng code lại vẽ highlight + cursor ở `0.50` (lệch 34% chiều rộng màn hình!).
  3. **Biểu thức `piecewise_expr` lồng sâu gây rủi ro crash FFmpeg (`lib.rs:370-383`, `478-481`)**: video dài 1–3 phút tạo hàng trăm tới hàng nghìn lệnh `if(lt(t,...),...)` lồng nhau và chuỗi CLI `-filter_complex` cực dài, dễ tràn bộ phân tích biểu thức FFmpeg hoặc giới hạn `ARG_MAX` của hệ điều hành.
- **Đề xuất sửa**:
  - **Sửa ngay (ngắn hạn nếu còn giữ FFmpeg filter)**:
    - Trong `zoom_at(t)`, trả về `(zc, cx_eff, cy_eff)` đã kẹp biên `cx.clamp(0.5 / zc, 1.0 - 0.5 / zc)` và dùng `cx_eff, cy_eff` cho cả `fx/fy` lẫn `xs/ys`.
    - Không cộng dồn `cx_expr` khi chồng đoạn: merge/cắt ranh giới các segment trước khi sinh biểu thức, hoặc nội suy theo trọng số chuẩn hóa `sum(w_i * cx_i) / sum(w_i)`.
    - Ghi filter complex ra file tạm và truyền bằng `-filter_complex_script` thay vì đối số dòng lệnh.
  - **Kiến trúc chuẩn (theo `docs/GPT-GUIDE.md`)**: thay chuỗi crop/drawbox/overlay FFmpeg bằng **GPU/2D frame compositor trong Rust** (vd `wgpu` hoặc `tiny-skia` + `ffmpeg` decode/encode qua pipe) để preview và export dùng đúng một hàm `evaluate_camera(t)` + `evaluate_cursor(t)` ở độ chính xác sub-pixel 60fps.

### 3.2. Export highlight là hình vuông tĩnh (`drawbox`), không có nền/padding/bo góc/bóng đổ, cursor mờ & giật 10fps (`lib.rs:436-492`)
- **Hiện trạng**:
  - Highlight dùng `drawbox` (`lib.rs:447`) vẽ **hình vuông vàng cứng** từ `ct - 0.1` đến `ct + 0.55`, tọa độ `fx, fy` đóng băng tại `ct` (nên bị trượt nếu camera còn đang zoom/pan). Hoàn toàn sai spec "highlight vòng khi click".
  - Cursor overlay dùng `cursor.png` kích thước chỉ **`28x28` px** (`src-tauri/helper/cursor.png`) và giảm tần số lấy mẫu xuống **~10Hz** (`t - last_t < 0.1` ở `lib.rs:472`), không áp `smoothing`, không khóa điểm click, không nhún khi nhấn → con trỏ trong file xuất bị mờ và giật cục.
  - Hoàn toàn **thiếu nền gradient, padding, bo góc (rounded mask), bóng đổ (drop shadow)** trong video xuất.
  - `scale=1280:-2` (`lib.rs:437`) ép hạ độ phân giải xuống 1280px dù `sck-record` quay ở độ phân giải Retina 2x.
  - `-map [v]` (`lib.rs:483`) không giữ track audio (`-map 0:a? -c:a aac`) nếu video nguồn có âm thanh.
- **Đề xuất sửa**:
  - Mở rộng chữ ký `export_video` nhận struct `ExportOptions` (gồm `segments`, `smoothing`, `background`, `padding`, `border_radius`, `shadow`, `highlight`, `cursor`, `output_width`/`fps`).
  - Thay `drawbox` bằng vòng tròn alpha-blended có animation nở + mờ dần theo `dt = t - ct >= 0` và tính vị trí theo camera tại từng frame.
  - Thay `cursor.png` 28×28 bằng ảnh vector/PNG độ phân giải cao (ít nhất 128×128 hoặc vẽ vector trên compositor), áp dụng cùng bộ lọc làm mượt 60Hz và bù tỷ lệ sắc nét.
  - Dựng khung nền (gradient/màu) → vẽ bóng đổ → vẽ frame video đã crop+bo góc bằng alpha mask → vẽ ripple tròn → vẽ cursor sắc nét, giữ độ phân giải gốc hoặc cho chọn 1080p/1440p/4K, và bảo toàn track audio (`-map 0:a?`).

### 3.3. Lệch đồng bộ thời gian quay, bỏ sót click nhanh, và rủi ro treo trong `start_recording` / `stop_recording` (`lib.rs:177-326`)
- **Hiện trạng**:
  1. **Lệch `t0` giữa video và sự kiện chuột (`lib.rs:258-277` + `sck-record.swift:58-68`)**: `sck-record` in `SCK_RECORDING` ngay sau `startCapture()`, trước khi frame đầu tiên tới `didOutputSampleBuffer` (nơi `writer.startSession(atSourceTime: pts)` đặt mốc 0 của video). `lib.rs` lại poll file log mỗi 50ms mới ghi `started = Instant::now()`. Chênh lệch dễ đạt 100–300ms làm click lệch khung hình.
  2. **Bỏ sót cú click nhanh (`lib.rs:187-207`)**: polling `CGEventSourceButtonState(1, 0)` mỗi `16ms` sẽ bỏ lỡ các cú tap trackpad/click nhanh dưới 16ms; đồng thời chỉ đọc nút chuột trái và không ghi thời điểm thả chuột (`up`).
  3. **Sai tọa độ khi dùng nhiều màn hình (`lib.rs:139-157`, `190-191`)**: luôn dùng `CGMainDisplayID()` trong khi `sck-record` lấy `content.displays.first`, và `screen_size()` cắt bỏ phần thập phân sang `u32` trước khi đổi lại `f64`.
  4. **Kiểm tra FFmpeg thừa khi bắt đầu quay (`lib.rs:217`)**: chặn quay trên macOS nếu chưa cài FFmpeg dù bước quay dùng `sck-record` (ScreenCaptureKit) không cần FFmpeg.
  5. **Nguy cơ treo vĩnh viễn ở `stop_recording()` (`lib.rs:303`)**: `rec.child.wait()` không có timeout; nếu `sck-record` kẹt lúc đóng file, UI bị treo mãi. Ngoài ra `start_recording` ngủ đồng bộ tối đa 3 giây trong command không `async`, và dùng `.unwrap()` trên `Mutex`.
  6. **Lệch kiến trúc & đường dẫn cứng**: `src-tauri/src/capture/macos.rs` vẫn khai báo `BACKEND = "macos-avfoundation"` trong khi `lib.rs` đã chuyển sang `sck-record` và nhồi thẳng logic macOS vào `lib.rs`; đường dẫn fallback hardcode `~/screen-recorder-app/...`; `sck-record` hiện chỉ biên dịch `x86_64` (chưa phải universal/arm64).
- **Đề xuất sửa**:
  - Cho `sck-record` xuất tín hiệu `SCK_FIRST_FRAME <mach_continuous_time_ns>` (hoặc đọc qua pipe stdout không cần poll file log) ngay tại frame đầu tiên trong `didOutputSampleBuffer` để căn `t0` chính xác mức mili-giây; đồng thời truyền `displayID` thống nhất từ `CGMainDisplayID()` (hoặc màn hình user chọn) sang `sck-record`.
  - Giảm chu kỳ poll chuột xuống `4ms` (hoặc dùng `CGEventTap` khi người dùng cấp Input Monitoring), ghi đủ `down`/`up` và cả nút chuột phải nếu cần.
  - Bỏ ràng buộc `ffmpeg_path()` ở `start_recording()` trên macOS (chỉ kiểm tra khi `export_video` / `create_sample_video`).
  - Đưa `start_recording` / `stop_recording` / `export_video` sang `async` + `tauri::async_runtime::spawn_blocking`, thêm timeout (vd 5s) + `kill()` fallback cho `rec.child.wait()`, thay `.unwrap()` bằng xử lý `Result`.
  - Di chuyển logic ScreenCaptureKit vào `src-tauri/src/capture/macos.rs`, cập nhật `BACKEND = "macos-screencapturekit"`, và cấu hình `bundle.resources` trong `src-tauri/tauri.conf.json` (song song script ký `scripts/sign-and-install-macos.sh`) để không phụ thuộc path cứng `~/screen-recorder-app`.

---

## 4. Thứ tự ưu tiên sửa đề xuất

1. **P0 — Khớp đúng tọa độ click & khung preview/export**: kẹp biên đồng nhất (`cx_eff, cy_eff`) ở cả `App.tsx` và `lib.rs`; tách `.screen-viewport` khỏi `.screen` để giữ padding/bo góc/bóng đổ khi zoom; đồng bộ `video.currentTime` ở preview và căn `t0` qua `SCK_FIRST_FRAME`.
2. **P0 — Sửa highlight & đường chuột**: sửa ripple preview (`dt >= 0`, neo tại `c.x, c.y`, hỗ trợ nhiều click); thay `drawbox` bằng vòng tròn ripple thật khi export; thêm One-Euro Filter + click lock và truyền `smoothing` xuống export.
3. **P1 — Nền/padding/bo góc/bóng đổ & cursor sắc nét khi xuất**: chuyển export sang compositor khung hình (hoặc nâng cấp pipeline render RGBA + cursor độ phân giải cao >= 128px/vector + giữ độ phân giải & audio).
4. **P1 — Timeline chỉnh tay & Panel config đầy đủ**: tách state `ZoomSegment[]` chỉnh sửa kéo/resize/đặt tâm click trực tiếp trên preview, thêm Undo/Redo và nối toàn bộ config (nền, padding, bo góc, bóng đổ, highlight, cursor, smoothing) xuống `export_video`.
5. **P2 — Độ ổn định & kiến trúc**: timeout ở `stop_recording`, chuyển command nặng sang `spawn_blocking`, dọn `capture/macos.rs`, build `sck-record` universal (`arm64` + `x86_64`).
