//! Capture Windows thật bằng Windows Graphics Capture (WGC) + Direct3D11 +
//! Media Foundation H.264 SinkWriter + Win32 cursor/click polling.
//!
//! Thiết kế:
//! - Liệt kê màn hình qua `EnumDisplayMonitors` + `GetMonitorInfoW` (`list_monitors`),
//!   chọn đúng màn hình theo `monitor_id` qua `IGraphicsCaptureItemInterop::CreateForMonitor`.
//! - Hỗ trợ quay vùng ROI (`roi: Option<RoiRect>`): WGC luôn capture toàn bộ texture của màn đã chọn
//!   vào staging texture CPU BGRA; trước khi ghi vào `IMFSinkWriter`, ta cắt trực tiếp lát hàng/cột
//!   `(crop_x, crop_y, crop_w, crop_h)` ngay trong vòng lặp `copy_nonoverlapping` của `write_bgra_sample`
//!   và khởi tạo `IMFSinkWriter` đúng kích thước chẵn `(crop_w, crop_h)`. Cách này đơn giản nhất,
//!   không tốn thêm pass GPU/texture trung gian mà vẫn cho video MP4 đúng vùng ROI từng pixel.
//! - Tắt cursor gốc trong video (`SetIsCursorCaptureEnabled(false)`) để editor/export vẽ lại cursor sắc nét.
//! - Dùng `Direct3D11CaptureFramePool::CreateFreeThreaded` trên worker thread riêng (MTA),
//!   copy texture GPU -> staging CPU BGRA -> ghi H.264 MP4 bằng `IMFSinkWriter` kèm timestamp đồng bộ
//!   từ `Direct3D11CaptureFrame::SystemRelativeTime`.
//! - Bắt vị trí chuột & nút trái toàn cục bằng `GetCursorPos` / `GetAsyncKeyState` (~60Hz ở cursor logger chung).
//! - TODO(wasapi-loopback): Thu âm hệ thống (WASAPI loopback) + mic thành track audio thứ 2 vào
//!   `IMFSinkWriter` (chưa bật ở bản này để tránh rủi ro lỗi đồng bộ/compile khi chưa có máy Windows test audio).

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use windows::core::{Interface, BOOL, PCWSTR};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, LPARAM, POINT, RECT};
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
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, EnumDisplaySettingsW, GetMonitorInfoW, MonitorFromPoint, DEVMODEW,
    ENUM_CURRENT_SETTINGS, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTOPRIMARY,
};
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
const MONITORINFOF_PRIMARY_FLAG: u32 = 1;

struct EnumeratedMonitor {
    hmonitor: HMONITOR,
    info: crate::MonitorInfo,
}

unsafe extern "system" fn enum_monitor_cb(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _lprect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    let list = &mut *(lparam.0 as *mut Vec<(HMONITOR, MONITORINFOEXW)>);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmonitor, &mut info.monitorInfo as *mut MONITORINFO).as_bool() {
        list.push((hmonitor, info));
    }
    BOOL(1)
}

fn enumerate_monitors() -> Vec<EnumeratedMonitor> {
    let mut raw: Vec<(HMONITOR, MONITORINFOEXW)> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(enum_monitor_cb),
            LPARAM(&mut raw as *mut Vec<(HMONITOR, MONITORINFOEXW)> as isize),
        );
    }

    raw.into_iter()
        .enumerate()
        .map(|(idx, (hmonitor, mi))| {
            let rc = mi.monitorInfo.rcMonitor;
            let width = (rc.right - rc.left).max(1) as u32;
            let height = (rc.bottom - rc.top).max(1) as u32;
            let primary = (mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY_FLAG) != 0;

            let nul = mi
                .szDevice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(mi.szDevice.len());
            let dev_name = String::from_utf16_lossy(&mi.szDevice[..nul]);

            let mut scale = 1.0f64;
            unsafe {
                let mut dm = DEVMODEW::default();
                dm.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
                if EnumDisplaySettingsW(
                    PCWSTR(mi.szDevice.as_ptr()),
                    ENUM_CURRENT_SETTINGS,
                    &mut dm,
                )
                .as_bool()
                    && dm.dmPelsWidth > 0
                    && width > 0
                {
                    scale = (dm.dmPelsWidth as f64 / width as f64).clamp(1.0, 4.0);
                }
            }

            let id = if dev_name.is_empty() {
                idx.to_string()
            } else {
                dev_name
            };
            let name = format!("Monitor {}", idx + 1);
            EnumeratedMonitor {
                hmonitor,
                info: crate::MonitorInfo {
                    id,
                    name,
                    x: rc.left,
                    y: rc.top,
                    width,
                    height,
                    primary,
                    scale,
                },
            }
        })
        .collect()
}

pub fn list_monitors() -> Vec<crate::MonitorInfo> {
    enumerate_monitors().into_iter().map(|m| m.info).collect()
}

