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
use tauri::Emitter;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
    pub scale: f64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct RoiRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl RoiRect {
    pub fn sanitized(&self) -> Self {
        let x = self.x.clamp(0.0, 0.95);
        let y = self.y.clamp(0.0, 0.95);
        let width = self.width.clamp(0.05, (1.0 - x).max(0.05));
        let height = self.height.clamp(0.05, (1.0 - y).max(0.05));
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct CaptureRegion {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl CaptureRegion {
    fn from_monitor_and_roi(mon: &MonitorInfo, roi: Option<RoiRect>) -> Self {
        let mw = (mon.width as f64).max(1.0);
        let mh = (mon.height as f64).max(1.0);
        if let Some(r) = roi {
            let r = r.sanitized();
            Self {
                x: mon.x as f64 + r.x * mw,
                y: mon.y as f64 + r.y * mh,
                w: (r.width * mw).max(1.0),
                h: (r.height * mh).max(1.0),
            }
        } else {
            Self {
                x: mon.x as f64,
                y: mon.y as f64,
                w: mw,
                h: mh,
            }
        }
    }

    /// Chuẩn hóa tọa độ màn hình `(px, py)` về `(0..1, 0..1)` trong vùng quay.
    /// Trả về `(x_clamped, y_clamped, is_inside_roi)`.
    fn normalize_point(&self, px: f64, py: f64) -> (f64, f64, bool) {
        let nx = (px - self.x) / self.w.max(1.0);
        let ny = (py - self.y) / self.h.max(1.0);
        let inside = (0.0..=1.0).contains(&nx) && (0.0..=1.0).contains(&ny);
        (nx.clamp(0.0, 1.0), ny.clamp(0.0, 1.0), inside)
    }
}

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
    let mut cmd = Command::new(probe);
    cmd.arg("ffmpeg");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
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
        pub fn CGGetActiveDisplayList(
            max_displays: u32,
            active_displays: *mut u32,
            display_count: *mut u32,
        ) -> i32;
        pub fn CGDisplayPixelsWide(display: u32) -> usize;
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

fn list_monitors_impl() -> Vec<MonitorInfo> {
    #[cfg(target_os = "windows")]
    {
        let mons = capture::windows::list_monitors();
        if !mons.is_empty() {
            return mons;
        }
    }
    #[cfg(target_os = "macos")]
    unsafe {
        let mut ids = [0u32; 16];
        let mut count: u32 = 0;
        if cg::CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) == 0
            && count > 0
        {
            let main_id = cg::CGMainDisplayID();
            let mut out = Vec::with_capacity(count as usize);
            for (i, &did) in ids[..(count as usize).min(ids.len())].iter().enumerate() {
                let b = cg::CGDisplayBounds(did);
                let pw = cg::CGDisplayPixelsWide(did) as f64;
                let w = b.size.width.max(1.0);
                let h = b.size.height.max(1.0);
                let scale = if pw > 0.0 {
                    (pw / w).clamp(1.0, 4.0)
                } else {
                    1.0
                };
                out.push(MonitorInfo {
                    id: did.to_string(),
                    name: format!("Monitor {}", i + 1),
                    x: b.origin.x.round() as i32,
                    y: b.origin.y.round() as i32,
                    width: w.round() as u32,
                    height: h.round() as u32,
                    primary: did == main_id,
                    scale,
                });
            }
            if !out.is_empty() {
                return out;
            }
        }
    }
    let (w, h) = screen_size();
    vec![MonitorInfo {
        id: "0".into(),
        name: "Monitor 1".into(),
        x: 0,
        y: 0,
        width: w,
        height: h,
        primary: true,
        scale: 1.0,
    }]
}

#[tauri::command]
fn list_monitors() -> Vec<MonitorInfo> {
    list_monitors_impl()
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
    region: CaptureRegion,
) {
    std::thread::spawn(move || {
        let mut was_down = false;
        let mut last_pos = (f64::NAN, f64::NAN);
        let mut last_push = Instant::now() - Duration::from_millis(200);
        while !stop_flag.load(Ordering::Relaxed) {
            if let Some((px, py, down)) = mouse_state() {
                let t = started.elapsed().as_millis() as u64;
                let (x, y, inside) = region.normalize_point(px, py);
                if down && !was_down {
                    // Bỏ qua click nằm ngoài vùng ROI để camera không zoom vào ngoài khung quay.
                    if inside {
                        events
                            .lock()
                            .unwrap()
                            .push(CursorEvent { t, x, y, kind: "click".into() });
                        last_pos = (px, py);
                        last_push = Instant::now();
                    }
                } else if (px - last_pos.0).abs() + (py - last_pos.1).abs() > 1.0
                    || last_push.elapsed() >= Duration::from_millis(100)
                {
                    // Mẫu đường chuột thật ~60Hz khi di chuyển (clamp vào biên ROI), heartbeat 10Hz khi đứng yên.
                    events
                        .lock()
                        .unwrap()
                        .push(CursorEvent { t, x, y, kind: "move".into() });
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
fn start_recording(
    monitor_id: Option<String>,
    roi: Option<RoiRect>,
) -> Result<String, String> {
    let mut slot = RECORDING.lock().map_err(|_| "Lỗi khóa trạng thái quay".to_string())?;
    if slot.is_some() {
        return Err("Đang quay rồi".into());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let video_path = work_dir().join(format!("quay-{stamp}.mp4"));

    let monitors = list_monitors_impl();
    let selected_mon = monitor_id
        .as_deref()
        .and_then(|wanted| monitors.iter().find(|m| m.id == wanted))
        .or_else(|| monitors.iter().find(|m| m.primary))
        .or_else(|| monitors.first())
        .cloned()
        .unwrap_or_else(|| {
            let (w, h) = screen_size();
            MonitorInfo {
                id: "0".into(),
                name: "Monitor 1".into(),
                x: 0,
                y: 0,
                width: w,
                height: h,
                primary: true,
                scale: 1.0,
            }
        });
    let sanitized_roi = roi.map(|r| r.sanitized());
    let region = CaptureRegion::from_monitor_and_roi(&selected_mon, sanitized_roi);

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
            home().join(".local/bin/sck-record"),
            home().join("screen-recorder-app/src-tauri/helper/sck-record"),
        ];
        let helper = candidates.iter().find(|c| c.exists()).cloned()
            .ok_or("Chưa có helper quay ScreenCaptureKit (sck-record)")?;
        let mut cmd = Command::new(&helper);
        cmd.arg(&video_path);
        if !selected_mon.id.is_empty() && selected_mon.id != "0" {
            cmd.arg("--display").arg(&selected_mon.id);
        }
        if let Some(r) = sanitized_roi {
            cmd.arg("--roi")
                .arg(format!("{:.6},{:.6},{:.6},{:.6}", r.x, r.y, r.width, r.height));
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
        let (rec, started) = capture::windows::WindowsRecorder::start(
            video_path.clone(),
            Some(selected_mon.id.clone()),
            sanitized_roi,
        )?;
        (CaptureBackend::Windows(rec), started)
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (backend, started): (CaptureBackend, Instant) = {
        let _ = (&selected_mon, &sanitized_roi, &region);
        return Err("Hệ điều hành này chưa được hỗ trợ quay màn hình.".into());
    };

    let stop_flag = Arc::new(AtomicBool::new(false));
    let events = Arc::new(Mutex::new(Vec::new()));
    spawn_cursor_logger(stop_flag.clone(), events.clone(), started, region);
    *slot = Some(Recording {
        backend,
        stop_flag,
        events,
        started,
        video_path: video_path.clone(),
        screen: (region.w, region.h),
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
    aspect_ratio: Option<String>,
    format: Option<String>,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    fps: Option<u32>,
    quality: Option<String>,
    cursor_style: Option<String>,
    cursor_size: Option<f64>,
    highlight_color: Option<String>,
    cursor_visibility: Option<String>,
    text_overlays: Option<Vec<export::TextOverlay>>,
) -> Result<String, String> {
    let ffmpeg = ffmpeg_path().ok_or("Chưa có FFmpeg trên máy")?;
    let opts = export::ExportOptions {
        camera: export::CameraConfig {
            zoom,
            zoom_in: zoom_in.unwrap_or(1.0),
            zoom_out: zoom_out.unwrap_or(1.35),
            hold,
            stability: stability.unwrap_or(0.75),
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
        quality: export::ExportQuality::from_str_opt(quality.as_deref()),
        cursor_style: export::CursorStyle::from_str_opt(cursor_style.as_deref()),
        cursor_size: cursor_size.unwrap_or(1.0),
        highlight_color: highlight_color.unwrap_or_else(|| "#facc15".into()),
        cursor_visibility: export::CursorVisibility::from_str_opt(cursor_visibility.as_deref()),
        text_overlays: text_overlays.unwrap_or_default(),
    };
    let dir = work_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let on_progress: Box<dyn FnMut(export::ExportProgress) + Send> = Box::new(move |prog| {
            let _ = app.emit("export-progress", prog);
        });
        export::run_export(&ffmpeg, &dir, input_path, events, opts, Some(on_progress))
    })
    .await
    .map_err(|e| format!("Luồng xuất video bị gián đoạn: {e}"))?
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            platform_info,
            list_monitors,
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
        };
        let events = vec![
            CursorEvent { t: 2000, x: 0.08, y: 0.05, kind: "click".into() },
            CursorEvent { t: 4000, x: 0.92, y: 0.95, kind: "click".into() },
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
    fn camera_dead_zone_and_alternating_clicks_stay_steady() {
        let cfg = export::CameraConfig::default(); // zoom=1.65 (view_w=0.606), stability=0.75 (dead zone ~63.5%)
        // 1. Các click nằm trong vùng an toàn quanh tâm (0.50, 0.50) -> KHÔNG pan.
        let in_zone = vec![
            CursorEvent { t: 2000, x: 0.50, y: 0.50, kind: "click".into() },
            CursorEvent { t: 3500, x: 0.62, y: 0.58, kind: "click".into() },
            CursorEvent { t: 5000, x: 0.40, y: 0.44, kind: "click".into() },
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
            CursorEvent { t: 2000, x: 0.35, y: 0.50, kind: "click".into() },
            CursorEvent { t: 3200, x: 0.62, y: 0.50, kind: "click".into() },
            CursorEvent { t: 4400, x: 0.36, y: 0.50, kind: "click".into() },
            CursorEvent { t: 5600, x: 0.61, y: 0.50, kind: "click".into() },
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
                    export::compute_layout(src_w, src_h, 5.0, ratio, fmt);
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
    fn cursor_smoothing_locks_exact_click_point() {
        let events = vec![
            CursorEvent { t: 0, x: 0.10, y: 0.10, kind: "move".into() },
            CursorEvent { t: 500, x: 0.40, y: 0.30, kind: "move".into() },
            CursorEvent { t: 1000, x: 0.80, y: 0.60, kind: "click".into() },
            CursorEvent { t: 1500, x: 0.85, y: 0.65, kind: "move".into() },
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
                fps: Some(60),
                quality: export::ExportQuality::Balanced,
                cursor_style: export::CursorStyle::Mac,
                cursor_size: 1.0,
                highlight_color: "#facc15".into(),
                cursor_visibility: export::CursorVisibility::Always,
                text_overlays: Vec::new(),
            },
            None,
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
                    fps: Some(60),
                    quality: export::ExportQuality::Balanced,
                    cursor_style: export::CursorStyle::Mac,
                    cursor_size: 1.0,
                    highlight_color: "#facc15".into(),
                    cursor_visibility: export::CursorVisibility::Always,
                    text_overlays: Vec::new(),
                },
                None,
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
    fn roi_normalization_ignores_outside_clicks_and_clamps_cursor() {
        let mon = MonitorInfo {
            id: "mon-2".into(),
            name: "Monitor 2".into(),
            x: 1920,
            y: 0,
            width: 1000,
            height: 800,
            primary: false,
            scale: 1.0,
        };
        let roi = RoiRect {
            x: 0.2,
            y: 0.25,
            width: 0.5,
            height: 0.5,
        };
        let region = CaptureRegion::from_monitor_and_roi(&mon, Some(roi));
        // ROI covers x=[2120, 2620], y=[200, 600]
        let (cx, cy, inside) = region.normalize_point(2370.0, 400.0);
        assert!(inside);
        assert!((cx - 0.5).abs() < 1e-6);
        assert!((cy - 0.5).abs() < 1e-6);

        let (ox, oy, outside) = region.normalize_point(1950.0, 750.0);
        assert!(!outside);
        assert_eq!(ox, 0.0);
        assert_eq!(oy, 1.0);
    }

    #[test]
    fn cursor_visibility_click_only_fade_window() {
        let ev = CursorEvent {
            t: 5000,
            x: 0.5,
            y: 0.5,
            kind: "click".into(),
        };
        let clicks = vec![&ev];
        assert_eq!(
            export::cursor_opacity_at(&clicks, 4.0, export::CursorVisibility::ClickOnly),
            0.0
        );
        assert_eq!(
            export::cursor_opacity_at(&clicks, 5.0, export::CursorVisibility::ClickOnly),
            1.0
        );
        let mid_fade = export::cursor_opacity_at(&clicks, 5.68, export::CursorVisibility::ClickOnly);
        assert!(mid_fade > 0.0 && mid_fade < 1.0, "fade={mid_fade}");
        assert_eq!(
            export::cursor_opacity_at(&clicks, 6.0, export::CursorVisibility::ClickOnly),
            0.0
        );
        assert_eq!(
            export::cursor_opacity_at(&clicks, 4.0, export::CursorVisibility::Always),
            1.0
        );
    }

    #[test]
    fn drawtext_filter_escapes_and_applies_trim() {
        let overlays = vec![export::TextOverlay {
            id: "1".into(),
            text: "Step 1: 50% done".into(),
            start: 4.0,
            end: 7.5,
            x: 0.5,
            y: 0.85,
            font_size: 36.0,
            color: "#ffffff".into(),
            bg: true,
        }];
        let f = export::build_drawtext_filter(&overlays, 2.0, Some(6.0), 40, 20, 1280, 720, 1.0)
            .expect("filter should be built");
        assert!(f.contains("expansion=none"));
        assert!(f.contains("Step 1\\: 50% done"));
        assert!(f.contains("between(t,2.000,5.500)"));
        assert!(f.contains("box=1"));
    }

    #[test]
    fn small_quality_limits_canvas_width_to_1280() {
        let (cw, ch, _px, _py, iw, ih) = export::compute_layout_for_quality(
            2560,
            1440,
            5.0,
            export::AspectRatio::Original,
            export::ExportFormat::Mp4,
            export::ExportQuality::Small,
        );
        assert!(cw <= 1280, "cw={cw}");
        assert_eq!(cw % 2, 0);
        assert_eq!(ch % 2, 0);
        assert_eq!(iw % 2, 0);
        assert_eq!(ih % 2, 0);
    }
}
