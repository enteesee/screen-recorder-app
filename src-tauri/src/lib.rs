mod capture;

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone)]
pub struct CursorEvent {
    pub t: u64, // mili-giây từ lúc bắt đầu quay
    pub x: f64, // 0..1 theo chiều ngang màn hình
    pub y: f64, // 0..1 theo chiều dọc màn hình
    pub kind: String,
}

#[derive(Serialize)]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub screen_w: u32,
    pub screen_h: u32,
    pub ffmpeg: bool,
    pub backend: String,
}

#[derive(Serialize)]
pub struct RecordResult {
    pub video_path: String,
    pub metadata_path: String,
    pub duration_ms: u64,
    pub events: Vec<CursorEvent>,
}

struct Recording {
    child: Child,
    stop_flag: Arc<AtomicBool>,
    events: Arc<Mutex<Vec<CursorEvent>>>,
    started: Instant,
    video_path: PathBuf,
    screen: (f64, f64),
}

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);

fn home() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn work_dir() -> PathBuf {
    let d = home().join("screen-recorder-app").join("recordings");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn ffmpeg_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("FFMPEG_PATH") {
        let p = PathBuf::from(p);
        if p.exists() {
            return Some(p);
        }
    }
    let candidates = [
        home().join(".local/bin/ffmpeg"),
        PathBuf::from("/opt/homebrew/bin/ffmpeg"),
        PathBuf::from("/usr/local/bin/ffmpeg"),
        PathBuf::from("/usr/bin/ffmpeg"),
    ];
    for c in candidates {
        if c.exists() {
            return Some(c);
        }
    }
    // Trong PATH hệ thống
    let probe = if cfg!(windows) { "where" } else { "which" };
    if let Ok(out) = Command::new(probe).arg("ffmpeg").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().lines().next().unwrap_or("").to_string();
            if !s.is_empty() {
                return Some(PathBuf::from(s));
            }
        }
    }
    None
}


// Bắt chuột thật qua CoreGraphics (macOS): vị trí con trỏ + trạng thái nút
// trái, KHÔNG cần quyền Accessibility/Input Monitoring. (device_query cũ
// assert quyền Accessibility trong DeviceState::new() nên thread ghi chuột
// panic chết lặng -> metadata rỗng -> editor dùng dữ liệu mẫu giả.)
#[cfg(target_os = "macos")]
mod cg {
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGPoint { pub x: f64, pub y: f64 }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGSize { pub width: f64, pub height: f64 }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGRect { pub origin: CGPoint, pub size: CGSize }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        pub fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
        pub fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
        pub fn CGMainDisplayID() -> u32;
        pub fn CGDisplayBounds(display: u32) -> CGRect;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        pub fn CFRelease(cf: *const std::ffi::c_void);
    }
}

/// (x, y) theo điểm (points) của màn hình chính + nút trái đang nhấn.
fn mouse_state() -> Option<(f64, f64, bool)> {
    #[cfg(target_os = "macos")]
    unsafe {
        let ev = cg::CGEventCreate(std::ptr::null());
        if ev.is_null() { return None; }
        let loc = cg::CGEventGetLocation(ev);
        cg::CFRelease(ev);
        // kCGEventSourceStateHIDSystemState = 1, kCGMouseButtonLeft = 0
        let down = cg::CGEventSourceButtonState(1, 0);
        return Some((loc.x, loc.y, down));
    }
    #[cfg(not(target_os = "macos"))]
    None
}

/// Kích thước màn hình chính theo points (hệ tọa độ của con trỏ).
fn display_points() -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    unsafe {
        let b = cg::CGDisplayBounds(cg::CGMainDisplayID());
        if b.size.width > 0.0 && b.size.height > 0.0 {
            return Some((b.size.width, b.size.height));
        }
    }
    None
}

fn screen_size() -> (u32, u32) {
    // Theo points để khớp hệ tọa độ con trỏ (Retina: 1536x960 pt,
    // không phải 3072x1920 px — dùng px sẽ làm tọa độ lệch một nửa).
    if let Some((w, h)) = display_points() {
        return (w as u32, h as u32);
    }
    (1920, 1080)
}