fn resolve_hmonitor(monitor_id: Option<&str>) -> HMONITOR {
    let mons = enumerate_monitors();
    if let Some(wanted) = monitor_id {
        if let Some(m) = mons.iter().find(|m| m.info.id == wanted) {
            return m.hmonitor;
        }
        if let Ok(idx) = wanted.parse::<usize>() {
            if let Some(m) = mons.get(idx) {
                return m.hmonitor;
            }
        }
    }
    if let Some(primary) = mons.iter().find(|m| m.info.primary) {
        return primary.hmonitor;
    }
    if let Some(first) = mons.first() {
        return first.hmonitor;
    }
    unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
}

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
    /// Khởi động quay màn hình đã chọn (và cắt ROI nếu có) ra file MP4 H.264 bằng WGC + Media Foundation SinkWriter.
    /// Trả về `(recorder, started_instant)` ngay sau khi phiên capture sẵn sàng.
    pub fn start(
        video_path: PathBuf,
        monitor_id: Option<String>,
        roi: Option<crate::RoiRect>,
    ) -> Result<(Self, Instant), String> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let frame_signal = Arc::new((Mutex::new(false), Condvar::new()));
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<Instant, String>>(1);

        let stop_bg = stop_flag.clone();
        let signal_bg = frame_signal.clone();

        let worker = std::thread::Builder::new()
            .name("wgc-recorder".into())
            .spawn(move || {
                capture_thread_main(video_path, monitor_id, roi, stop_bg, signal_bg, ready_tx)
            })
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

#[allow(clippy::too_many_arguments)]
fn write_bgra_sample(
    writer: &IMFSinkWriter,
    stream_idx: u32,
    src_ptr: *const u8,
    src_pitch: usize,
    crop_x: u32,
    crop_y: u32,
    width: u32,
    height: u32,
    pts_100ns: i64,
    duration_100ns: i64,
) -> Result<(), String> {
    let row_bytes = (width as usize) * 4;
    let total_bytes = row_bytes * (height as usize);
    let x_byte_off = (crop_x as usize) * 4;
    unsafe {
        let buffer = MFCreateMemoryBuffer(total_bytes as u32)
            .map_err(|e| format!("MFCreateMemoryBuffer lỗi: {e}"))?;
        let mut dst_ptr: *mut u8 = std::ptr::null_mut();
        buffer
            .Lock(&mut dst_ptr, None, None)
            .map_err(|e| format!("IMFMediaBuffer::Lock lỗi: {e}"))?;

        for row in 0..(height as usize) {
            let s = src_ptr.add((crop_y as usize + row) * src_pitch + x_byte_off);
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
    monitor_id: Option<String>,
    roi: Option<crate::RoiRect>,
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

    let result = capture_loop(video_path, monitor_id, roi, stop_flag, frame_signal, ready_tx);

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
    monitor_id: Option<String>,
    roi: Option<crate::RoiRect>,
    stop_flag: Arc<AtomicBool>,
    frame_signal: Arc<(Mutex<bool>, Condvar)>,
    ready_tx: mpsc::SyncSender<Result<Instant, String>>,
) -> Result<(), String> {
    let setup = (|| -> Result<_, String> {
        let hmonitor = resolve_hmonitor(monitor_id.as_deref());
        if hmonitor.is_invalid() {
            return Err("Không tìm thấy màn hình cần quay (HMONITOR).".into());
        }

        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
            .map_err(|e| format!("Không tạo được IGraphicsCaptureItemInterop: {e}"))?;
        let item: GraphicsCaptureItem = unsafe { interop.CreateForMonitor(hmonitor) }
            .map_err(|e| format!("CreateForMonitor thất bại (cần Windows 10 1903+): {e}"))?;

        let size = item
            .Size()
            .map_err(|e| format!("Không đọc được kích thước màn hình WGC: {e}"))?;
        if size.Width < 16 || size.Height < 16 {
            return Err("Kích thước màn hình WGC không hợp lệ.".into());
        }
        let full_w = size.Width as u32;
        let full_h = size.Height as u32;
        // Tính vùng cắt ROI theo pixel vật lý của texture WGC (kích thước chẵn cho H.264).
        let (crop_x, crop_y, enc_w, enc_h) = if let Some(r) = roi {
            let r = r.sanitized();
            let cx = ((r.x * full_w as f64).round() as u32).min(full_w.saturating_sub(16));
            let cy = ((r.y * full_h as f64).round() as u32).min(full_h.saturating_sub(16));
            let max_w = (full_w - cx) & !1;
            let max_h = (full_h - cy) & !1;
            let cw = (((r.width * full_w as f64).round() as u32) & !1).clamp(16, max_w.max(16));
            let ch = (((r.height * full_h as f64).round() as u32) & !1).clamp(16, max_h.max(16));
            (cx, cy, cw, ch)
        } else {
            (0, 0, full_w & !1, full_h & !1)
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
                                let res = write_bgra_sample(
                                    &sink_writer,
                                    stream_idx,
                                    mapped.pData as *const u8,
                                    mapped.RowPitch as usize,
                                    crop_x,
                                    crop_y,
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
