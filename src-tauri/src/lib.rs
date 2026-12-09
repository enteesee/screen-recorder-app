mod capture;

use device_query::{DeviceQuery, DeviceState, MouseState};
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

fn screen_size() -> (u32, u32) {
    // macOS: đọc độ phân giải qua system_profiler (chậm nhưng chỉ gọi 1 lần).
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = Command::new("system_profiler").arg("SPDisplaysDataType").output() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("Resolution:") {
                    let nums: Vec<u32> = line
                        .split(|c: char| !c.is_ascii_digit())
                        .filter(|s| !s.is_empty())
                        .filter_map(|s| s.parse().ok())
                        .collect();
                    if nums.len() >= 2 {
                        return (nums[0], nums[1]);
                    }
                }
            }
        }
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
    let state = DeviceState::new();
    let mouse: MouseState = state.get_mouse();
    mouse.coords
}

fn spawn_cursor_logger(
    stop_flag: Arc<AtomicBool>,
    events: Arc<Mutex<Vec<CursorEvent>>>,
    started: Instant,
    screen: (f64, f64),
) {
    std::thread::spawn(move || {
        let state = DeviceState::new();
        let mut was_down = false;
        let mut last_pos = (-9999i32, -9999i32);
        while !stop_flag.load(Ordering::Relaxed) {
            let mouse: MouseState = state.get_mouse();
            let (px, py) = mouse.coords;
            let down = mouse.button_pressed.get(1).copied().unwrap_or(false);
            let t = started.elapsed().as_millis() as u64;
            let x = (px as f64 / screen.0).clamp(0.0, 1.0);
            let y = (py as f64 / screen.1).clamp(0.0, 1.0);
            if down && !was_down {
                events.lock().unwrap().push(CursorEvent { t, x, y, kind: "click".into() });
            } else if (px - last_pos.0).abs() + (py - last_pos.1).abs() > 6 {
                events.lock().unwrap().push(CursorEvent { t, x, y, kind: "move".into() });
                last_pos = (px, py);
            }
            was_down = down;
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
    let child = {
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
    std::thread::sleep(Duration::from_millis(900));
    let mut child = child;
    if let Ok(Some(status)) = child.try_wait() {
        let log = std::fs::read_to_string(work_dir().join("sck-record.log")).unwrap_or_default();
        return Err(format!(
            "Quay màn hình chưa chạy được (mã {status}). Hãy cấp quyền Screen Recording cho app trong System Settings > Privacy & Security > Screen Recording, mở lại app rồi quay lại. Chi tiết: {}",
            log.trim()
        ));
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
    // Gom click thành đoạn zoom (cùng thuật toán với preview).
    let clicks: Vec<&CursorEvent> = events.iter().filter(|e| e.kind == "click").collect();
    let mut segs: Vec<(f64, f64, f64, f64)> = Vec::new();
    for c in clicks {
        let ct = c.t as f64 / 1000.0;
        if let Some(last) = segs.last_mut() {
            if ct - (last.1 - hold) < 2.0 {
                last.1 = ct + hold;
                last.2 = (last.2 + c.x) / 2.0;
                last.3 = (last.3 + c.y) / 2.0;
                continue;
            }
        }
        segs.push(( (ct - 0.45).max(0.0), ct + hold, c.x, c.y ));
    }
    // k(t): mức zoom theo thời gian; cx/cy: tâm zoom.
    let (mut k_expr, mut cx_expr, mut cy_expr) = ("0".to_string(), "0.5".to_string(), "0.5".to_string());
    for (start, end, cx, cy) in &segs {
        let k = format!("({}* (1-{}))", ss(start - 0.5, *start), ss(*end, end + 0.5));
        k_expr = format!("max({k_expr},{k})");
        cx_expr = format!("({cx_expr}+({cx:.4}-0.5)*{k})");
        cy_expr = format!("({cy_expr}+({cy:.4}-0.5)*{k})");
    }
    let z = format!("(1+{:.3}*{k_expr})", zoom - 1.0);
    let crop = format!(
        "crop=w='iw/{z}':h='ih/{z}':x='min(max(iw*{cx_expr}-ow/2,0),iw-ow)':y='min(max(ih*{cy_expr}-oh/2,0),ih-oh)',scale=1280:720:flags=lanczos"
    );
    // Vòng highlight: vẽ hộp viền vàng quanh điểm click trong 0.55s.
    let mut filter = crop;
    for c in events.iter().filter(|e| e.kind == "click") {
        let ct = c.t as f64 / 1000.0;
        // Vị trí click sau khi zoom xấp xỉ: chiếu qua tâm/mức zoom tại thời điểm click.
        let x = (0.5 + (c.x - 0.5) * zoom) * 1280.0;
        let y = (0.5 + (c.y - 0.5) * zoom) * 720.0;
        let r = highlight as f64 / 2.0;
        filter += &format!(
            ",drawbox=x={:.0}:y={:.0}:w={highlight}:h={highlight}:color=yellow@0.9:t=5:enable='between(t,{:.3},{:.3})'",
            (x - r).max(0.0),
            (y - r).max(0.0),
            ct - 0.1,
            ct + 0.55
        );
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let out = work_dir().join(format!("xuat-{stamp}.mp4"));
    let output = Command::new(&ffmpeg)
        .args(["-y", "-hide_banner", "-i", &input_path, "-vf", &filter,
               "-c:v", "libx264", "-preset", "medium", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-movflags", "+faststart"])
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