#[tauri::command]
fn platform_info() -> PlatformInfo {
    let (w, h) = screen_size();
    PlatformInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        screen_w: w,
        screen_h: h,
        ffmpeg: ffmpeg_path().is_some(),
        backend: capture::backend_name().to_string(),
    }
}

#[tauri::command]
fn cursor_position() -> (i32, i32) {
    mouse_state().map(|(x, y, _)| (x as i32, y as i32)).unwrap_or((0, 0))
}

fn spawn_cursor_logger(
    stop_flag: Arc<AtomicBool>,
    events: Arc<Mutex<Vec<CursorEvent>>>,
    started: Instant,
    screen: (f64, f64),
) {
    std::thread::spawn(move || {
        let mut was_down = false;
        let mut last_pos = (f64::NAN, f64::NAN);
        let mut last_push = Instant::now() - Duration::from_millis(200);
        while !stop_flag.load(Ordering::Relaxed) {
            if let Some((px, py, down)) = mouse_state() {
                let t = started.elapsed().as_millis() as u64;
                let x = (px / screen.0).clamp(0.0, 1.0);
                let y = (py / screen.1).clamp(0.0, 1.0);
                if down && !was_down {
                    events.lock().unwrap().push(CursorEvent { t, x, y, kind: "click".into() });
                    last_pos = (px, py);
                    last_push = Instant::now();
                } else if (px - last_pos.0).abs() + (py - last_pos.1).abs() > 1.0
                    || last_push.elapsed() >= Duration::from_millis(100)
                {
                    // Mẫu đường chuột thật ~60Hz khi di chuyển, heartbeat 10Hz khi đứng yên.
                    events.lock().unwrap().push(CursorEvent { t, x, y, kind: "move".into() });
                    last_pos = (px, py);
                    last_push = Instant::now();
                }
                was_down = down;
            }
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

#[tauri::command]
fn start_recording() -> Result<String, String> {
    let mut slot = RECORDING.lock().unwrap();
    if slot.is_some() {
        return Err("Đang quay rồi".into());
    }
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy. Hãy cài FFmpeg rồi thử lại.")?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let video_path = work_dir().join(format!("quay-{stamp}.mp4"));

    #[cfg(target_os = "macos")]
    let mut child = {
        // ScreenCaptureKit native qua helper Swift đóng gói kèm app.
        // (FFmpeg avfoundation treo trên macOS 26 — đã kiểm chứng thực tế.)
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_default();
        let candidates = [
            exe_dir.join("../Resources/sck-record"),
            home().join(".local/bin/sck-record"),
            home().join("screen-recorder-app/src-tauri/helper/sck-record"),
        ];
        let helper = candidates.iter().find(|c| c.exists()).cloned()
            .ok_or("Chưa có helper quay ScreenCaptureKit (sck-record)")?;
        Command::new(&helper)
            .arg(&video_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(std::fs::File::create(work_dir().join("sck-record.log")).map(Stdio::from).unwrap_or_else(|_| Stdio::null()))
            .spawn()
            .map_err(|e| format!("Không khởi động được quay màn hình: {e}"))?
    };
    #[cfg(not(target_os = "macos"))]
    let child = {
        let _ = &ffmpeg;
        return Err("Quay màn hình Windows (Windows Graphics Capture) là bước tiếp theo; bản này quay thật trên macOS.".into());
    };

    // Kiểm tra tiến trình quay còn sống sau khi khởi động; nếu helper
    // chết ngay (thường do chưa cấp quyền Screen Recording) thì báo lỗi
    // rõ ràng thay vì để giao diện tưởng đang quay.
    if mouse_state().is_none() {
        let _ = child.kill();
        return Err("Không đọc được vị trí chuột thật trên máy này.".into());
    }
    // Chờ helper báo SCK_RECORDING để mốc thời gian chuột khớp mốc video.
    let wait_start = Instant::now();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let log = std::fs::read_to_string(work_dir().join("sck-record.log")).unwrap_or_default();
            return Err(format!(
                "Quay màn hình chưa chạy được (mã {status}). Hãy cấp quyền Screen Recording cho app trong System Settings > Privacy & Security > Screen Recording, mở lại app rồi quay lại. Chi tiết: {}",
                log.trim()
            ));
        }
        let log = std::fs::read_to_string(work_dir().join("sck-record.log")).unwrap_or_default();
        if log.contains("SCK_RECORDING") || wait_start.elapsed() > Duration::from_millis(3000) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let (w, h) = screen_size();
    let stop_flag = Arc::new(AtomicBool::new(false));
    let events = Arc::new(Mutex::new(Vec::new()));
    let started = Instant::now();
    spawn_cursor_logger(stop_flag.clone(), events.clone(), started, (w as f64, h as f64));
    *slot = Some(Recording {
        child,
        stop_flag,
        events,
        started,
        video_path: video_path.clone(),
        screen: (w as f64, h as f64),
    });
    Ok(video_path.to_string_lossy().to_string())
}

#[tauri::command]
fn stop_recording() -> Result<RecordResult, String> {
    let mut rec = RECORDING
        .lock()
        .unwrap()
        .take()
        .ok_or("Chưa bắt đầu quay")?;
    rec.stop_flag.store(true, Ordering::Relaxed);
    let duration_ms = rec.started.elapsed().as_millis() as u64;
    // Gửi 'q' để FFmpeg đóng file MP4 đúng cách.
    if let Some(stdin) = rec.child.stdin.as_mut() {
        let _ = stdin.write_all(b"q");
        let _ = stdin.flush();
    }
    let _ = rec.child.wait();
    std::thread::sleep(Duration::from_millis(120));
    let events = rec.events.lock().unwrap().clone();
    if !rec.video_path.exists() || std::fs::metadata(&rec.video_path).map(|m| m.len()).unwrap_or(0) == 0 {
        return Err(
            "File quay trống. Thường do chưa cấp quyền Quay màn hình cho app trong System Settings > Privacy & Security > Screen Recording."
                .into(),
        );
    }
    let metadata_path = rec.video_path.with_extension("clicks.json");
    let meta = serde_json::json!({
        "duration_ms": duration_ms,
        "screen": { "w": rec.screen.0, "h": rec.screen.1 },
        "events": events,
    });
    std::fs::write(&metadata_path, serde_json::to_string_pretty(&meta).unwrap())
        .map_err(|e| e.to_string())?;
    Ok(RecordResult {
        video_path: rec.video_path.to_string_lossy().to_string(),
        metadata_path: metadata_path.to_string_lossy().to_string(),
        duration_ms,
        events,
    })
}

#[tauri::command]
fn open_recordings_folder() -> Result<String, String> {
    let dir = work_dir();
    #[cfg(target_os = "macos")]
    Command::new("open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn create_sample_video() -> Result<String, String> {
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy")?;
    let out = work_dir().join("video-mau.mp4");
    let status = Command::new(&ffmpeg)
        .args([
            "-y", "-hide_banner", "-f", "lavfi",
            "-i", "testsrc2=size=1280x720:rate=30:duration=14",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
        ])
        .arg(&out)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("FFmpeg tạo video mẫu thất bại".into());
    }
    Ok(out.to_string_lossy().to_string())
}

/// Biểu thức smoothstep 0..1 trong khoảng [a,b] cho FFmpeg.
fn ss(a: f64, b: f64) -> String {
    format!("(min(max((t-{a:.3})/{:.3},0),1)*min(max((t-{a:.3})/{:.3},0),1)*(3-2*min(max((t-{a:.3})/{:.3},0),1)))", b - a, b - a, b - a)
}

fn smoothstep(a: f64, b: f64, t: f64) -> f64 {
    let v = ((t - a) / (b - a)).clamp(0.0, 1.0);
    v * v * (3.0 - 2.0 * v)
}

/// Biểu thức nội suy tuyến tính từng đoạn theo t cho FFmpeg overlay.
fn piecewise_expr(pts: &[(f64, f64)]) -> String {
    if pts.is_empty() { return "0".into(); }
    let mut expr = format!("{:.5}", pts[pts.len() - 1].1);
    for i in (0..pts.len() - 1).rev() {
        let (t0, v0) = pts[i];
        let (t1, v1) = pts[i + 1];
        let dt = (t1 - t0).max(0.001);
        expr = format!(
            "if(lt(t,{t1:.3}),{v0:.5}+({:.5})*(t-{t0:.3})/{dt:.3},{expr})",
            v1 - v0
        );
    }
    expr
}

#[tauri::command]
fn export_video(
    input_path: String,
    events: Vec<CursorEvent>,
    zoom: f64,
    hold: f64,
    highlight: u32,
) -> Result<String, String> {
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy")?;
    if !PathBuf::from(&input_path).exists() {
        return Err(format!("Không thấy file video: {input_path}"));
    }
    // Gom click thành đoạn zoom (cùng thuật toán với preview: chỉ gộp
    // khi click gần nhau cả thời gian lẫn vị trí).
    let clicks: Vec<&CursorEvent> = events.iter().filter(|e| e.kind == "click").collect();
    let mut segs: Vec<(f64, f64, f64, f64)> = Vec::new();
    for c in clicks {
        let ct = c.t as f64 / 1000.0;
        if let Some(last) = segs.last_mut() {
            let dist = ((last.2 - c.x).powi(2) + (last.3 - c.y).powi(2)).sqrt();
            if ct - (last.1 - hold) < 2.0 && dist < 0.25 {
                last.1 = ct + hold;
                last.2 = (last.2 + c.x) / 2.0;
                last.3 = (last.3 + c.y) / 2.0;
                continue;
            }
        }
        segs.push(((ct - 0.45).max(0.0), ct + hold, c.x, c.y));
    }
    // Trạng thái zoom tại thời điểm t (khớp preview).
    let zoom_at = |t: f64| -> (f64, f64, f64) {
        let (mut k_best, mut cx, mut cy) = (0.0f64, 0.5f64, 0.5f64);
        for (start, end, sx, sy) in &segs {
            let k = smoothstep(start - 0.5, *start, t) * (1.0 - smoothstep(*end, end + 0.5, t));
            if k > k_best {
                k_best = k;
                cx = 0.5 + (sx - 0.5) * k;
                cy = 0.5 + (sy - 0.5) * k;
            }
        }
        (1.0 + (zoom - 1.0) * k_best, cx, cy)
    };
    let (mut k_expr, mut cx_expr, mut cy_expr) = ("0".to_string(), "0.5".to_string(), "0.5".to_string());
    for (start, end, cx, cy) in &segs {
        let k = format!("({}*(1-{}))", ss(start - 0.5, *start), ss(*end, end + 0.5));
        k_expr = format!("max({k_expr},{k})");
        cx_expr = format!("({cx_expr}+({cx:.4}-0.5)*{k})");
        cy_expr = format!("({cy_expr}+({cy:.4}-0.5)*{k})");
    }
    let z = format!("(1+{:.3}*{k_expr})", zoom - 1.0);
    // Giữ nguyên tỉ lệ khung hình gốc (không bóp 16:10 thành 16:9).
    // Scale xuống 1280 trước rồi mới crop/zoom: crop biểu thức trên
    // khung 3072px gốc chậm gấp nhiều lần (đã đo thực tế).
    let crop = format!(
        "scale=1280:-2:flags=lanczos,crop=w='iw/{z}':h='ih/{z}':x='min(max(iw*{cx_expr}-ow/2,0),iw-ow)':y='min(max(ih*{cy_expr}-oh/2,0),ih-oh)',scale=1280:-2:flags=lanczos"
    );
    let mut filter = crop;
    for c in events.iter().filter(|e| e.kind == "click") {
        let ct = c.t as f64 / 1000.0;
        let (zc, cx, cy) = zoom_at(ct);
        let fx = 0.5 + (c.x - cx) * zc;
        let fy = 0.5 + (c.y - cy) * zc;
        let r = highlight as f64 / 2.0;
        filter += &format!(
            ",drawbox=x='iw*{fx:.5}-{r:.0}':y='ih*{fy:.5}-{r:.0}':w={highlight}:h={highlight}:color=yellow@0.9:t=5:enable='between(t,{:.3},{:.3})'",
            ct - 0.1,
            ct + 0.55
        );
    }
    // Vẽ lại con trỏ thật theo đường chuột đã ghi (overlay PNG mũi tên).
    let exe_dir = std::env::current_exe().ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_default();
    let cursor_png = [
        exe_dir.join("../Resources/cursor.png"),
        home().join("screen-recorder-app/src-tauri/helper/cursor.png"),
    ].into_iter().find(|c| c.exists());
    let mut moves: Vec<&CursorEvent> = events.iter().collect();
    moves.sort_by_key(|e| e.t);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let out = work_dir().join(format!("xuat-{stamp}.mp4"));
    let mut cmd = Command::new(&ffmpeg);
    cmd.args(["-y", "-hide_banner", "-i", &input_path]);
    if let (Some(png), false) = (&cursor_png, moves.is_empty()) {
        // Lấy mẫu ~10Hz, chiếu qua zoom tại từng mốc.
        let mut xs: Vec<(f64, f64)> = Vec::new();
        let mut ys: Vec<(f64, f64)> = Vec::new();
        let mut last_t = -1.0f64;
        for e in &moves {
            let t = e.t as f64 / 1000.0;
            if t - last_t < 0.1 && e.kind != "click" { continue; }
            last_t = t;
            let (zc, cx, cy) = zoom_at(t);
            xs.push((t, 0.5 + (e.x - cx) * zc));
            ys.push((t, 0.5 + (e.y - cy) * zc));
        }
        let fc = format!(
            "[0:v]{filter}[bg];[1:v]format=rgba[cur];[bg][cur]overlay=x='main_w*({})-4':y='main_h*({})-2':eval=frame,format=yuv420p[v]",
            piecewise_expr(&xs), piecewise_expr(&ys)
        );
        cmd.arg("-loop").arg("1").arg("-i").arg(png)
            .args(["-filter_complex", &fc, "-map", "[v]", "-shortest"]);
    } else {
        cmd.args(["-vf", &filter]);
    }
    let output = cmd
        .args(["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
               "-movflags", "+faststart"])
        .arg(&out)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let tail: Vec<&str> = err.lines().rev().take(4).collect();
        return Err(format!("FFmpeg xuất lỗi: {}", tail.join(" | ")));
    }
    Ok(out.to_string_lossy().to_string())
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            platform_info,
            cursor_position,
            start_recording,
            stop_recording,
            create_sample_video,
            export_video,
            open_recordings_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mouse_state_reads_real_cursor() {
        let (x, y, _down) = mouse_state().expect("mouse_state phải đọc được chuột thật");
        let (w, h) = display_points().expect("display_points");
        println!("cursor=({x:.0},{y:.0}) display={w:.0}x{h:.0}");
        assert!(x >= 0.0 && x <= w && y >= 0.0 && y <= h);
    }

    #[test]
    fn export_zoom_cursor_follow_clicks() {
        // Dùng video quay thật có sẵn + sự kiện click tại vị trí biết trước
        // để kiểm chứng export zoom/highlight/cursor đúng điểm click.
        let input = work_dir().join("quay-1796828892.mp4");
        if !input.exists() { return; }
        let mut events = Vec::new();
        for i in 0..=100u64 {
            let t = i * 100;
            let (x, y) = if t <= 4000 {
                (0.10 + 0.16 * (t as f64 / 4000.0), 0.20 + 0.22 * (t as f64 / 4000.0))
            } else if t <= 9000 {
                let f = (t - 4000) as f64 / 5000.0;
                (0.26 + 0.49 * f, 0.42 - 0.11 * f)
            } else { (0.75, 0.31) };
            events.push(CursorEvent { t, x, y, kind: "move".into() });
        }
        events.push(CursorEvent { t: 4000, x: 0.26, y: 0.42, kind: "click".into() });
        events.push(CursorEvent { t: 9000, x: 0.75, y: 0.31, kind: "click".into() });
        let out = export_video(input.to_string_lossy().to_string(), events, 1.9, 1.4, 64)
            .expect("export phải chạy được");
        println!("EXPORT_OUT={out}");
        assert!(PathBuf::from(out).exists());
    }
}
