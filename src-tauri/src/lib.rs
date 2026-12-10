mod capture;
mod export;

use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use std::io::Write;
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::Child;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

/// Tạo Command ẩn cửa sổ console trên Windows (CREATE_NO_WINDOW).
/// App GUI không có console nên mỗi lần spawn chương trình console
/// (ffmpeg/where/helper) Windows sẽ nháy một cửa sổ đen nếu thiếu cờ này.
/// Mọi spawn tiến trình con trong app PHẢI đi qua helper này.
pub(crate) fn hidden_command<S: AsRef<std::ffi::OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CursorEvent {
    pub t: u64, // mili-giây từ lúc bắt đầu quay
    pub x: f64, // 0..1 theo chiều ngang màn hình
    pub y: f64, // 0..1 theo chiều dọc màn hình
    pub kind: String,
    /// Tổ hợp phím tắt khi kind == "key" (vd "Ctrl+S"). Chỉ ghi tổ hợp có
    /// Ctrl/Alt — không bao giờ ghi phím gõ thường/mật khẩu.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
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

#[derive(Serialize, Clone)]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    /// Tọa độ/kích thước logic (đã chia scale) khớp hệ tọa độ chuột.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub primary: bool,
}

/// Vùng quay ROI theo tỉ lệ 0..1 của màn hình đã chọn.
#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct RoiRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize)]
pub struct RecordResult {
    pub video_path: String,
    pub metadata_path: String,
    pub duration_ms: u64,
    pub events: Vec<CursorEvent>,
}

enum CaptureBackend {
    #[cfg(target_os = "macos")]
    Mac(Child),
    #[cfg(target_os = "windows")]
    Windows(capture::windows::WindowsRecorder),
}

