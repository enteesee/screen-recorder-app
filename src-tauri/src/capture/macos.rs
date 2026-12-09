//! Capture macOS qua FFmpeg avfoundation.
//! Cần quyền Screen Recording cho app (System Settings > Privacy & Security).
//! Nâng cấp sau: ScreenCaptureKit native để lấy frame GPU + audio hệ thống.

pub const BACKEND: &str = "macos-avfoundation";

/// Tìm chỉ số thiết bị "Capture screen" trong danh sách avfoundation.
pub fn parse_screen_device(list_output: &str) -> Option<String> {
    for line in list_output.lines() {
        if line.to_lowercase().contains("capture screen") {
            if let Some(start) = line.find('[') {
                if let Some(end) = line[start..].find(']') {
                    return Some(line[start + 1..start + end].to_string());
                }
            }
        }
    }
    None
}
