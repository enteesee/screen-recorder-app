//! Lõi capture tách theo hệ điều hành.
//! macOS: ScreenCaptureKit (helper `sck-record`).
//! Windows: Windows Graphics Capture + Direct3D11 + Media Foundation SinkWriter.

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

/// Tên backend capture của nền tảng hiện tại.
pub fn backend_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        return macos::BACKEND;
    }
    #[cfg(target_os = "windows")]
    {
        return windows::BACKEND;
    }
    #[allow(unreachable_code)]
    "unsupported"
}
