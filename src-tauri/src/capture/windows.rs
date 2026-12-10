//! Capture Windows thật bằng Windows Graphics Capture (WGC) + Direct3D11 +
//! Media Foundation H.264 SinkWriter + Win32 cursor/click polling.
//!
//! Thiết kế:
//! - Quay màn hình chính (primary monitor) qua `IGraphicsCaptureItemInterop::CreateForMonitor`.
//! - Tắt cursor gốc trong video (`SetIsCursorCaptureEnabled(false)`) để editor/export vẽ lại cursor sắc nét.
//! - Dùng `Direct3D11CaptureFramePool::CreateFreeThreaded` trên worker thread riêng (MTA),
//!   copy texture GPU -> staging CPU BGRA -> ghi H.264 MP4 bằng `IMFSinkWriter` kèm timestamp đồng bộ
//!   từ `Direct3D11CaptureFrame::SystemRelativeTime`.
//! - Bắt vị trí chuột & nút trái toàn cục bằng `GetCursorPos` / `GetAsyncKeyState` (~60Hz ở cursor logger chung),
//!   chuẩn hóa theo `GetSystemMetrics(SM_CXSCREEN/SM_CYSCREEN)`.
//! - TODO(wasapi-loopback): Thu âm hệ thống (WASAPI loopback) + mic thành track audio thứ 2 vào
//!   `IMFSinkWriter` (chưa bật ở bản này để tránh rủi ro lỗi đồng bộ/compile khi chưa có máy Windows test audio).

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use windows::core::{Interface, PCWSTR};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, POINT};
use windows::Win32::Graphics::Direct3D::{
    D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP, D3D_FEATURE_LEVEL_11_0,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
    D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
    D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{IDXGIAdapter, IDXGIDevice};
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::Media::MediaFoundation::{
    MFCreateAttributes, MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample,
    MFCreateSinkWriterFromURL, MFMediaType_Video, MFShutdown, MFStartup, MFVideoFormat_H264,
    MFVideoFormat_RGB32, MFVideoInterlace_Progressive, IMFAttributes, IMFByteStream,
    IMFSinkWriter, MFSTARTUP_NOSOCKET, MF_MT_AVG_BITRATE, MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_RATE,
    MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_PIXEL_ASPECT_RATIO,
    MF_MT_SUBTYPE, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,
    MF_SINK_WRITER_DISABLE_THROTTLING, MF_VERSION,
};
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
};

pub const BACKEND: &str = "windows-graphics-capture";

/// Trả về (x, y, left_button_down) trong hệ tọa độ màn hình chính của Windows.
pub fn mouse_state() -> Option<(f64, f64, bool)> {
    unsafe {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_ok() {
            let down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
            return Some((pt.x as f64, pt.y as f64, down));
        }
    }
    None
}