struct Recording {
    backend: CaptureBackend,
    stop_flag: Arc<AtomicBool>,
    events: Arc<Mutex<Vec<CursorEvent>>>,
    started: Instant,
    video_path: PathBuf,
    screen: (f64, f64),
    monitor_index: usize,
    roi: Option<RoiRect>,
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

#[cfg(any(target_os = "windows", test))]
fn bundled_ffmpeg_in(exe_dir: &std::path::Path) -> Option<PathBuf> {
    let candidates = [
        exe_dir.join("resources").join("ffmpeg.exe"),
        exe_dir.join("ffmpeg.exe"),
        exe_dir.join("binaries").join("ffmpeg.exe"),
    ];
    candidates.into_iter().find(|c| c.is_file())
}

#[cfg(any(target_os = "macos", test))]
fn bundled_ffmpeg_macos_in(exe_dir: &std::path::Path) -> Option<PathBuf> {
    let candidates = [
        exe_dir.join("../Resources/ffmpeg"),
        exe_dir.join("../Resources/resources/ffmpeg"),
        exe_dir.join("ffmpeg"),
    ];
    candidates.into_iter().find(|c| c.is_file())
}

fn ffmpeg_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("FFMPEG_PATH") {
        let p = PathBuf::from(p);
        if p.exists() {
            return Some(p);
        }
    }
    #[cfg(target_os = "windows")]
    {
        // Ưu tiên FFmpeg đóng gói kèm trong bản cài Windows (Tauri resources)
        // trước khi tìm trong PATH hệ thống.
        if let Some(exe_dir) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        {
            if let Some(bundled) = bundled_ffmpeg_in(&exe_dir) {
                return Some(bundled);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        // Ưu tiên FFmpeg đóng gói trong Smart Screen Recorder.app/Contents/Resources/ffmpeg.
        if let Some(exe_dir) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        {
            if let Some(bundled) = bundled_ffmpeg_macos_in(&exe_dir) {
                return Some(bundled);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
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
    }
    // Trong PATH hệ thống
    let probe = if cfg!(windows) { "where" } else { "which" };
    let mut cmd = hidden_command(probe);
    cmd.arg("ffmpeg");
    if let Ok(out) = cmd.output() {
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

/// (x, y) theo điểm/pixel logic của màn hình chính + nút trái đang nhấn.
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
    #[cfg(target_os = "windows")]
    {
        return capture::windows::mouse_state();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    None
}

/// Tổ hợp phím tắt đang nhấn (chỉ Ctrl/Alt + phím; Shift là phụ trợ).
/// Windows: polling GetAsyncKeyState trong vòng logger chuột. macOS: chưa
/// ghi (cần quyền Input Monitoring) — editor/export vẫn hiện nếu có dữ liệu.
fn key_combo() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        return capture::windows::key_combo();
    }
    #[allow(unreachable_code)]
    None
}

/// Kích thước màn hình chính (hệ tọa độ khớp với `mouse_state`).
fn display_points() -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    unsafe {
        let b = cg::CGDisplayBounds(cg::CGMainDisplayID());
        if b.size.width > 0.0 && b.size.height > 0.0 {
            return Some((b.size.width, b.size.height));
        }
    }
    #[cfg(target_os = "windows")]
    {
        return capture::windows::display_points();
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

/// Đổi toạ độ/kích thước màn hình từ physical px của Tauri sang hệ toạ độ khớp
/// với API bắt chuột & chọn màn hình của từng OS (P0-2):
/// - Windows (Per-Monitor V2 DPI-aware): `GetCursorPos()` và `MonitorFromPoint()`
///   dùng physical px -> GIỮ NGUYÊN physical px, KHÔNG chia `scale`.
/// - macOS / khác: `CGEventGetLocation()` và `SCDisplay.frame` dùng logical points
///   -> chia `scale`.
fn monitor_coords_from_physical(
    pos_x: i32,
    pos_y: i32,
    width: u32,
    height: u32,
    scale: f64,
    is_windows: bool,
) -> (f64, f64, f64, f64) {
    if is_windows {
        (pos_x as f64, pos_y as f64, width as f64, height as f64)
    } else {
        let s = scale.max(0.5);
        (
            pos_x as f64 / s,
            pos_y as f64 / s,
            width as f64 / s,
            height as f64 / s,
        )
    }
}

/// Chuẩn hóa tọa độ chuột (px, py) theo vùng quay (origin, screen) -> (x, y, inside).
fn normalize_cursor_pos(
    px: f64,
    py: f64,
    origin: (f64, f64),
    screen: (f64, f64),
) -> (f64, f64, bool) {
    let x = (px - origin.0) / screen.0.max(1.0);
    let y = (py - origin.1) / screen.1.max(1.0);
    let inside = (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y);
    (x, y, inside)
}

fn monitors_of(app: &tauri::AppHandle) -> Vec<MonitorInfo> {
    let primary_pos = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y));
    match app.available_monitors() {
        Ok(list) => list
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let scale = m.scale_factor().max(0.5);
                let (x, y, width, height) = monitor_coords_from_physical(
                    m.position().x,
                    m.position().y,
                    m.size().width,
                    m.size().height,
                    scale,
                    cfg!(target_os = "windows"),
                );
                MonitorInfo {
                    index: i,
                    name: m
                        .name()
                        .cloned()
                        .unwrap_or_else(|| format!("Màn hình {}", i + 1)),
                    x,
                    y,
                    width,
                    height,
                    scale,
                    primary: primary_pos
                        .map(|pp| pp == (m.position().x, m.position().y))
                        .unwrap_or(i == 0),
                }
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
fn list_monitors(app: tauri::AppHandle) -> Vec<MonitorInfo> {
    monitors_of(&app)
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
    origin: (f64, f64),
    screen: (f64, f64),
    record_keystrokes: bool,
) {
    std::thread::spawn(move || {
        let mut was_down = false;
        let mut last_combo: Option<String> = None;
        let mut last_pos = (f64::NAN, f64::NAN);
        let mut last_push = Instant::now() - Duration::from_millis(200);
        while !stop_flag.load(Ordering::Relaxed) {
            if let Some((px, py, down)) = mouse_state() {
                let t = started.elapsed().as_millis() as u64;
                // Tọa độ chuẩn hóa theo vùng quay (monitor/ROI); move ngoài vùng giữ
                // giá trị ngoài 0..1 để preview/export tự ẩn, click ngoài vùng bị bỏ
                // để không sinh zoom/highlight sai.
                let (x, y, inside) = normalize_cursor_pos(px, py, origin, screen);
                if down && !was_down && inside {
                    events.lock().unwrap().push(CursorEvent { t, x, y, kind: "click".into(), key: None });
                    last_pos = (px, py);
                    last_push = Instant::now();
                } else if (px - last_pos.0).abs() + (py - last_pos.1).abs() > 1.0
                    || last_push.elapsed() >= Duration::from_millis(100)
                {
                    // Mẫu đường chuột thật ~60Hz khi di chuyển, heartbeat 10Hz khi đứng yên.
                    events.lock().unwrap().push(CursorEvent { t, x, y, kind: "move".into(), key: None });
                    last_pos = (px, py);
                    last_push = Instant::now();
                }
                was_down = down;
                if record_keystrokes {
                    let combo = key_combo();
                    if combo.is_some() && combo != last_combo {
                        events.lock().unwrap().push(CursorEvent {
                            t,
                            x: 0.5,
                            y: 0.5,
                            kind: "key".into(),
                            key: combo.clone(),
                        });
                    }
                    last_combo = combo;
                }
            }
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

#[tauri::command]
fn start_recording(
    app: tauri::AppHandle,
    monitor_index: Option<usize>,
    roi: Option<RoiRect>,
    record_keystrokes: Option<bool>,
) -> Result<String, String> {
    let mut slot = RECORDING.lock().map_err(|_| "Lỗi khóa trạng thái quay".to_string())?;
    if slot.is_some() {
        return Err("Đang quay rồi".into());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let video_path = work_dir().join(format!("quay-{stamp}.mp4"));

    // Chọn màn hình + vùng ROI; không chọn gì thì quay toàn màn hình chính như cũ.
    let monitors = monitors_of(&app);
    let mon = monitor_index
        .and_then(|i| monitors.get(i).cloned())
        .or_else(|| monitors.iter().find(|m| m.primary).cloned())
        .or_else(|| monitors.first().cloned());
    let (mon_index, region_origin, region_size) = match (&mon, roi) {
        (Some(m), Some(r)) => {
            let rx = r.x.clamp(0.0, 0.95);
            let ry = r.y.clamp(0.0, 0.95);
            let rw = r.width.clamp(0.05, 1.0 - rx);
            let rh = r.height.clamp(0.05, 1.0 - ry);
            (
                m.index,
                (m.x + rx * m.width, m.y + ry * m.height),
                (rw * m.width, rh * m.height),
            )
        }
        (Some(m), None) => (m.index, (m.x, m.y), (m.width, m.height)),
        (None, _) => {
            let (w, h) = screen_size();
            (0, (0.0, 0.0), (w as f64, h as f64))
        }
    };
    let roi_frac = roi.map(|r| RoiRect {
        x: r.x.clamp(0.0, 0.95),
        y: r.y.clamp(0.0, 0.95),
        width: r.width.clamp(0.05, 1.0),
        height: r.height.clamp(0.05, 1.0),
    });

    #[cfg(target_os = "macos")]
    let (backend, started) = {
        // ScreenCaptureKit native qua helper Swift đóng gói kèm app.
        // (FFmpeg avfoundation treo trên macOS 26 — đã kiểm chứng thực tế.)
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_default();
        let candidates = [
            exe_dir.join("../Resources/sck-record"),
            exe_dir.join("../Resources/resources/sck-record"),
            home().join(".local/bin/sck-record"),
            home().join("screen-recorder-app/src-tauri/helper/sck-record"),
        ];
        let helper = candidates.iter().find(|c| c.exists()).cloned()
            .ok_or("Chưa có helper quay ScreenCaptureKit (sck-record)")?;
        let mut cmd = hidden_command(&helper);
        cmd.arg(&video_path).arg(mon_index.to_string());
        if let Some(r) = roi_frac {
            cmd.args([
                format!("{:.5}", r.x),
                format!("{:.5}", r.y),
                format!("{:.5}", r.width),
                format!("{:.5}", r.height),
            ]);
        }
        // Truyền toạ độ góc trên-trái (logical points) của màn hình đã chọn để
        // sck-record khớp đúng SCDisplay kể cả khi màn hình phụ đặt bên trái/trên (P1-12).
        if let Some(ref m) = mon {
            cmd.args(["--origin", &format!("{:.2}", m.x), &format!("{:.2}", m.y)]);
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(std::fs::File::create(work_dir().join("sck-record.log")).map(Stdio::from).unwrap_or_else(|_| Stdio::null()))
            .spawn()
            .map_err(|e| format!("Không khởi động được quay màn hình: {e}"))?;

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
        (CaptureBackend::Mac(child), Instant::now())
    };

    #[cfg(target_os = "windows")]
    let (backend, started) = {
        if mouse_state().is_none() {
            return Err("Không đọc được vị trí chuột thật trên Windows.".into());
        }
        let mon_point = mon
            .as_ref()
            .map(|m| ((m.x + 8.0) as i32, (m.y + 8.0) as i32))
            .unwrap_or((0, 0));
        let (rec, started) = capture::windows::WindowsRecorder::start(
            video_path.clone(),
            mon_point,
            roi_frac.map(|r| (r.x, r.y, r.width, r.height)),
        )?;
        (CaptureBackend::Windows(rec), started)
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (backend, started): (CaptureBackend, Instant) = {
        return Err("Hệ điều hành này chưa được hỗ trợ quay màn hình.".into());
    };

    let stop_flag = Arc::new(AtomicBool::new(false));
    let events = Arc::new(Mutex::new(Vec::new()));
    spawn_cursor_logger(
        stop_flag.clone(),
        events.clone(),
        started,
        region_origin,
        region_size,
        record_keystrokes.unwrap_or(true),
    );
    *slot = Some(Recording {
        backend,
        stop_flag,
        events,
        started,
        video_path: video_path.clone(),
        screen: region_size,
        monitor_index: mon_index,
        roi: roi_frac,
    });
    Ok(video_path.to_string_lossy().to_string())
}

#[tauri::command]
fn stop_recording() -> Result<RecordResult, String> {
    let rec = RECORDING
        .lock()
        .map_err(|_| "Lỗi khóa trạng thái quay".to_string())?
        .take()
        .ok_or("Chưa bắt đầu quay")?;
    rec.stop_flag.store(true, Ordering::Relaxed);
    let duration_ms = rec.started.elapsed().as_millis() as u64;

    match rec.backend {
        #[cfg(target_os = "macos")]
        CaptureBackend::Mac(mut child) => {
            if let Some(stdin) = child.stdin.as_mut() {
                let _ = stdin.write_all(b"q");
                let _ = stdin.flush();
            }
            // Chờ helper đóng file MP4, có timeout 6s tránh treo UI vĩnh viễn.
            let wait_t0 = Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if wait_t0.elapsed() < Duration::from_secs(6) => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
        #[cfg(target_os = "windows")]
        CaptureBackend::Windows(win_rec) => {
            win_rec.stop()?;
        }
    }

    std::thread::sleep(Duration::from_millis(120));
    let events = rec.events.lock().unwrap().clone();
    if !rec.video_path.exists() || std::fs::metadata(&rec.video_path).map(|m| m.len()).unwrap_or(0) == 0 {
        #[cfg(target_os = "macos")]
        return Err(
            "File quay trống. Thường do chưa cấp quyền Quay màn hình cho app trong System Settings > Privacy & Security > Screen Recording."
                .into(),
        );
        #[cfg(not(target_os = "macos"))]
        return Err("File quay trống sau khi dừng Windows Graphics Capture.".into());
    }
    let metadata_path = rec.video_path.with_extension("clicks.json");
    let meta = serde_json::json!({
        "duration_ms": duration_ms,
        "screen": { "w": rec.screen.0, "h": rec.screen.1 },
        "monitor_index": rec.monitor_index,
        "roi": rec.roi.map(|r| serde_json::json!({"x": r.x, "y": r.y, "width": r.width, "height": r.height})),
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
    hidden_command("open").arg(&dir).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    hidden_command("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn create_sample_video() -> Result<String, String> {
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy")?;
    let out = work_dir().join("video-mau.mp4");
    let status = hidden_command(&ffmpeg)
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

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn export_video(
    app: tauri::AppHandle,
    input_path: String,
    events: Vec<CursorEvent>,
    zoom: f64,
    hold: f64,
    highlight: u32,
    smoothing: Option<f64>,
    bg: Option<String>,
    zoom_in: Option<f64>,
    zoom_out: Option<f64>,
    padding_pct: Option<f64>,
    border_radius: Option<f64>,
    stability: Option<f64>,
    anticipate: Option<bool>,
    zoom_lead: Option<f64>,
    aspect_ratio: Option<String>,
    format: Option<String>,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    fps: Option<u32>,
    compression: Option<String>,
    cursor_style: Option<String>,
    cursor_size: Option<f64>,
    highlight_color: Option<String>,
    cursor_visibility: Option<String>,
    text_overlays: Option<Vec<export::TextOverlay>>,
    media_overlays: Option<Vec<export::MediaOverlay>>,
    cursor_hide_idle: Option<bool>,
    cut_ranges: Option<Vec<export::CutRange>>,
    global_speed: Option<f64>,
    speed_segments: Option<Vec<export::SpeedSegment>>,
    blur_regions: Option<Vec<export::BlurRegion>>,
    highlight_regions: Option<Vec<export::HighlightRegion>>,
    color_filter: Option<export::ColorGrade>,
    color_segments: Option<Vec<export::ColorSegment>>,
    color_regions: Option<Vec<export::ColorRegion>>,
    mouse_zoom_enabled: Option<bool>,
    keystrokes_enabled: Option<bool>,
    keystroke_size: Option<f64>,
    resolution: Option<String>,
    crf_custom: Option<u32>,
    bg_image_path: Option<String>,
    bg_preset_id: Option<String>,
    shadow_enabled: Option<bool>,
    shadow_strength: Option<f64>,
    encoder_preset: Option<String>,
    rate_mode: Option<String>,
    bitrate_mbps: Option<f64>,
    duration_hint: Option<f64>,
) -> Result<String, String> {
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy")?;
    let opts = export::ExportOptions {
        camera: export::CameraConfig {
            zoom,
            zoom_in: zoom_in.unwrap_or(1.0),
            zoom_out: zoom_out.unwrap_or(1.35),
            hold,
            stability: stability.unwrap_or(0.75),
            anticipate: anticipate.unwrap_or(true),
            lead: zoom_lead.unwrap_or(0.7),
        },
        highlight,
        smoothing: smoothing.unwrap_or(0.55),
        bg: bg.unwrap_or_else(|| "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)".into()),
        padding_pct: padding_pct.unwrap_or(5.0),
        border_radius: border_radius.unwrap_or(16.0),
        aspect_ratio: export::AspectRatio::from_str_opt(aspect_ratio.as_deref()),
        format: export::ExportFormat::from_str_opt(format.as_deref()),
        trim_start,
        trim_end,
        fps,
        compression: compression.unwrap_or_else(|| "balanced".into()),
        cursor_style: cursor_style.unwrap_or_else(|| "classic".into()),
        cursor_size: cursor_size.unwrap_or(1.0),
        highlight_color: highlight_color.unwrap_or_else(|| "#facc15".into()),
        cursor_visibility: cursor_visibility.unwrap_or_else(|| "always".into()),
        text_overlays: text_overlays.unwrap_or_default(),
        media_overlays: media_overlays.unwrap_or_default(),
        cursor_hide_idle: cursor_hide_idle.unwrap_or(false),
        cut_ranges: cut_ranges.unwrap_or_default(),
        global_speed: global_speed.unwrap_or(1.0),
        speed_segments: speed_segments.unwrap_or_default(),
        blur_regions: blur_regions.unwrap_or_default(),
        highlight_regions: highlight_regions.unwrap_or_default(),
        color_filter: color_filter.unwrap_or_default(),
        color_segments: color_segments.unwrap_or_default(),
        color_regions: color_regions.unwrap_or_default(),
        mouse_zoom_enabled: mouse_zoom_enabled.unwrap_or(true),
        keystrokes_enabled: keystrokes_enabled.unwrap_or(true),
        keystroke_size: keystroke_size.unwrap_or(30.0),
        resolution: resolution.unwrap_or_else(|| "source".into()),
        crf_custom,
        bg_image_path: bg_image_path.unwrap_or_default(),
        bg_preset_id: bg_preset_id.unwrap_or_default(),
        shadow_enabled: shadow_enabled.unwrap_or(true),
        shadow_strength: shadow_strength.unwrap_or(0.52),
        encoder_preset: encoder_preset.unwrap_or_default(),
        rate_mode: rate_mode.unwrap_or_else(|| "crf".into()),
        bitrate_mbps: bitrate_mbps.unwrap_or(12.0),
        duration_hint,
    };
    let dir = work_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let last_pct = std::cell::Cell::new(-1.0f64);
        let progress = |pct: f64| {
            if (pct - last_pct.get()).abs() >= 1.0 || pct >= 100.0 {
                last_pct.set(pct);
                let _ = app.emit("export-progress", pct);
            }
        };
        export::run_export(&ffmpeg, &dir, input_path, events, opts, &progress)
    })
    .await
    .map_err(|e| format!("Luồng xuất video bị gián đoạn: {e}"))?
}

#[tauri::command]
fn cancel_export() {
    export::request_cancel_export();
}

/// Trạng thái phiên khoanh vùng ROI trên màn hình thật (cửa sổ overlay).
struct RoiOverlayState {
    monitor_index: usize,
    initial: Option<RoiRect>,
}

static ROI_OVERLAY: Mutex<Option<RoiOverlayState>> = Mutex::new(None);

#[derive(Serialize, Clone)]
struct RoiSelected {
    monitor_index: usize,
    roi: RoiRect,
}

fn clamp_roi(r: RoiRect) -> RoiRect {
    let x = r.x.clamp(0.0, 0.98);
    let y = r.y.clamp(0.0, 0.98);
    RoiRect {
        x,
        y,
        width: r.width.clamp(0.01, 1.0 - x),
        height: r.height.clamp(0.01, 1.0 - y),
    }
}

fn close_roi_overlay(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("roi-overlay") {
        let _ = win.close();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
    }
}

/// Mở cửa sổ overlay trong suốt phủ đúng màn hình đã chọn để kéo khoanh
/// vùng quay trực tiếp trên màn hình thật (kiểu Snipping Tool).
/// Async command: tạo cửa sổ trong sync command có thể deadlock trên Windows.
#[tauri::command]
async fn open_roi_overlay(
    app: tauri::AppHandle,
    monitor_index: usize,
    roi: Option<RoiRect>,
) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let (index, mon) = match monitors.get(monitor_index) {
        Some(m) => (monitor_index, m),
        None => (0, monitors.first().ok_or("Không tìm thấy màn hình nào")?),
    };
    // Tọa độ/kích thước vật lý (physical px) của màn hình đích.
    let pos = *mon.position();
    let size = *mon.size();
    let scale = mon.scale_factor().max(0.5);
    *ROI_OVERLAY.lock().unwrap() = Some(RoiOverlayState {
        monitor_index: index,
        initial: roi.map(clamp_roi),
    });

    // Đã có overlay (mở lại): tái sử dụng, dời sang đúng màn hình + báo frontend reset.
    if let Some(win) = app.get_webview_window("roi-overlay") {
        let _ = win.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
        let _ = win.set_size(tauri::PhysicalSize::new(size.width, size.height));
        let _ = win.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("roi-overlay-reset", ());
        return Ok(());
    }

    let win = tauri::WebviewWindowBuilder::new(
        &app,
        "roi-overlay",
        tauri::WebviewUrl::App("index.html#roi-overlay".into()),
    )
    .title("Khoanh vùng quay")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    // Loại overlay khỏi mọi capture (Windows WDA_EXCLUDEFROMCAPTURE) và
    // overlay đóng trước khi quay nên không lọt vào video.
    .content_protected(true)
    .no_redirection_bitmap(true)
    .visible(false)
    // Vị trí/kích thước logic ban đầu (physical / scale của màn đích);
    // ngay sau đó chốt lại bằng tọa độ vật lý tuyệt đối để đúng DPI
    // kể cả khi màn đích khác scale với màn chứa cửa sổ chính.
    .position(pos.x as f64 / scale, pos.y as f64 / scale)
    .inner_size(size.width as f64 / scale, size.height as f64 / scale)
    .build()
    .map_err(|e| e.to_string())?;
    // Dời trước để cửa sổ nhận DPI của màn đích, rồi đặt kích thước vật lý,
    // rồi khẳng định lại vị trí (resize có thể làm Windows dịch cửa sổ).
    let _ = win.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
    let _ = win.set_size(tauri::PhysicalSize::new(size.width, size.height));
    let _ = win.set_position(tauri::PhysicalPosition::new(pos.x, pos.y));
    win.show().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

/// ROI ban đầu để overlay vẽ sẵn vùng đang chọn (nếu có).
#[tauri::command]
fn roi_overlay_state() -> Option<RoiRect> {
    ROI_OVERLAY
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|s| s.initial)
}

#[tauri::command]
fn roi_overlay_confirm(app: tauri::AppHandle, roi: RoiRect) {
    let monitor_index = ROI_OVERLAY
        .lock()
        .unwrap()
        .take()
        .map(|s| s.monitor_index)
        .unwrap_or(0);
    close_roi_overlay(&app);
    let _ = app.emit(
        "roi-selected",
        RoiSelected {
            monitor_index,
            roi: clamp_roi(roi),
        },
    );
}

#[tauri::command]
fn roi_overlay_cancel(app: tauri::AppHandle) {
    *ROI_OVERLAY.lock().unwrap() = None;
    close_roi_overlay(&app);
}

// ── Project (.ssrproj): lưu/mở, autosave draft, project gần đây ─────────────

/// Ghi file nguyên tử: ghi file tạm cùng thư mục rồi rename đè,
/// tránh hỏng project nếu app tắt giữa lúc lưu.
fn write_text_atomic(path: &std::path::Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    let tmp = path.with_extension(format!(
        "tmp-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    ));
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    write_text_atomic(std::path::Path::new(&path), &contents)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Không đọc được file: {e}"))
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    !path.trim().is_empty() && std::path::Path::new(&path).is_file()
}

/// Autosave draft phiên chỉnh sửa (khôi phục khi app đóng/treo bất ngờ).
#[tauri::command]
fn save_draft(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    let dir = app_data_dir(&app)?;
    write_text_atomic(&dir.join("draft-project.json"), &contents)
}

#[tauri::command]
fn load_draft(app: tauri::AppHandle) -> Option<String> {
    let dir = app_data_dir(&app).ok()?;
    std::fs::read_to_string(dir.join("draft-project.json")).ok()
}

#[tauri::command]
fn clear_draft(app: tauri::AppHandle) {
    if let Ok(dir) = app_data_dir(&app) {
        let _ = std::fs::remove_file(dir.join("draft-project.json"));
    }
}

fn recent_list(app: &tauri::AppHandle) -> Vec<String> {
    let Ok(dir) = app_data_dir(app) else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(dir.join("recent-projects.json")) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<String>>(&text).unwrap_or_default()
}

/// Đưa path lên đầu danh sách gần đây, bỏ trùng, giữ tối đa 8.
fn push_recent(mut list: Vec<String>, path: &str) -> Vec<String> {
    list.retain(|p| p != path);
    list.insert(0, path.to_string());
    list.truncate(8);
    list
}

#[tauri::command]
fn get_recent_projects(app: tauri::AppHandle) -> Vec<String> {
    recent_list(&app)
}

#[tauri::command]
fn add_recent_project(app: tauri::AppHandle, path: String) -> Vec<String> {
    let list = push_recent(recent_list(&app), &path);
    if let Ok(dir) = app_data_dir(&app) {
        if let Ok(text) = serde_json::to_string(&list) {
            let _ = write_text_atomic(&dir.join("recent-projects.json"), &text);
        }
    }
    list
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            platform_info,
            list_monitors,
            cursor_position,
            start_recording,
            stop_recording,
            create_sample_video,
            export_video,
            cancel_export,
            open_recordings_folder,
            open_roi_overlay,
            roi_overlay_state,
            roi_overlay_confirm,
            roi_overlay_cancel,
            write_text_file,
            read_text_file,
            file_exists,
            save_draft,
            load_draft,
            clear_draft,
            get_recent_projects,
            add_recent_project
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_atomic_write_roundtrip_and_recent() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sra-project-test-{uniq}"));
        let path = dir.join("demo.ssrproj");
        let json = r#"{"version":1,"videoPath":"C:\\video.mp4","events":[]}"#;
        write_text_atomic(&path, json).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), json);
        // Ghi đè (Ctrl+S lần sau) vẫn đúng nội dung mới.
        write_text_atomic(&path, "{\"version\":1,\"events\":[1]}").unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"version\":1,\"events\":[1]}"
        );
        let _ = std::fs::remove_dir_all(&dir);

        let list = push_recent(vec!["a".into(), "b".into()], "b");
        assert_eq!(list, vec!["b".to_string(), "a".to_string()]);
        let many: Vec<String> = (0..10).map(|i| i.to_string()).collect();
        assert_eq!(push_recent(many, "x").len(), 8);
    }

    #[test]
    fn windows_bundled_ffmpeg_lookup_order() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("sra-ffmpeg-test-{uniq}"));
        let res_dir = root.join("resources");
        let bin_dir = root.join("binaries");
        std::fs::create_dir_all(&res_dir).unwrap();
        std::fs::create_dir_all(&bin_dir).unwrap();

        assert_eq!(bundled_ffmpeg_in(&root), None);

        let bin_ff = bin_dir.join("ffmpeg.exe");
        std::fs::write(&bin_ff, b"stub").unwrap();
        assert_eq!(bundled_ffmpeg_in(&root), Some(bin_ff));

        let root_ff = root.join("ffmpeg.exe");
        std::fs::write(&root_ff, b"stub").unwrap();
        assert_eq!(bundled_ffmpeg_in(&root), Some(root_ff));

        let res_ff = res_dir.join("ffmpeg.exe");
        std::fs::write(&res_ff, b"stub").unwrap();
        assert_eq!(bundled_ffmpeg_in(&root), Some(res_ff));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn camera_clamps_edges_and_never_overshoots_overlap() {
        let cfg = export::CameraConfig {
            zoom: 2.0,
            zoom_in: 1.0,
            zoom_out: 1.35,
            hold: 1.8,
            stability: 0.75,
            anticipate: true,
            lead: 0.7,
        };
        let events = vec![
            CursorEvent { t: 2000, x: 0.08, y: 0.05, kind: "click".into(), key: None },
            CursorEvent { t: 4000, x: 0.92, y: 0.95, kind: "click".into(), key: None },
        ];
        let clusters = export::build_clusters(&events, &cfg);
        // 2 cú click cách nhau 2.0s phải gộp thành 1 cụm, giữ zoom và pan mượt (không zoom ra/vào liên tục).
        assert_eq!(clusters.len(), 1, "cụm gần nhau phải gộp");
        assert_eq!(clusters[0].pans.len(), 1, "2 góc đối diện phải sinh đúng 1 bước pan");
        assert!(
            clusters[0].pans[0].dur >= 0.90 && clusters[0].pans[0].dur <= 1.45,
            "pan_dur phải chậm 0.9-1.4s, thực tế={}",
            clusters[0].pans[0].dur
        );

        // Tại thời điểm đang giữ ở click 1 (t = 2.65s): zoom đầy 2.0x, kẹp biên về 0.25 (= 0.5/2.0).
        let cam1 = export::camera_at(&clusters, 2.65, &cfg);
        assert!((cam1.scale - 2.0).abs() < 1e-3, "scale={}", cam1.scale);
        assert!((cam1.cx_eff - 0.25).abs() < 1e-3, "cx_eff={}", cam1.cx_eff);
        assert!((cam1.cy_eff - 0.25).abs() < 1e-3, "cy_eff={}", cam1.cy_eff);

        // Quét toàn bộ timeline ở 60fps: không bao giờ vượt biên [0,1] và không nhảy bậc.
        let mut prev = export::camera_at(&clusters, 0.0, &cfg);
        let mut max_dscale = 0.0f64;
        let mut max_dc = 0.0f64;
        for f in 1..=600 {
            let t = f as f64 / 60.0;
            let cur = export::camera_at(&clusters, t, &cfg);
            assert!(cur.left >= -1e-9 && cur.left + cur.view_w <= 1.0 + 1e-9);
            assert!(cur.top >= -1e-9 && cur.top + cur.view_w <= 1.0 + 1e-9);
            max_dscale = max_dscale.max((cur.scale - prev.scale).abs());
            max_dc = max_dc.max((cur.cx_eff - prev.cx_eff).hypot(cur.cy_eff - prev.cy_eff));
            prev = cur;
        }
        assert!(max_dscale < 0.06, "thay đổi scale quá gắt: {max_dscale}");
        assert!(max_dc < 0.04, "thay đổi tâm quá gắt: {max_dc}");
    }

    #[test]
    fn camera_anticipatory_zoom_arrives_by_click() {
        let cfg = export::CameraConfig::default(); // anticipate=true, lead=0.7, zoom=1.65
        let events = vec![CursorEvent { t: 5000, x: 0.80, y: 0.30, kind: "click".into(), key: None }];
        let clusters = export::build_clusters(&events, &cfg);
        assert_eq!(clusters.len(), 1);
        // Zoom bắt đầu 0.7s trước click và đầy đúng lúc click.
        assert!((clusters[0].enter_start - 4.3).abs() < 1e-9, "enter_start={}", clusters[0].enter_start);
        assert!((clusters[0].enter_end - 5.0).abs() < 1e-9, "enter_end={}", clusters[0].enter_end);
        let before = export::camera_at(&clusters, 4.29, &cfg);
        assert!((before.scale - 1.0).abs() < 1e-9, "trước lead phải chưa zoom: {}", before.scale);
        let mid = export::camera_at(&clusters, 4.65, &cfg);
        assert!(mid.scale > 1.15 && mid.scale < 1.55, "giữa lead zoom dở dang: {}", mid.scale);
        assert!(mid.cx_eff > 0.55, "tâm phải trượt dần về điểm click: {}", mid.cx_eff);
        let at_click = export::camera_at(&clusters, 5.0, &cfg);
        assert!((at_click.scale - 1.65).abs() < 1e-3, "đúng lúc click phải đầy zoom: {}", at_click.scale);
        let held = export::camera_at(&clusters, 6.0, &cfg);
        assert!((held.scale - 1.65).abs() < 1e-3, "giữ zoom sau click: {}", held.scale);

        // Click quá sớm: lead kẹp ở đầu video, vẫn đầy zoom tại click.
        let early = vec![CursorEvent { t: 200, x: 0.5, y: 0.5, kind: "click".into(), key: None }];
        let ec = export::build_clusters(&early, &cfg);
        assert_eq!(ec[0].enter_start, 0.0);
        let e_click = export::camera_at(&ec, 0.2, &cfg);
        assert!((e_click.scale - 1.65).abs() < 1e-3, "click sớm scale={}", e_click.scale);

        // Hai click gần nhau: gộp 1 cụm, không zoom ra/vào (scale giữ đầy giữa hai click).
        let near = vec![
            CursorEvent { t: 3000, x: 0.30, y: 0.50, kind: "click".into(), key: None },
            CursorEvent { t: 4600, x: 0.72, y: 0.50, kind: "click".into(), key: None },
        ];
        let nc = export::build_clusters(&near, &cfg);
        assert_eq!(nc.len(), 1, "click gần nhau phải gộp, không bơm zoom");
        for t in [3.0, 3.8, 4.6] {
            let cam = export::camera_at(&nc, t, &cfg);
            assert!((cam.scale - 1.65).abs() < 1e-3, "t={t} scale={}", cam.scale);
        }
    }

    #[test]
    fn camera_dead_zone_and_alternating_clicks_stay_steady() {
        let cfg = export::CameraConfig::default(); // zoom=1.65 (view_w=0.606), stability=0.75 (dead zone ~63.5%)
        // 1. Các click nằm trong vùng an toàn quanh tâm (0.50, 0.50) -> KHÔNG pan.
        let in_zone = vec![
            CursorEvent { t: 2000, x: 0.50, y: 0.50, kind: "click".into(), key: None },
            CursorEvent { t: 3500, x: 0.62, y: 0.58, kind: "click".into(), key: None },
            CursorEvent { t: 5000, x: 0.40, y: 0.44, kind: "click".into(), key: None },
        ];
        let c1 = export::build_clusters(&in_zone, &cfg);
        assert_eq!(c1.len(), 1);
        assert!(
            c1[0].pans.is_empty(),
            "click trong dead zone không được pan, thực tế={:?}",
            c1[0].pans
        );

        // 2. Click luân phiên hai phía gần nhau (0.35 <-> 0.62) -> gộp giữ khung bao cả hai, 0 lần đổi hướng!
        let alternating = vec![
            CursorEvent { t: 2000, x: 0.35, y: 0.50, kind: "click".into(), key: None },
            CursorEvent { t: 3200, x: 0.62, y: 0.50, kind: "click".into(), key: None },
            CursorEvent { t: 4400, x: 0.36, y: 0.50, kind: "click".into(), key: None },
            CursorEvent { t: 5600, x: 0.61, y: 0.50, kind: "click".into(), key: None },
        ];
        let c2 = export::build_clusters(&alternating, &cfg);
        assert_eq!(c2.len(), 1);
        assert!(
            c2[0].pans.is_empty(),
            "click luân phiên vừa 1 khung không được lia qua lại, thực tế={:?}",
            c2[0].pans
        );
        assert!((c2[0].init_x - 0.485).abs() < 0.02, "tâm gộp={}", c2[0].init_x);
    }

    #[test]
    fn camera_pan_metrics_on_real_recording() {
        let meta_path = work_dir().join("quay-1796830342.clicks.json");
        if !meta_path.exists() {
            return;
        }
        let meta_txt = std::fs::read_to_string(&meta_path).expect("đọc clicks.json");
        let meta: serde_json::Value = serde_json::from_str(&meta_txt).expect("parse clicks.json");
        let events: Vec<CursorEvent> =
            serde_json::from_value(meta["events"].clone()).expect("parse events");
        let dur_s = meta["duration_ms"].as_f64().unwrap_or(21580.0) / 1000.0;

        let cfg = export::CameraConfig::default();
        let clusters = export::build_clusters(&events, &cfg);
        let total_pans: usize = clusters.iter().map(|c| c.pans.len()).sum();

        let fps = 60.0;
        let frames = (dur_s * fps).ceil() as usize;
        let mut prev = export::camera_at(&clusters, 0.0, &cfg);
        let mut max_vel = 0.0f64;
        let mut total_travel = 0.0f64;
        let mut last_dx = 0i8;
        let mut last_dy = 0i8;
        let mut revs_x = 0usize;
        let mut revs_y = 0usize;

        for f in 1..=frames {
            let t = f as f64 / fps;
            let cur = export::camera_at(&clusters, t, &cfg);
            let dx = cur.cx_eff - prev.cx_eff;
            let dy = cur.cy_eff - prev.cy_eff;
            let step = dx.hypot(dy);
            total_travel += step;
            max_vel = max_vel.max(step * fps);
            if dx.abs() > 1e-4 {
                let d = if dx > 0.0 { 1 } else { -1 };
                if last_dx != 0 && d != last_dx {
                    revs_x += 1;
                }
                last_dx = d;
            }
            if dy.abs() > 1e-4 {
                let d = if dy > 0.0 { 1 } else { -1 };
                if last_dy != 0 && d != last_dy {
                    revs_y += 1;
                }
                last_dy = d;
            }
            prev = cur;
        }

        println!(
            "PAN_METRICS_REAL clusters={} pans={} revs_x={} revs_y={} max_vel={:.3}/s travel={:.3}",
            clusters.len(),
            total_pans,
            revs_x,
            revs_y,
            max_vel,
            total_travel
        );
        assert!(total_pans <= 2, "số bước pan quá nhiều: {total_pans}");
        assert!(revs_x + revs_y <= 4, "số lần đổi hướng quá nhiều: {}", revs_x + revs_y);
        assert!(max_vel < 0.60, "vận tốc pan quá nhanh: {max_vel}");
    }

    #[test]
    fn layout_preserves_aspect_without_distortion() {
        let src_w = 1536u32;
        let src_h = 960u32;
        let src_ar = src_w as f64 / src_h as f64;
        for fmt in [export::ExportFormat::Mp4, export::ExportFormat::Gif] {
            for ratio in [
                export::AspectRatio::Original,
                export::AspectRatio::Ratio16x9,
                export::AspectRatio::Ratio9x16,
                export::AspectRatio::Ratio1x1,
            ] {
                let (cw, ch, px, py, iw, ih) =
                    export::compute_layout(src_w, src_h, 5.0, ratio, fmt, "1080");
                assert_eq!(cw % 2, 0);
                assert_eq!(ch % 2, 0);
                assert_eq!(iw % 2, 0);
                assert_eq!(ih % 2, 0);
                assert!(px * 2 + iw <= cw);
                assert!(py * 2 + ih <= ch);
                let inner_ar = iw as f64 / ih as f64;
                assert!(
                    (inner_ar - src_ar).abs() / src_ar < 0.015,
                    "méo hình ở {:?}/{:?}: inner={}x{} ({:.3}) vs src ({:.3})",
                    fmt,
                    ratio,
                    iw,
                    ih,
                    inner_ar,
                    src_ar
                );
            }
        }
    }

    #[test]
    fn layout_resolution_1080_and_source_keep_sharpness() {
        // Nguồn 1920x1080, padding 0: 1080p phải ra đúng 1920x1080 (trước đây
        // bị khóa 1280x720 nên mờ), 720p ra 1280x720, source giữ nguyên.
        let l = |res: &str| {
            export::compute_layout(1920, 1080, 0.0, export::AspectRatio::Original, export::ExportFormat::Mp4, res)
        };
        assert_eq!((l("1080").0, l("1080").1), (1920, 1080));
        assert_eq!((l("720").0, l("720").1), (1280, 720));
        assert_eq!((l("source").4, l("source").5), (1920, 1080));
        // Nguồn 2560x1440: source giữ 2560, 1440p canvas 2560x1440.
        let big = export::compute_layout(2560, 1440, 0.0, export::AspectRatio::Original, export::ExportFormat::Mp4, "source");
        assert_eq!((big.4, big.5), (2560, 1440));
        // Nguồn nhỏ không upscale: 1366x768 chọn 1080 vẫn giữ 1366x768.
        let small = export::compute_layout(1366, 768, 0.0, export::AspectRatio::Original, export::ExportFormat::Mp4, "1080");
        assert_eq!((small.0, small.1), (1366, 768));
        // 16:9 ở 1080 = 1920x1080.
        let wide = export::compute_layout(1920, 1080, 5.0, export::AspectRatio::Ratio16x9, export::ExportFormat::Mp4, "1080");
        assert_eq!((wide.0, wide.1), (1920, 1080));
    }

    #[test]
    fn cursor_smoothing_locks_exact_click_point() {
        let events = vec![
            CursorEvent { t: 0, x: 0.10, y: 0.10, kind: "move".into(), key: None },
            CursorEvent { t: 500, x: 0.40, y: 0.30, kind: "move".into(), key: None },
            CursorEvent { t: 1000, x: 0.80, y: 0.60, kind: "click".into(), key: None },
            CursorEvent { t: 1500, x: 0.85, y: 0.65, kind: "move".into(), key: None },
        ];
        let clicks: Vec<&CursorEvent> = events.iter().filter(|e| e.kind == "click").collect();
        let (x, y) = export::cursor_at(&events, &clicks, 1.0, 0.85);
        assert!((x - 0.80).abs() < 1e-6, "click x={x}");
        assert!((y - 0.60).abs() < 1e-6, "click y={y}");
    }

    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn mouse_state_reads_real_cursor() {
        let (x, y, _down) = mouse_state().expect("mouse_state phải đọc được chuột thật");
        let (w, h) = display_points().expect("display_points");
        println!("cursor=({x:.0},{y:.0}) display={w:.0}x{h:.0}");
        assert!(x >= 0.0 && x <= w && y >= 0.0 && y <= h);
    }

    #[test]
    fn export_zoom_cursor_follow_clicks() {
        // Dùng video quay thật 21.6s + metadata click thật để kiểm chứng tốc độ & độ mượt 60fps.
        let input = work_dir().join("quay-1796830342.mp4");
        let meta_path = work_dir().join("quay-1796830342.clicks.json");
        if !input.exists() || !meta_path.exists() {
            return;
        }
        let meta_txt = std::fs::read_to_string(&meta_path).expect("đọc clicks.json");
        let meta: serde_json::Value = serde_json::from_str(&meta_txt).expect("parse clicks.json");
        let events: Vec<CursorEvent> =
            serde_json::from_value(meta["events"].clone()).expect("parse events");
        let ffmpeg = ffmpeg_path().expect("ffmpeg");
        let t0 = Instant::now();
        let out = export::run_export(
            &ffmpeg,
            &work_dir(),
            input.to_string_lossy().to_string(),
            events,
            export::ExportOptions {
                camera: export::CameraConfig::default(),
                highlight: 64,
                smoothing: 0.55,
                bg: "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)".into(),
                padding_pct: 5.0,
                border_radius: 16.0,
                aspect_ratio: export::AspectRatio::Original,
                format: export::ExportFormat::Mp4,
                trim_start: None,
                trim_end: None,
                ..Default::default()
            },
            &|_| {},
        )
        .expect("export phải chạy được");
        let elapsed = t0.elapsed().as_secs_f64();
        println!("EXPORT_OUT={out} elapsed={elapsed:.2}s");
        assert!(PathBuf::from(&out).exists());
    }

    #[test]
    fn export_pro_features_aspect_gif_trim() {
        let input = work_dir().join("quay-1796830342.mp4");
        let meta_path = work_dir().join("quay-1796830342.clicks.json");
        if !input.exists() || !meta_path.exists() {
            return;
        }
        let meta_txt = std::fs::read_to_string(&meta_path).expect("đọc clicks.json");
        let meta: serde_json::Value = serde_json::from_str(&meta_txt).expect("parse clicks.json");
        let events: Vec<CursorEvent> =
            serde_json::from_value(meta["events"].clone()).expect("parse events");
        let ffmpeg = ffmpeg_path().expect("ffmpeg");

        let cases = [
            (
                "trim_16x9_mp4",
                export::AspectRatio::Ratio16x9,
                export::ExportFormat::Mp4,
                Some(10.0),
                Some(15.0),
            ),
            (
                "trim_9x16_mp4",
                export::AspectRatio::Ratio9x16,
                export::ExportFormat::Mp4,
                Some(11.0),
                Some(15.0),
            ),
            (
                "trim_1x1_mp4",
                export::AspectRatio::Ratio1x1,
                export::ExportFormat::Mp4,
                Some(11.0),
                Some(15.0),
            ),
            (
                "trim_16x9_gif",
                export::AspectRatio::Ratio16x9,
                export::ExportFormat::Gif,
                Some(11.5),
                Some(15.5),
            ),
        ];

        for (label, ratio, fmt, ts, te) in cases {
            let t0 = Instant::now();
            let out = export::run_export(
                &ffmpeg,
                &work_dir(),
                input.to_string_lossy().to_string(),
                events.clone(),
                export::ExportOptions {
                    camera: export::CameraConfig::default(),
                    highlight: 64,
                    smoothing: 0.55,
                    bg: "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)".into(),
                    padding_pct: 5.0,
                    border_radius: 16.0,
                    aspect_ratio: ratio,
                    format: fmt,
                    trim_start: ts,
                    trim_end: te,
                    ..Default::default()
                },
                &|_| {},
            )
            .unwrap_or_else(|e| panic!("export {label} lỗi: {e}"));
            let meta_f = std::fs::metadata(&out).expect("file metadata");
            println!(
                "PRO_EXPORT[{label}]={out} size={}KB elapsed={:.2}s",
                meta_f.len() / 1024,
                t0.elapsed().as_secs_f64()
            );
            assert!(meta_f.len() > 20_000, "{label} quá nhỏ: {}B", meta_f.len());
        }
    }

    #[test]
    fn media_overlay_geometry_active_and_schema_defaults() {
        // Schema camelCase + "loop" + trường thiếu vẫn parse, opacity/volume = 1.
        let o: export::MediaOverlay = serde_json::from_value(serde_json::json!({
            "id": 7, "kind": "video", "path": "C:\\clip.mp4", "name": "clip.mp4",
            "start": 2.0, "end": 5.0, "x": 0.25, "y": 0.5, "w": 0.5, "h": 0.25,
            "radius": 16.0, "loop": true, "trimStart": 1.5,
            "naturalW": 640.0, "naturalH": 360.0, "sourceDuration": 9.0
        }))
        .expect("parse media overlay");
        assert!(o.loop_ && o.trim_start == 1.5 && o.opacity == 1.0 && o.volume == 1.0);
        assert!(export::media_overlay_is_video(&o));

        // Chuẩn hóa -> pixel trên canvas 1280x720; radius giữ nguyên ở thang 1280.
        let r = export::media_overlay_rect(&o, 1280, 720);
        assert_eq!((r.x, r.y, r.w, r.h), (320, 360, 640, 180));
        assert_eq!(r.radius_px, 16.0);
        // Canvas hẹp một nửa -> radius co một nửa; radius quá lớn kẹp nửa cạnh ngắn.
        assert_eq!(export::media_overlay_rect(&o, 640, 360).radius_px, 8.0);
        let mut big = o.clone();
        big.radius = 10_000.0;
        assert_eq!(export::media_overlay_rect(&big, 1280, 720).radius_px, 90.0);

        // Cửa sổ hiện bao gồm hai đầu, như chữ chèn.
        assert!(!export::media_overlay_active(&o, 1.99));
        assert!(export::media_overlay_active(&o, 2.0));
        assert!(export::media_overlay_active(&o, 5.0));
        assert!(!export::media_overlay_active(&o, 5.01));
    }

    #[test]
    fn cursor_hide_idle_fades_after_1_2s_still() {
        let ev = |t: u64, x: f64, kind: &str| CursorEvent {
            t,
            x,
            y: 0.5,
            kind: kind.into(),
            key: None,
        };
        // Di chuyển tới 1.0s, heartbeat đứng yên mỗi 100ms, click lúc 4.0s.
        let mut events = vec![ev(0, 0.1, "move"), ev(1000, 0.5, "move")];
        for i in 1..=20 {
            events.push(ev(1000 + i * 100, 0.5, "move"));
        }
        events.push(ev(4000, 0.5, "click"));
        let activity = export::cursor_activity_times(&events);
        assert_eq!(activity, vec![0.0, 1.0, 4.0]);
        // Tắt option: luôn rõ. Bật: rõ tới 2.2, fade giữa 2.2-2.5, ẩn sau đó,
        // click lúc 4.0 hiện lại ngay.
        assert_eq!(export::cursor_idle_alpha(&activity, 3.0, false), 1.0);
        assert_eq!(export::cursor_idle_alpha(&activity, 2.2, true), 1.0);
        let mid = export::cursor_idle_alpha(&activity, 2.35, true);
        assert!((mid - 0.5).abs() < 1e-9, "mid={mid}");
        assert_eq!(export::cursor_idle_alpha(&activity, 2.5, true), 0.0);
        assert_eq!(export::cursor_idle_alpha(&activity, 3.9, true), 0.0);
        assert_eq!(export::cursor_idle_alpha(&activity, 4.0, true), 1.0);
    }

    #[test]
    fn windows_dpi_scale_150_preserves_physical_coords_for_cursor_and_roi() {
        // P0-2: Windows màn hình 1920x1080 physical ở scale 150% (1.5):
        // monitor_coords_from_physical giữ nguyên physical px (1920x1080),
        // nên click góc phải-dưới (1728, 972) chuẩn hoá đúng (0.9, 0.9) và inside = true.
        let (ox, oy, mw, mh) = monitor_coords_from_physical(0, 0, 1920, 1080, 1.5, true);
        assert_eq!((ox, oy, mw, mh), (0.0, 0.0, 1920.0, 1080.0));
        let (nx, ny, inside) = normalize_cursor_pos(1728.0, 972.0, (ox, oy), (mw, mh));
        assert!(inside, "click góc phải-dưới ở Windows 150% phải nằm trong màn hình");
        assert!((nx - 0.9).abs() < 1e-6 && (ny - 0.9).abs() < 1e-6);

        // Đa màn hình: màn phụ đặt bên phải tại x=1920 (physical), scale 125%:
        let (sx, sy, sw, sh) = monitor_coords_from_physical(1920, 0, 2560, 1440, 1.25, true);
        assert_eq!((sx, sy, sw, sh), (1920.0, 0.0, 2560.0, 1440.0));
        // ROI nửa phải màn phụ (x=0.5, y=0.0, w=0.5, h=1.0):
        let roi_origin = (sx + 0.5 * sw, sy);
        let roi_size = (0.5 * sw, sh);
        let (rx, ry, r_in) = normalize_cursor_pos(1920.0 + 1920.0, 720.0, roi_origin, roi_size);
        assert!(r_in && (rx - 0.5).abs() < 1e-6 && (ry - 0.5).abs() < 1e-6);

        // macOS Retina 2x (3072x1920 px -> 1536x960 pt): chia scale khớp CGEventGetLocation.
        let (mx, my, mmw, mmh) = monitor_coords_from_physical(0, 0, 3072, 1920, 2.0, false);
        assert_eq!((mx, my, mmw, mmh), (0.0, 0.0, 1536.0, 960.0));
    }

    #[test]
    fn bundled_ffmpeg_macos_lookup_finds_resources_binary() {
        let base = std::env::temp_dir().join(format!(
            "ssr-mac-ff-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let macos_dir = base.join("Contents/MacOS");
        let res_dir = base.join("Contents/Resources");
        std::fs::create_dir_all(&macos_dir).unwrap();
        std::fs::create_dir_all(&res_dir).unwrap();
        assert!(bundled_ffmpeg_macos_in(&macos_dir).is_none());
        let ff = res_dir.join("ffmpeg");
        std::fs::write(&ff, b"#!/bin/sh\n").unwrap();
        let found = bundled_ffmpeg_macos_in(&macos_dir).expect("phải tìm thấy Resources/ffmpeg");
        assert_eq!(found.canonicalize().unwrap(), ff.canonicalize().unwrap());
        let _ = std::fs::remove_dir_all(&base);
    }
}
