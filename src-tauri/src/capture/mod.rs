//! Lõi capture tách theo hệ điều hành.
//! macOS: FFmpeg avfoundation (đường ScreenCaptureKit là bước nâng cấp sau).
//! Windows: Windows Graphics Capture + Raw Input (module riêng, build trên máy Windows).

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