/// Tổ hợp phím tắt đang nhấn, vd "Ctrl+Shift+S". Chỉ trả về khi có Ctrl
/// hoặc Alt (Shift chỉ là phụ trợ) — phím gõ thường/mật khẩu không bao giờ
/// được ghi. Polling GetAsyncKeyState cùng vòng logger chuột (~60Hz).
pub fn key_combo() -> Option<String> {
    fn down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }
    let ctrl = down(0x11); // VK_CONTROL
    let alt = down(0x12); // VK_MENU
    if !ctrl && !alt {
        return None;
    }
    let shift = down(0x10); // VK_SHIFT
    let win = down(0x5B) || down(0x5C); // VK_LWIN/RWIN
    let mut key: Option<String> = None;
    for vk in 0x41..=0x5A {
        // A-Z
        if down(vk) {
            key = Some(((vk as u8) as char).to_string());
            break;
        }
    }
    if key.is_none() {
        for vk in 0x30..=0x39 {
            // 0-9
            if down(vk) {
                key = Some(((vk as u8) as char).to_string());
                break;
            }
        }
    }
    if key.is_none() {
        for (i, vk) in (0x70..=0x7B).enumerate() {
            // F1-F12
            if down(vk) {
                key = Some(format!("F{}", i + 1));
                break;
            }
        }
    }
    if key.is_none() {
        const NAMED: &[(i32, &str)] = &[
            (0x09, "Tab"), (0x0D, "Enter"), (0x1B, "Esc"), (0x20, "Space"),
            (0x08, "Backspace"), (0x2E, "Delete"), (0x2D, "Insert"),
            (0x24, "Home"), (0x23, "End"), (0x21, "PgUp"), (0x22, "PgDn"),
            (0x25, "←"), (0x26, "↑"), (0x27, "→"), (0x28, "↓"),
            (0xBD, "-"), (0xBB, "="), (0xDB, "["), (0xDD, "]"),
            (0xBA, ";"), (0xDE, "'"), (0xBC, ","), (0xBE, "."),
            (0xBF, "/"), (0xDC, "\\"), (0xC0, "`"),
        ];
        for (vk, name) in NAMED {
            if down(*vk) {
                key = Some(name.to_string());
                break;
            }
        }
    }
    let key = key?;
    let mut parts: Vec<&str> = Vec::new();
    if ctrl { parts.push("Ctrl"); }
    if alt { parts.push("Alt"); }
    if shift { parts.push("Shift"); }
    if win { parts.push("Win"); }
    Some(format!("{}+{}", parts.join("+"), key))
}

/// Kích thước màn hình chính (pixel logic cùng hệ tọa độ với `GetCursorPos`).
pub fn display_points() -> Option<(f64, f64)> {
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w > 0 && h > 0 {
            return Some((w as f64, h as f64));
        }
    }
    None
}

/// Handle phiên quay Windows Graphics Capture chạy trên worker thread riêng.
pub struct WindowsRecorder {
    stop_flag: Arc<AtomicBool>,
    frame_signal: Arc<(Mutex<bool>, Condvar)>,
    worker: Option<JoinHandle<Result<(), String>>>,
}

impl WindowsRecorder {
    /// Khởi động quay màn hình chính ra file MP4 H.264 bằng WGC + Media Foundation SinkWriter.
    /// Trả về `(recorder, started_instant)` ngay sau khi phiên capture sẵn sàng.
    /// `monitor_point`: một điểm logic nằm trên màn hình muốn quay.
    /// `roi`: vùng quay theo tỉ lệ 0..1 của màn hình đó (None = toàn màn hình).
    pub fn start(
        video_path: PathBuf,
        monitor_point: (i32, i32),
        roi: Option<(f64, f64, f64, f64)>,
    ) -> Result<(Self, Instant), String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let frame_signal = Arc::new((Mutex::new(false), Condvar::new()));
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<Instant, String>>(1);

        let stop_bg = stop_flag.clone();
        let signal_bg = frame_signal.clone();

        let worker = std::thread::Builder::new()
            .name("wgc-recorder".into())
            .spawn(move || capture_thread_main(video_path, monitor_point, roi, stop_bg, signal_bg, ready_tx))
            .map_err(|e| format!("Không tạo được luồng quay WGC: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_secs(8)) {
            Ok(Ok(started)) => Ok((
                Self {
                    stop_flag,
                    frame_signal,
                    worker: Some(worker),
                },
                started,
            )),
            Ok(Err(err)) => {
                let _ = worker.join();
                Err(err)
            }
            Err(_) => {
                stop_flag.store(true, Ordering::SeqCst);
                let (lock, cv) = &*frame_signal;
                if let Ok(mut g) = lock.lock() {
                    *g = true;
                    cv.notify_all();
                }
                let _ = worker.join();
                Err("Hết thời gian khởi động Windows Graphics Capture.".into())
            }
        }
    }

