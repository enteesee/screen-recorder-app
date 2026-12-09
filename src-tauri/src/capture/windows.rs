//! Capture Windows — kiến trúc đã tách sẵn, triển khai khi build trên máy Windows/VM.
//!
//! Kế hoạch (theo RESEARCH.md):
//! - Windows Graphics Capture (crate `windows`): quay theo monitor/cửa sổ,
//!   tắt cursor trong frame gốc, timestamp QPC đồng bộ với sự kiện chuột.
//! - Raw Input (RIDEV_INPUTSINK) bắt click/scroll toàn cục +
//!   GetPhysicalCursorPos 60-120 Hz lấy đường cursor.
//! - WASAPI loopback cho tiếng hệ thống + mic thành 2 track.
//! - Encode phần cứng NVENC/QuickSync/AMF qua Media Foundation hoặc FFmpeg.

pub const BACKEND: &str = "windows-graphics-capture (chưa triển khai)";
