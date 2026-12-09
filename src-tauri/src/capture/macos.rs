//! Capture macOS qua ScreenCaptureKit native (helper `sck-record`).
//! Cần quyền Screen Recording cho app (System Settings > Privacy & Security).

pub const BACKEND: &str = "macos-screencapturekit";

/// Tìm chỉ số thiết bị "Capture screen" trong danh sách avfoundation.
#[allow(dead_code)]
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