    /// Dừng phiên quay và hoàn tất file MP4 (IMFSinkWriter::Finalize).
    pub fn stop(mut self) -> Result<(), String> {
        self.stop_flag.store(true, Ordering::SeqCst);
        let (lock, cv) = &*self.frame_signal;
        if let Ok(mut g) = lock.lock() {
            *g = true;
            cv.notify_all();
        }
        if let Some(handle) = self.worker.take() {
            match handle.join() {
                Ok(res) => res,
                Err(_) => Err("Luồng quay Windows Graphics Capture gặp panic khi dừng.".into()),
            }
        } else {
            Ok(())
        }
    }
}

fn pack_u32_pair(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | (lo as u64)
}

fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn create_d3d11_device() -> Result<(ID3D11Device, ID3D11DeviceContext), String> {
    let feature_levels = [D3D_FEATURE_LEVEL_11_0];
    for driver in [D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP] {
        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;
        let hr = unsafe {
            D3D11CreateDevice(
                None::<&IDXGIAdapter>,
                driver,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&feature_levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        };
        if hr.is_ok() {
            if let (Some(d), Some(c)) = (device, context) {
                return Ok((d, c));
            }
        }
    }
    Err("Không khởi tạo được thiết bị Direct3D11 (Hardware/WARP).".into())
}

fn create_sink_writer(
    video_path: &PathBuf,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<(IMFSinkWriter, u32), String> {
    unsafe {
        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 2)
            .map_err(|e| format!("MFCreateAttributes lỗi: {e}"))?;
        if let Some(ref a) = attrs {
            let _ = a.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1);
            let _ = a.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1);
        }

        let wide_path = to_wide_null(video_path.as_os_str());
        let writer = MFCreateSinkWriterFromURL(
            PCWSTR(wide_path.as_ptr()),
            None::<&IMFByteStream>,
            attrs.as_ref(),
        )
        .map_err(|e| format!("MFCreateSinkWriterFromURL lỗi: {e}"))?;

        let out_type =
            MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (out) lỗi: {e}"))?;
        out_type
            .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(|e| format!("SetGUID major out lỗi: {e}"))?;
        out_type
            .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
            .map_err(|e| format!("SetGUID H264 lỗi: {e}"))?;
        out_type
            .SetUINT32(&MF_MT_AVG_BITRATE, 14_000_000)
            .map_err(|e| format!("SetUINT32 bitrate lỗi: {e}"))?;
        out_type
            .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(|e| format!("SetUINT32 interlace out lỗi: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))
            .map_err(|e| format!("SetUINT64 frame size out lỗi: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))
            .map_err(|e| format!("SetUINT64 fps out lỗi: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u32_pair(1, 1))
            .map_err(|e| format!("SetUINT64 PAR out lỗi: {e}"))?;

        let stream_idx = writer
            .AddStream(&out_type)
            .map_err(|e| format!("IMFSinkWriter::AddStream lỗi: {e}"))?;

        let in_type =
            MFCreateMediaType().map_err(|e| format!("MFCreateMediaType (in) lỗi: {e}"))?;
        in_type
            .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(|e| format!("SetGUID major in lỗi: {e}"))?;
        in_type
            .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)
            .map_err(|e| format!("SetGUID RGB32 lỗi: {e}"))?;
        in_type
            .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(|e| format!("SetUINT32 interlace in lỗi: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_FRAME_SIZE, pack_u32_pair(width, height))
            .map_err(|e| format!("SetUINT64 frame size in lỗi: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_FRAME_RATE, pack_u32_pair(fps, 1))
            .map_err(|e| format!("SetUINT64 fps in lỗi: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u32_pair(1, 1))
            .map_err(|e| format!("SetUINT64 PAR in lỗi: {e}"))?;
        // Positive stride = top-down BGRA khớp dữ liệu đọc từ ID3D11Texture2D.
        let _ = in_type.SetUINT32(&MF_MT_DEFAULT_STRIDE, width * 4);

        writer
            .SetInputMediaType(stream_idx, &in_type, None::<&IMFAttributes>)
            .map_err(|e| format!("IMFSinkWriter::SetInputMediaType lỗi: {e}"))?;
        writer
            .BeginWriting()
            .map_err(|e| format!("IMFSinkWriter::BeginWriting lỗi: {e}"))?;

        Ok((writer, stream_idx))
    }
}

fn write_bgra_sample(
    writer: &IMFSinkWriter,
    stream_idx: u32,
    src_ptr: *const u8,
    src_pitch: usize,
    width: u32,
    height: u32,
    pts_100ns: i64,
    duration_100ns: i64,
) -> Result<(), String> {
    let row_bytes = (width as usize) * 4;
    let total_bytes = row_bytes * (height as usize);
    unsafe {
        let buffer = MFCreateMemoryBuffer(total_bytes as u32)
            .map_err(|e| format!("MFCreateMemoryBuffer lỗi: {e}"))?;
        let mut dst_ptr: *mut u8 = std::ptr::null_mut();
        buffer
            .Lock(&mut dst_ptr, None, None)
            .map_err(|e| format!("IMFMediaBuffer::Lock lỗi: {e}"))?;

        for row in 0..(height as usize) {
            let s = src_ptr.add(row * src_pitch);
            let d = dst_ptr.add(row * row_bytes);
            std::ptr::copy_nonoverlapping(s, d, row_bytes);
        }

        let _ = buffer.Unlock();
        buffer
            .SetCurrentLength(total_bytes as u32)
            .map_err(|e| format!("SetCurrentLength lỗi: {e}"))?;

        let sample = MFCreateSample().map_err(|e| format!("MFCreateSample lỗi: {e}"))?;
        sample
            .AddBuffer(&buffer)
            .map_err(|e| format!("IMFSample::AddBuffer lỗi: {e}"))?;
        sample
            .SetSampleTime(pts_100ns)
            .map_err(|e| format!("SetSampleTime lỗi: {e}"))?;
        sample
            .SetSampleDuration(duration_100ns)
            .map_err(|e| format!("SetSampleDuration lỗi: {e}"))?;

        writer
            .WriteSample(stream_idx, &sample)
            .map_err(|e| format!("IMFSinkWriter::WriteSample lỗi: {e}"))?;
    }
    Ok(())
}

fn capture_thread_main(
    video_path: PathBuf,
    monitor_point: (i32, i32),
    roi: Option<(f64, f64, f64, f64)>,
    stop_flag: Arc<AtomicBool>,
    frame_signal: Arc<(Mutex<bool>, Condvar)>,
    ready_tx: mpsc::SyncSender<Result<Instant, String>>,
) -> Result<(), String> {
    let ro_ok = unsafe { RoInitialize(RO_INIT_MULTITHREADED).is_ok() };
    let mf_res = unsafe { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) };
    if let Err(e) = mf_res {
        let msg = format!("MFStartup lỗi: {e}");
        let _ = ready_tx.send(Err(msg.clone()));
        if ro_ok {
            unsafe { RoUninitialize() };
        }
        return Err(msg);
    }

    let result = capture_loop(video_path, monitor_point, roi, stop_flag, frame_signal, ready_tx);

    unsafe {
        let _ = MFShutdown();
        if ro_ok {
            RoUninitialize();
        }
    }
    result
}

fn capture_loop(
    video_path: PathBuf,
    monitor_point: (i32, i32),
    roi: Option<(f64, f64, f64, f64)>,
    stop_flag: Arc<AtomicBool>,
    frame_signal: Arc<(Mutex<bool>, Condvar)>,
    ready_tx: mpsc::SyncSender<Result<Instant, String>>,
) -> Result<(), String> {
    let setup = (|| -> Result<_, String> {
        let hmonitor = unsafe {
            MonitorFromPoint(
                POINT { x: monitor_point.0, y: monitor_point.1 },
                MONITOR_DEFAULTTOPRIMARY,
            )
        };
        if hmonitor.is_invalid() {
            return Err("Không tìm thấy màn hình chính (HMONITOR).".into());
        }

        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
            .map_err(|e| format!("Không tạo được IGraphicsCaptureItemInterop: {e}"))?;
        let item: GraphicsCaptureItem = unsafe { interop.CreateForMonitor(hmonitor) }
            .map_err(|e| format!("CreateForMonitor thất bại (cần Windows 10 1903+): {e}"))?;

        let size = item
            .Size()
            .map_err(|e| format!("Không đọc được kích thước màn hình WGC: {e}"))?;
        if size.Width < 2 || size.Height < 2 {
            return Err("Kích thước màn hình WGC không hợp lệ.".into());
        }
        // ROI crop ngay tại capture: chỉ ghi đúng vùng đã khoanh.
        // H.264 yêu cầu kích thước chẵn. Quay 60fps để xuất video mượt.
        let (crop_x, crop_y, enc_w, enc_h) = match roi {
            Some((rx, ry, rw, rh)) => {
                let cx = ((rx.clamp(0.0, 0.95) * size.Width as f64) as u32) & !1;
                let cy = ((ry.clamp(0.0, 0.95) * size.Height as f64) as u32) & !1;
                let cw = (((rw.clamp(0.05, 1.0) * size.Width as f64) as u32) & !1)
                    .min((size.Width as u32).saturating_sub(cx) & !1)
                    .max(2);
                let ch = (((rh.clamp(0.05, 1.0) * size.Height as f64) as u32) & !1)
                    .min((size.Height as u32).saturating_sub(cy) & !1)
                    .max(2);
                (cx, cy, cw, ch)
            }
            None => (0, 0, (size.Width as u32) & !1, (size.Height as u32) & !1),
        };
        let target_fps: u32 = 60;

        let (d3d_device, d3d_context) = create_d3d11_device()?;
        let dxgi_device: IDXGIDevice = d3d_device
            .cast()
            .map_err(|e| format!("Không cast được IDXGIDevice: {e}"))?;
        let inspectable = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device) }
            .map_err(|e| format!("CreateDirect3D11DeviceFromDXGIDevice lỗi: {e}"))?;
        let winrt_device: IDirect3DDevice = inspectable
            .cast()
            .map_err(|e| format!("Không cast được IDirect3DDevice: {e}"))?;

        let staging_desc = D3D11_TEXTURE2D_DESC {
            Width: size.Width as u32,
            Height: size.Height as u32,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            BindFlags: 0,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: 0,
        };
        let mut staging_opt: Option<ID3D11Texture2D> = None;
        unsafe { d3d_device.CreateTexture2D(&staging_desc, None, Some(&mut staging_opt)) }
            .map_err(|e| format!("CreateTexture2D staging lỗi: {e}"))?;
        let staging = staging_opt.ok_or("Staging texture trống.")?;

        let (sink_writer, stream_idx) = create_sink_writer(&video_path, enc_w, enc_h, target_fps)?;

        let frame_pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &winrt_device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )
        .map_err(|e| format!("Direct3D11CaptureFramePool::CreateFreeThreaded lỗi: {e}"))?;

        let session = frame_pool
            .CreateCaptureSession(&item)
            .map_err(|e| format!("CreateCaptureSession lỗi: {e}"))?;

        // Ẩn con trỏ gốc trong khung hình để editor vẽ con trỏ độ phân giải cao.
        let _ = session.SetIsCursorCaptureEnabled(false);
        // Ẩn viền vàng chụp màn hình nếu Windows 11 cho phép.
        let _ = session.SetIsBorderRequired(false);

        let sig_cb = frame_signal.clone();
        let token = frame_pool
            .FrameArrived(&TypedEventHandler::<
                Direct3D11CaptureFramePool,
                windows::core::IInspectable,
            >::new(move |_, _| {
                let (lock, cv) = &*sig_cb;
                if let Ok(mut ready) = lock.lock() {
                    *ready = true;
                    cv.notify_one();
                }
                Ok(())
            }))
            .map_err(|e| format!("Đăng ký FrameArrived lỗi: {e}"))?;

        session
            .StartCapture()
            .map_err(|e| format!("StartCapture lỗi: {e}"))?;

        Ok((
            item,
            d3d_device,
            d3d_context,
            staging,
            sink_writer,
            stream_idx,
            frame_pool,
            session,
            token,
            crop_x,
            crop_y,
            enc_w,
            enc_h,
            target_fps,
        ))
    })();

    let (
        _item,
        _d3d_device,
        d3d_context,
        staging,
        sink_writer,
        stream_idx,
        frame_pool,
        session,
        token,
        crop_x,
        crop_y,
        enc_w,
        enc_h,
        target_fps,
    ) = match setup {
        Ok(v) => v,
        Err(e) => {
            let _ = ready_tx.send(Err(e.clone()));
            return Err(e);
        }
    };

    let capture_started = Instant::now();
    let _ = ready_tx.send(Ok(capture_started));

    let default_dur_100ns = 10_000_000i64 / (target_fps as i64);
    let mut first_rel_100ns: Option<i64> = None;
    let mut last_pts_100ns: i64 = -1;
    let mut frames_written: u64 = 0;

    while !stop_flag.load(Ordering::Relaxed) {
        {
            let (lock, cv) = &*frame_signal;
            if let Ok(guard) = lock.lock() {
                let (mut g, _) = cv
                    .wait_timeout_while(guard, Duration::from_millis(33), |ready| {
                        !*ready && !stop_flag.load(Ordering::Relaxed)
                    })
                    .unwrap_or_else(|e| e.into_inner());
                *g = false;
            }
        }

        // Xử lý toàn bộ frame đang chờ trong pool.
        while let Ok(frame) = frame_pool.TryGetNextFrame() {
            let pts_100ns = match frame.SystemRelativeTime() {
                Ok(ts) => {
                    let base = *first_rel_100ns.get_or_insert(ts.Duration);
                    let rel = (ts.Duration - base).max(0);
                    if rel <= last_pts_100ns {
                        last_pts_100ns + 10_000 // +1ms đảm bảo đơn điệu
                    } else {
                        rel
                    }
                }
                Err(_) => {
                    let rel = (capture_started.elapsed().as_nanos() / 100) as i64;
                    if rel <= last_pts_100ns {
                        last_pts_100ns + 10_000
                    } else {
                        rel
                    }
                }
            };

            if let Ok(surface) = frame.Surface() {
                if let Ok(access) = surface.cast::<IDirect3DDxgiInterfaceAccess>() {
                    if let Ok(src_tex) = unsafe { access.GetInterface::<ID3D11Texture2D>() } {
                        unsafe {
                            d3d_context.CopyResource(&staging, &src_tex);
                            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                            if d3d_context
                                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                                .is_ok()
                            {
                                let src_offset = (crop_y as usize) * (mapped.RowPitch as usize)
                                    + (crop_x as usize) * 4;
                                let res = write_bgra_sample(
                                    &sink_writer,
                                    stream_idx,
                                    (mapped.pData as *const u8).add(src_offset),
                                    mapped.RowPitch as usize,
                                    enc_w,
                                    enc_h,
                                    pts_100ns,
                                    default_dur_100ns,
                                );
                                d3d_context.Unmap(&staging, 0);
                                if res.is_ok() {
                                    last_pts_100ns = pts_100ns;
                                    frames_written += 1;
                                }
                            }
                        }
                    }
                }
            }
            let _ = frame.Close();
        }
    }

    let _ = frame_pool.RemoveFrameArrived(token);
    let _ = session.Close();
    let _ = frame_pool.Close();

    if frames_written > 0 {
        unsafe { sink_writer.Finalize() }
            .map_err(|e| format!("IMFSinkWriter::Finalize lỗi: {e}"))?;
        Ok(())
    } else {
        Err("Windows Graphics Capture không nhận được khung hình nào.".into())
    }
}
