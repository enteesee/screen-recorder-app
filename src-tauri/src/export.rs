//! Pipeline xuất video/GIF sub-pixel 60fps đa luồng bằng Rust compositor + FFmpeg pipe:
//! - Cùng công thức camera C2 liên tục + ổn định pan (`build_clusters`, `build_stabilized_pans`,
//!   `camera_at`, dead zone 55-65%, hysteresis, chống lia qua lại, quintic smootherstep 0.9-1.4s) như preview React.
//! - Lấy mẫu bilinear sub-pixel theo từng khung hình (không lượng tử hóa `trunc/2*2` như FFmpeg scale+crop).
//! - Hỗ trợ tỉ lệ khung xuất: Gốc / 16:9 / 9:16 / 1:1 (nền gradient lấp đầy, giữ nguyên tỉ lệ màn hình không méo).
//! - Hỗ trợ xuất MP4 (H.264 60fps/30fps + giữ âm thanh AAC) và xuất GIF (15fps, palettegen/paletteuse tối ưu).
//! - Hỗ trợ cắt đầu/cuối video (trim in/out chính xác theo khung hình, đồng bộ chuột/camera/âm thanh).
//! - Vòng tròn ripple click nở mượt + mờ dần bám theo camera tại từng khung hình.
//! - Con trỏ macOS 128x128 vẽ supersampling 4x sắc nét, đặt vị trí sub-pixel + nhún khi click.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Cờ hủy xuất do UI đặt qua command `cancel_export`; vòng lặp xuất kiểm tra
/// thường xuyên và giết cả decoder+encoder để không bao giờ kẹt cứng.
static EXPORT_CANCEL: AtomicBool = AtomicBool::new(false);

pub fn request_cancel_export() {
    EXPORT_CANCEL.store(true, Ordering::SeqCst);
}

fn export_cancelled() -> bool {
    EXPORT_CANCEL.load(Ordering::SeqCst)
}

use crate::CursorEvent;

const RIPPLE_DURATION: f64 = 0.55;
const CLICK_PRESS_DURATION: f64 = 0.16;

#[derive(Clone, Debug)]
pub struct CameraConfig {
    pub zoom: f64,
    pub zoom_in: f64,
    pub zoom_out: f64,
    pub hold: f64,
    /// Độ ổn định camera pan (`0.0..=1.0`, mặc định `0.75`):
    /// điều khiển độ rộng vùng an toàn (dead zone ~50-68% khung nhìn),
    /// ngưỡng hysteresis, cửa sổ gộp click luân phiên và tốc độ pan quintic chậm (0.9-1.4s).
    pub stability: f64,
    /// Zoom đón đầu: bắt đầu zoom TRƯỚC cú click và đạt zoom đầy đúng lúc click
    /// (đã biết trước sự kiện + vị trí click từ bản ghi nên camera chủ động tới nơi).
    pub anticipate: bool,
    /// Thời gian đón đầu (giây): zoom vào trong khoảng [click - lead, click].
    pub lead: f64,
}

impl Default for CameraConfig {
    fn default() -> Self {
        Self {
            zoom: 1.65,
            zoom_in: 1.0,
            zoom_out: 1.35,
            hold: 1.8,
            stability: 0.75,
            anticipate: true,
            lead: 0.7,
        }
    }
}

impl CameraConfig {
    pub fn sanitized(&self) -> Self {
        Self {
            zoom: self.zoom.clamp(1.0, 3.5),
            zoom_in: self.zoom_in.clamp(0.25, 2.5),
            zoom_out: self.zoom_out.clamp(0.30, 3.0),
            hold: self.hold.clamp(0.4, 5.0),
            stability: self.stability.clamp(0.0, 1.0),
            anticipate: self.anticipate,
            lead: self.lead.clamp(0.3, 1.5),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AspectRatio {
    Original,
    Ratio16x9,
    Ratio9x16,
    Ratio1x1,
}

impl AspectRatio {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.unwrap_or("original").trim().to_lowercase().as_str() {
            "16:9" | "16x9" => Self::Ratio16x9,
            "9:16" | "9x16" => Self::Ratio9x16,
            "1:1" | "1x1" => Self::Ratio1x1,
            _ => Self::Original,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportFormat {
    Mp4,
    Gif,
}

impl ExportFormat {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.unwrap_or("mp4").trim().to_lowercase().as_str() {
            "gif" => Self::Gif,
            _ => Self::Mp4,
        }
    }
}

fn default_true() -> bool {
    true
}
fn default_bg_color() -> String {
    "#000000".into()
}
fn default_bg_radius() -> f64 {
    0.3
}
fn default_bg_alpha() -> f64 {
    0.45
}
fn default_pad_x_em() -> f64 {
    0.45
}

/// Một đoạn chữ chèn theo thời điểm trên timeline (x/y là tâm, 0..1 theo canvas xuất).
/// Trường style có mặc định để project cũ (thiếu trường) vẫn xuất đúng như trước.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextOverlay {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub x: f64,
    pub y: f64,
    pub size: f64,
    pub color: String,
    #[serde(default = "default_true")]
    pub bg_enabled: bool,
    #[serde(default = "default_bg_color")]
    pub bg_color: String,
    /// Bo góc nền theo em (0 = vuông góc, mặc định 0.3 như preview).
    #[serde(default = "default_bg_radius")]
    pub bg_radius: f64,
    #[serde(default = "default_true")]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    /// Độ đậm nền pill (0.45 cho chữ chèn thường, 0.82 cho keycap phím tắt).
    #[serde(default = "default_bg_alpha")]
    pub bg_alpha: f64,
    /// Đệm ngang nền theo em (0.45 cho chữ thường, 0.55 cho keycap).
    #[serde(default = "default_pad_x_em")]
    pub pad_x_em: f64,
}

fn default_opacity() -> f64 {
    1.0
}
fn default_volume() -> f64 {
    1.0
}

/// Một lớp media chèn (ảnh/video) trên timeline: `x/y/w/h` chuẩn hóa 0..1 theo
/// canvas xuất (gốc trên-trái), `radius` tính bằng px ở thang canvas rộng 1280.
/// Mọi trường đều có mặc định để project cũ/thiếu trường vẫn parse được;
/// `opacity`/`volume` thiếu thì coi như 1 (không phải 0 = tàng hình/mất tiếng).
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // id/natural_*/source_duration là trường schema phía frontend
pub struct MediaOverlay {
    #[serde(default)]
    pub id: i64,
    /// "image" | "video" (thiếu/lạ thì suy từ đuôi file).
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub w: f64,
    #[serde(default)]
    pub h: f64,
    #[serde(default)]
    pub radius: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub shadow: bool,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default, rename = "loop")]
    pub loop_: bool,
    #[serde(default)]
    pub trim_start: f64,
    #[serde(default)]
    pub natural_w: f64,
    #[serde(default)]
    pub natural_h: f64,
    #[serde(default)]
    pub source_duration: f64,
}

/// Một đoạn bị xóa khỏi bản xuất (ripple delete), thời gian nguồn (giây).
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutRange {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
}

fn default_speed() -> f64 {
    1.0
}

/// Một đoạn tốc độ riêng (thời gian nguồn, giây): `speed` ghi đè tốc độ toàn
/// cục trong [start, end]. Trường thiếu -> 1x (project cũ vẫn xuất đúng).
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedSegment {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default = "default_speed")]
    pub speed: f64,
}

/// Vùng làm mờ dữ liệu nhạy cảm: x/y/w/h chuẩn hóa 0..1 theo MÀN HÌNH NGUỒN
/// (screen space) nên vùng bám theo nội dung khi camera zoom/pan.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlurRegion {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub w: f64,
    #[serde(default)]
    pub h: f64,
    /// Cường độ 1..40 (bán kính blur / cỡ ô pixelate ở thang canvas 1280).
    #[serde(default)]
    pub strength: f64,
    /// "blur" | "pixelate"
    #[serde(default)]
    pub mode: String,
}

/// Vùng nổi bật: vùng chọn (screen space) giữ nét + viền màu; nền NGOÀI vùng
/// bị làm mờ (tùy chọn) và/hoặc phủ màu tối để vùng chọn hiện rõ hơn.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightRegion {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub w: f64,
    #[serde(default)]
    pub h: f64,
    /// Làm mờ nền ngoài vùng — tuỳ chọn bổ sung, mặc định TẮT.
    #[serde(default)]
    pub blur_enabled: bool,
    /// Cường độ mờ nền 1..40 (thang canvas 1280, như vùng mờ).
    #[serde(default)]
    pub blur_strength: f64,
    /// Phủ tối/màu nền ngoài vùng — mặc định BẬT (thiếu -> true).
    #[serde(default = "default_true")]
    pub dim_enabled: bool,
    /// Màu phủ nền ngoài vùng #rrggbb.
    #[serde(default)]
    pub dim_color: String,
    /// Độ đậm màu phủ nền 0..0.85.
    #[serde(default)]
    pub dim_opacity: f64,
    /// Màu viền #rrggbb.
    #[serde(default)]
    pub border_color: String,
    /// Độ dày viền px ở thang canvas 1280 (0 = không viền).
    #[serde(default)]
    pub border_width: f64,
    /// Bo góc vùng px ở thang canvas 1280 (mặc định frontend 6).
    #[serde(default)]
    pub border_radius: f64,
    /// "solid" | "dashed"
    #[serde(default)]
    pub border_style: String,
    /// Đóng băng hình nguồn tại start khi vùng hiện (mặc định false = chạy tiếp).
    #[serde(default)]
    pub freeze_frame: bool,
}

/// Mô hình chỉnh màu dùng chung cho toàn video, đoạn thời gian và vùng khoanh màn hình.
/// Công thức ma trận 3×4 khớp 1:1 với `src/colorFilter.ts::computeColorMatrix`.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorGrade {
    #[serde(default)]
    pub preset: String,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
}

/// Đoạn thời gian lọc màu: trong [start, end], thông số đoạn GHI ĐÈ toàn video.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorSegment {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub preset: String,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
}

/// Vùng khoanh màn hình lọc màu: x/y/w/h theo screen-space 0..1; chỉ áp trong vùng
/// và trong [start, end], chồng TRÊN kết quả toàn video/đoạn theo thứ tự danh sách.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorRegion {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub w: f64,
    #[serde(default)]
    pub h: f64,
    #[serde(default)]
    pub preset: String,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
}

impl ColorGrade {
    pub fn sanitized(&self) -> Self {
        let clamp_p = |v: f64| if v.is_finite() { v.round().clamp(-100.0, 100.0) } else { 0.0 };
        Self {
            preset: self.preset.clone(),
            brightness: clamp_p(self.brightness),
            contrast: clamp_p(self.contrast),
            saturation: clamp_p(self.saturation),
            temperature: clamp_p(self.temperature),
        }
    }
    pub fn is_identity(&self) -> bool {
        let s = self.sanitized();
        s.brightness == 0.0 && s.contrast == 0.0 && s.saturation == 0.0 && s.temperature == 0.0
    }
}

/// Hợp nhất Sáng -> Tương phản -> Bão hòa -> Ấm/lạnh thành ma trận 3×4 trên sRGB [0..1].
/// Khớp từng hệ số với `src/colorFilter.ts::computeColorMatrix`.
pub fn color_grade_matrix(g: &ColorGrade) -> [f64; 12] {
    const LUM_R: f64 = 0.2126;
    const LUM_G: f64 = 0.7152;
    const LUM_B: f64 = 0.0722;

    let s = g.sanitized();
    let br = s.brightness / 100.0;
    let co = s.contrast / 100.0;
    let sa = s.saturation / 100.0;
    let te = s.temperature / 100.0;

    let b_off = br * 0.4;
    let cf = if co >= 0.0 { 1.0 + co } else { 1.0 + co * 0.75 };
    let off2 = cf * (b_off - 0.5) + 0.5;

    let sf = 1.0 + sa;
    let one_minus_s = 1.0 - sf;
    let sr0 = (one_minus_s * LUM_R + sf) * cf;
    let sr1 = one_minus_s * LUM_G * cf;
    let sr2 = one_minus_s * LUM_B * cf;

    let sg0 = one_minus_s * LUM_R * cf;
    let sg1 = (one_minus_s * LUM_G + sf) * cf;
    let sg2 = one_minus_s * LUM_B * cf;

    let sb0 = one_minus_s * LUM_R * cf;
    let sb1 = one_minus_s * LUM_G * cf;
    let sb2 = (one_minus_s * LUM_B + sf) * cf;

    let tr = 1.0 + 0.22 * te;
    let tg = 1.0 + 0.04 * te;
    let tb = 1.0 - 0.22 * te;
    let tr_off = 0.03 * te;
    let tb_off = -0.03 * te;

    [
        sr0 * tr, sr1 * tr, sr2 * tr, off2 * tr + tr_off,
        sg0 * tg, sg1 * tg, sg2 * tg, off2 * tg,
        sb0 * tb, sb1 * tb, sb2 * tb, off2 * tb + tb_off,
    ]
}

#[inline]
pub fn apply_color_matrix_rgb(r: u8, g: u8, b: u8, m: &[f64; 12]) -> [u8; 3] {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;
    let nr = (m[0] * rf + m[1] * gf + m[2] * bf + m[3]) * 255.0;
    let ng = (m[4] * rf + m[5] * gf + m[6] * bf + m[7]) * 255.0;
    let nb = (m[8] * rf + m[9] * gf + m[10] * bf + m[11]) * 255.0;
    [
        nr.round().clamp(0.0, 255.0) as u8,
        ng.round().clamp(0.0, 255.0) as u8,
        nb.round().clamp(0.0, 255.0) as u8,
    ]
}

/// Bộ lọc cơ sở tại thời điểm t: đoạn thời gian màu (nếu có) GHI ĐÈ toàn video.
pub fn effective_color_at(t: f64, global: &ColorGrade, segments: &[ColorSegment]) -> ColorGrade {
    for seg in segments {
        if seg.end > seg.start && t >= seg.start && t < seg.end {
            return ColorGrade {
                preset: seg.preset.clone(),
                brightness: seg.brightness,
                contrast: seg.contrast,
                saturation: seg.saturation,
                temperature: seg.temperature,
            }
            .sanitized();
        }
    }
    global.sanitized()
}

/// Áp bộ lọc màu (cơ sở toàn video/đoạn + các vùng khoanh theo thứ tự danh sách)
/// trực tiếp lên ảnh nguồn RGB24 `w x h` TRƯỚC bước ghép nền/chữ/con trỏ.
/// Trả về `false` nếu không có bộ lọc nào khác Gốc tại `t` (không cần copy buffer).
pub fn apply_color_filters_to_frame(
    src: &[u8],
    dst: &mut Vec<u8>,
    w: usize,
    h: usize,
    global: &ColorGrade,
    segments: &[ColorSegment],
    regions: &[ColorRegion],
    t: f64,
) -> bool {
    let base = effective_color_at(t, global, segments);
    let base_active = !base.is_identity();
    let active_regs: Vec<(&ColorRegion, [f64; 12])> = regions
        .iter()
        .filter(|r| r.end > r.start && t >= r.start && t <= r.end && r.w > 0.0 && r.h > 0.0)
        .filter_map(|r| {
            let g = ColorGrade {
                preset: r.preset.clone(),
                brightness: r.brightness,
                contrast: r.contrast,
                saturation: r.saturation,
                temperature: r.temperature,
            }
            .sanitized();
            if g.is_identity() {
                None
            } else {
                Some((r, color_grade_matrix(&g)))
            }
        })
        .collect();
    if !base_active && active_regs.is_empty() {
        return false;
    }
    dst.resize(src.len(), 0);
    if base_active {
        let m = color_grade_matrix(&base);
        for (s_px, d_px) in src.chunks_exact(3).zip(dst.chunks_exact_mut(3)) {
            let rgb = apply_color_matrix_rgb(s_px[0], s_px[1], s_px[2], &m);
            d_px[0] = rgb[0];
            d_px[1] = rgb[1];
            d_px[2] = rgb[2];
        }
    } else {
        dst.copy_from_slice(src);
    }
    // Áp các vùng khoanh đang hoạt động TRÊN kết quả cơ sở theo đúng thứ tự danh sách.
    for (reg, m) in active_regs {
        let x0 = ((reg.x.clamp(0.0, 1.0) * w as f64).floor() as usize).min(w);
        let y0 = ((reg.y.clamp(0.0, 1.0) * h as f64).floor() as usize).min(h);
        let x1 = (((reg.x + reg.w).clamp(0.0, 1.0) * w as f64).ceil() as usize).min(w);
        let y1 = (((reg.y + reg.h).clamp(0.0, 1.0) * h as f64).ceil() as usize).min(h);
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        for y in y0..y1 {
            let row = y * w * 3;
            for x in x0..x1 {
                let i = row + x * 3;
                let rgb = apply_color_matrix_rgb(dst[i], dst[i + 1], dst[i + 2], &m);
                dst[i] = rgb[0];
                dst[i + 1] = rgb[1];
                dst[i + 2] = rgb[2];
            }
        }
    }
    true
}

/// Thời điểm "cảnh" để lấy frame nguồn + camera + con trỏ: nếu đang trong một
/// vùng nổi bật bật đóng băng hình thì giữ nguyên tại start của vùng đó;
/// ngược lại là chính t. Chữ/media/viền vẫn đánh giá theo t thật.
/// Quét theo `start` tăng dần (kẹp `>= trim_start` và bỏ qua vùng có `start`
/// nằm trong đoạn cắt ripple) để `scene_t` không bao giờ giật lùi hay kéo frame đã cắt.
pub fn freeze_scene_time_clamped(
    regions: &[HighlightRegion],
    t: f64,
    trim_start: f64,
    cuts: &[(f64, f64)],
) -> f64 {
    let mut best_start: Option<f64> = None;
    for r in regions {
        if r.freeze_frame && r.end > r.start && t >= r.start && t < r.end {
            let clamped = r.start.max(trim_start);
            if clamped >= r.end || in_cut(clamped, cuts) {
                continue;
            }
            if best_start.map_or(true, |b| clamped < b) {
                best_start = Some(clamped);
            }
        }
    }
    best_start.unwrap_or(t)
}

pub fn freeze_scene_time(regions: &[HighlightRegion], t: f64) -> f64 {
    freeze_scene_time_clamped(regions, t, 0.0, &[])
}

/// Chuẩn hóa đoạn cắt: kẹp vào [trim_start, trim_end], gộp chồng lấn, bỏ đoạn ngắn.
pub fn normalize_cuts(cuts: &[CutRange], trim_start: f64, trim_end: f64) -> Vec<(f64, f64)> {
    let mut v: Vec<(f64, f64)> = cuts
        .iter()
        .map(|c| (c.start.max(trim_start), c.end.min(trim_end)))
        .filter(|(a, b)| b - a > 0.05)
        .collect();
    v.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out: Vec<(f64, f64)> = Vec::new();
    for c in v {
        if let Some(last) = out.last_mut() {
            if c.0 <= last.1 + 0.001 {
                last.1 = last.1.max(c.1);
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// Các đoạn còn giữ lại sau khi trừ đoạn cắt khỏi khoảng trim.
pub fn kept_segments(trim_start: f64, trim_end: f64, cuts: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut segs = Vec::new();
    let mut cur = trim_start;
    for &(cs, ce) in cuts {
        if cs > cur + 0.001 {
            segs.push((cur, cs.min(trim_end)));
        }
        cur = cur.max(ce);
    }
    if trim_end > cur + 0.001 {
        segs.push((cur, trim_end));
    }
    segs
}

/// Kẹp tốc độ vào 0.5..=4x; giá trị hỏng (NaN/vô cực) -> 1x.
pub fn clamp_speed(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.5, 4.0)
    } else {
        1.0
    }
}

/// Chuẩn hóa đoạn tốc độ thành (start, end, speed) không chồng nhau:
/// đoạn THÊM SAU thắng phần chồng nhau (đoạn cũ bị cắt/tách quanh đoạn mới),
/// bỏ đoạn quá ngắn, gộp đoạn kề nhau cùng tốc độ, sắp xếp theo thời gian.
/// Khớp `normalizeSpeedSegments` phía frontend.
pub fn normalize_speed_segments(segs: &[SpeedSegment]) -> Vec<(f64, f64, f64)> {
    let mut out: Vec<(f64, f64, f64)> = Vec::new();
    for raw in segs {
        let seg = (raw.start.max(0.0), raw.end.max(0.0), clamp_speed(raw.speed));
        if seg.1 - seg.0 <= 0.05 {
            continue;
        }
        let mut next: Vec<(f64, f64, f64)> = Vec::new();
        for o in out {
            if o.1 <= seg.0 + 0.001 || o.0 >= seg.1 - 0.001 {
                next.push(o);
                continue;
            }
            if o.0 < seg.0 - 0.001 {
                next.push((o.0, seg.0, o.2));
            }
            if o.1 > seg.1 + 0.001 {
                next.push((seg.1, o.1, o.2));
            }
        }
        next.push(seg);
        out = next.into_iter().filter(|o| o.1 - o.0 > 0.05).collect();
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged: Vec<(f64, f64, f64)> = Vec::new();
    for o in out {
        if let Some(last) = merged.last_mut() {
            if (last.2 - o.2).abs() < 1e-9 && o.0 <= last.1 + 0.001 {
                last.1 = last.1.max(o.1);
                continue;
            }
        }
        merged.push(o);
    }
    merged
}

/// Tốc độ hiệu dụng tại t: đoạn riêng (đã chuẩn hóa) thắng toàn cục.
pub fn effective_speed_at(t: f64, global_speed: f64, segs: &[(f64, f64, f64)]) -> f64 {
    for &(a, b, sp) in segs {
        if t >= a && t < b {
            return clamp_speed(sp);
        }
    }
    clamp_speed(global_speed)
}

/// Một mảnh thời gian còn giữ có tốc độ không đổi, kèm mốc bản xuất.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpeedSpan {
    pub start: f64,
    pub end: f64,
    pub speed: f64,
    pub out_start: f64,
    pub out_end: f64,
}

/// Ánh xạ thời gian duy nhất: đoạn còn giữ (trim trừ cắt ripple) chia tại mọi
/// biên đoạn tốc độ; thời gian xuất = tích phân thời gian nguồn còn giữ /
/// tốc độ hiệu dụng. Frame, click/zoom, chữ, media, blur, keycap đều đánh giá
/// theo thời gian nguồn của frame xuất (qua `output_to_source`) nên mọi thứ
/// remap nhất quán; tiếng dùng chính các span này (atrim + atempo + concat).
pub fn speed_spans(
    trim_start: f64,
    trim_end: f64,
    cuts: &[(f64, f64)],
    global_speed: f64,
    speed_segments: &[SpeedSegment],
) -> Vec<SpeedSpan> {
    let segs = normalize_speed_segments(speed_segments);
    let mut spans: Vec<SpeedSpan> = Vec::new();
    let mut out = 0.0;
    for (ks, ke) in kept_segments(trim_start, trim_end, cuts) {
        let mut bounds = vec![ks, ke];
        for &(a, b, _) in &segs {
            if a > ks && a < ke {
                bounds.push(a);
            }
            if b > ks && b < ke {
                bounds.push(b);
            }
        }
        bounds.sort_by(|a, b| a.total_cmp(b));
        for w in bounds.windows(2) {
            let (a, b) = (w[0], w[1]);
            if b - a <= 0.0005 {
                continue;
            }
            let speed = effective_speed_at((a + b) / 2.0, global_speed, &segs);
            let out_end = out + (b - a) / speed;
            if let Some(last) = spans.last_mut() {
                if (last.speed - speed).abs() < 1e-9 && (last.end - a).abs() < 0.001 {
                    last.end = b;
                    last.out_end = out_end;
                    out = out_end;
                    continue;
                }
            }
            spans.push(SpeedSpan {
                start: a,
                end: b,
                speed,
                out_start: out,
                out_end,
            });
            out = out_end;
        }
    }
    spans
}

pub fn output_duration(spans: &[SpeedSpan]) -> f64 {
    spans.last().map(|s| s.out_end).unwrap_or(0.0)
}

/// Thời gian nguồn -> thời gian bản xuất (None nếu trong đoạn cắt/ngoài trim).
pub fn source_to_output(t: f64, spans: &[SpeedSpan]) -> Option<f64> {
    for s in spans {
        if t >= s.start && t <= s.end {
            return Some(s.out_start + (t - s.start) / s.speed);
        }
    }
    None
}

/// Như `source_to_output` nhưng kẹp: t trong đoạn cắt -> mốc xuất tại điểm nối
/// ripple; t ngoài trim -> ngoại suy theo tốc độ ở biên gần nhất. Dùng cho cửa
/// sổ overlay bắt đầu/kết thúc trong đoạn cắt hoặc ngoài trim.
pub fn source_to_output_clamped(t: f64, spans: &[SpeedSpan]) -> f64 {
    let (Some(first), Some(last)) = (spans.first(), spans.last()) else {
        return 0.0;
    };
    if t <= first.start {
        return first.out_start - (first.start - t) / first.speed;
    }
    if t >= last.end {
        return last.out_end + (t - last.end) / last.speed;
    }
    for (i, s) in spans.iter().enumerate() {
        if t >= s.start && t <= s.end {
            return s.out_start + (t - s.start) / s.speed;
        }
        if let Some(next) = spans.get(i + 1) {
            if t > s.end && t < next.start {
                return s.out_end;
            }
        }
    }
    last.out_end
}

/// Thời gian bản xuất -> thời gian nguồn (None nếu ngoài bản xuất).
pub fn output_to_source(out_t: f64, spans: &[SpeedSpan]) -> Option<f64> {
    for s in spans {
        if out_t >= s.out_start && out_t <= s.out_end {
            return Some(s.start + (out_t - s.out_start) * s.speed);
        }
    }
    None
}

/// Chuỗi filter atempo cho một tốc độ (rỗng nếu 1x). Nối chuỗi các hệ số
/// trong [0.5, 2] để an toàn với mọi bản FFmpeg (4x = atempo=2,atempo=2).
pub fn atempo_chain(speed: f64) -> String {
    let mut remain = clamp_speed(speed);
    if (remain - 1.0).abs() < 1e-9 {
        return String::new();
    }
    let mut parts: Vec<String> = Vec::new();
    while remain > 2.0 {
        parts.push("atempo=2.0000".into());
        remain /= 2.0;
    }
    while remain < 0.5 {
        parts.push("atempo=0.5000".into());
        remain /= 0.5;
    }
    parts.push(format!("atempo={remain:.4}"));
    format!(",{}", parts.join(","))
}

pub fn in_cut(t: f64, cuts: &[(f64, f64)]) -> bool {
    cuts.iter().any(|&(a, b)| t >= a && t < b)
}

/// Hình chữ nhật pixel của một media overlay trên canvas xuất.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MediaOverlayRect {
    pub x: i64,
    pub y: i64,
    pub w: usize,
    pub h: usize,
    /// Bán kính bo góc đã đổi thang: `radius * canvas_w / 1280`, kẹp nửa cạnh ngắn.
    pub radius_px: f64,
}

/// Chuẩn hóa -> pixel: vị trí làm tròn, kích thước kẹp 1..=2x canvas để tránh
/// cấp phát khổng lồ nếu dữ liệu hỏng; overlay tràn mép canvas vẫn giữ nguyên
/// tọa độ (compositor tự cắt khi vẽ).
pub fn media_overlay_rect(o: &MediaOverlay, canvas_w: usize, canvas_h: usize) -> MediaOverlayRect {
    let cw = canvas_w.max(1) as f64;
    let ch = canvas_h.max(1) as f64;
    let w = (o.w.clamp(0.0, 2.0) * cw).round() as usize;
    let h = (o.h.clamp(0.0, 2.0) * ch).round() as usize;
    let w = w.clamp(1, canvas_w.max(1) * 2);
    let h = h.clamp(1, canvas_h.max(1) * 2);
    let radius_px = (o.radius.max(0.0) * cw / 1280.0).min((w.min(h) as f64) * 0.5);
    MediaOverlayRect {
        x: (o.x.clamp(-2.0, 2.0) * cw).round() as i64,
        y: (o.y.clamp(-2.0, 2.0) * ch).round() as i64,
        w,
        h,
        radius_px,
    }
}

/// Overlay có hiện tại thời điểm `t` (timeline nguồn, đã gồm trim) không —
/// cùng quy ước bao gồm hai đầu như chữ chèn.
pub fn media_overlay_active(o: &MediaOverlay, t: f64) -> bool {
    o.end > o.start && t >= o.start && t <= o.end
}

/// `kind` tường minh thắng; thiếu/lạ thì suy từ đuôi file.
pub fn media_overlay_is_video(o: &MediaOverlay) -> bool {
    match o.kind.trim().to_lowercase().as_str() {
        "video" => true,
        "image" => false,
        _ => {
            let p = o.path.to_lowercase();
            [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]
                .iter()
                .any(|ext| p.ends_with(ext))
        }
    }
}

#[derive(Clone, Debug)]
pub struct ExportOptions {
    pub camera: CameraConfig,
    pub highlight: u32,
    pub smoothing: f64,
    pub bg: String,
    pub padding_pct: f64,
    pub border_radius: f64,
    pub aspect_ratio: AspectRatio,
    pub format: ExportFormat,
    pub trim_start: Option<f64>,
    pub trim_end: Option<f64>,
    /// FPS xuất do người dùng chọn (None = tự động như trước).
    pub fps: Option<u32>,
    /// Mức nén: "light" | "balanced" | "quality".
    pub compression: String,
    /// Kiểu con trỏ: "classic" | "white" | "accent" | "dot".
    pub cursor_style: String,
    /// Hệ số cỡ con trỏ (0.6..=2.0).
    pub cursor_size: f64,
    /// Màu vòng highlight click dạng #rrggbb.
    pub highlight_color: String,
    /// "always" | "click" (chỉ hiện chuột quanh thời điểm click).
    pub cursor_visibility: String,
    /// Ẩn dần con trỏ vẽ lại khi chuột đứng yên quá 1.2s (fade 0.3s).
    pub cursor_hide_idle: bool,
    pub text_overlays: Vec<TextOverlay>,
    pub media_overlays: Vec<MediaOverlay>,
    /// Đoạn xóa ripple (thời gian nguồn).
    pub cut_ranges: Vec<CutRange>,
    /// Tốc độ toàn cục 0.5..=4x.
    pub global_speed: f64,
    /// Đoạn tốc độ riêng, ghi đè toàn cục trong khoảng của nó.
    pub speed_segments: Vec<SpeedSegment>,
    pub blur_regions: Vec<BlurRegion>,
    /// Vùng nổi bật (nền ngoài vùng mờ/tối + viền màu).
    pub highlight_regions: Vec<HighlightRegion>,
    /// Bộ lọc màu toàn video (Gốc = 0/0/0/0).
    pub color_filter: ColorGrade,
    /// Đoạn thời gian lọc màu (ghi đè toàn video trong [start, end]).
    pub color_segments: Vec<ColorSegment>,
    /// Vùng khoanh màn hình lọc màu (áp trên cơ sở theo thứ tự danh sách).
    pub color_regions: Vec<ColorRegion>,
    /// Zoom theo chuột/click: false = không sinh cụm zoom, quay màn bình thường.
    pub mouse_zoom_enabled: bool,
    /// Hiện tổ hợp phím tắt (keycap) từ sự kiện kind="key".
    pub keystrokes_enabled: bool,
    pub keystroke_size: f64,
    /// Độ phân giải xuất: "720" | "1080" | "1440" | "source" (giữ nguồn, trần 2560).
    pub resolution: String,
    /// CRF tùy chỉnh khi compression == "custom" (14..34, thấp = nét hơn).
    pub crf_custom: Option<u32>,
    /// Ảnh nền tự chọn từ máy (rỗng = dùng nền preset hoặc gradient/màu `bg`).
    pub bg_image_path: String,
    /// ID nền dải màu dựng sẵn (rỗng = dùng gradient/màu `bg`).
    pub bg_preset_id: String,
    pub shadow_enabled: bool,
    /// Cường độ bóng đổ khung màn hình 0..1.
    pub shadow_strength: f64,
    /// Preset encoder x264 (rỗng = theo mức nén).
    pub encoder_preset: String,
    /// "crf" | "bitrate"
    pub rate_mode: String,
    pub bitrate_mbps: f64,
    /// Gợi ý thời lượng (giây) từ frontend khi video nguồn (vd WebM/MKV) có Duration: N/A.
    pub duration_hint: Option<f64>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            camera: CameraConfig::default(),
            highlight: 64,
            smoothing: 0.55,
            bg: "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)".into(),
            padding_pct: 5.0,
            border_radius: 16.0,
            aspect_ratio: AspectRatio::Original,
            format: ExportFormat::Mp4,
            trim_start: None,
            trim_end: None,
            fps: None,
            compression: "balanced".into(),
            cursor_style: "classic".into(),
            cursor_size: 1.0,
            highlight_color: "#facc15".into(),
            cursor_visibility: "always".into(),
            cursor_hide_idle: false,
            text_overlays: Vec::new(),
            media_overlays: Vec::new(),
            cut_ranges: Vec::new(),
            global_speed: 1.0,
            speed_segments: Vec::new(),
            blur_regions: Vec::new(),
            highlight_regions: Vec::new(),
            color_filter: ColorGrade::default(),
            color_segments: Vec::new(),
            color_regions: Vec::new(),
            mouse_zoom_enabled: true,
            keystrokes_enabled: true,
            keystroke_size: 30.0,
            resolution: "source".into(),
            crf_custom: None,
            bg_image_path: String::new(),
            bg_preset_id: String::new(),
            shadow_enabled: true,
            shadow_strength: 0.52,
            encoder_preset: String::new(),
            rate_mode: "crf".into(),
            bitrate_mbps: 12.0,
            duration_hint: None,
        }
    }
}

/// Parse màu #rrggbb -> (r,g,b); sai định dạng thì về màu dự phòng cho trước.
pub fn parse_hex_color_or(s: &str, fallback: (f64, f64, f64)) -> (f64, f64, f64) {
    let h = s.trim().trim_start_matches('#');
    if h.len() == 6 {
        if let Ok(v) = u32::from_str_radix(h, 16) {
            return (
                ((v >> 16) & 0xff) as f64,
                ((v >> 8) & 0xff) as f64,
                (v & 0xff) as f64,
            );
        }
    }
    fallback
}

/// Parse màu #rrggbb -> (r,g,b); sai định dạng thì về vàng mặc định.
pub fn parse_hex_color(s: &str) -> (f64, f64, f64) {
    parse_hex_color_or(s, (250.0, 204.0, 21.0))
}

/// Chuột có đang trong cửa sổ hiện quanh một cú click không (chế độ "chỉ hiện khi click").
pub fn cursor_visible_at(clicks: &[&CursorEvent], t: f64, visibility: &str) -> bool {
    if visibility != "click" {
        return true;
    }
    clicks.iter().any(|c| {
        let dt = t - (c.t as f64 / 1000.0);
        (-0.20..=0.90).contains(&dt)
    })
}

/// Các mốc chuột "có hoạt động": click, hoặc vị trí lệch khỏi mốc hoạt động
/// trước quá ~0.2% canvas. Event move heartbeat 10Hz khi đứng yên (cùng vị
/// trí) không tính là hoạt động. `events` phải đã sắp xếp theo thời gian.
pub fn cursor_activity_times(events: &[CursorEvent]) -> Vec<f64> {
    let mut times = Vec::new();
    let mut anchor: Option<(f64, f64)> = None;
    for e in events {
        if e.kind == "key" {
            continue;
        }
        let moved = match anchor {
            None => true,
            Some((ax, ay)) => (e.x - ax).hypot(e.y - ay) > 0.002,
        };
        if e.kind == "click" || moved {
            times.push(e.t as f64 / 1000.0);
            anchor = Some((e.x, e.y));
        }
    }
    times
}

/// Alpha con trỏ khi bật ẩn lúc đứng yên: rõ hoàn toàn tới 1.2s sau hoạt động
/// cuối, fade tuyến tính 0.3s rồi ẩn hẳn; chuột động lại thì hiện ngay.
/// Tắt option (hoặc chưa có hoạt động nào) luôn trả 1 — không đổi hành vi cũ.
pub fn cursor_idle_alpha(activity: &[f64], t: f64, hide_idle: bool) -> f64 {
    if !hide_idle {
        return 1.0;
    }
    let idx = activity.partition_point(|&a| a <= t);
    if idx == 0 {
        return 1.0;
    }
    let idle = t - activity[idx - 1];
    if idle <= 1.2 + 1e-9 {
        1.0
    } else if idle >= 1.5 - 1e-9 {
        0.0
    } else {
        1.0 - (idle - 1.2) / 0.3
    }
}

#[derive(Clone, Debug)]
pub struct ClickPoint {
    pub t: f64,
    pub x: f64,
    pub y: f64,
}

/// Một bước pan đã được ổn định (chỉ sinh ra khi click vượt khỏi dead zone + đạt ngưỡng hysteresis).
#[derive(Clone, Debug)]
pub struct PanStep {
    pub start: f64,
    pub dur: f64,
    pub dx: f64,
    pub dy: f64,
}

#[derive(Clone, Debug)]
pub struct ZoomCluster {
    pub enter_start: f64,
    pub enter_end: f64,
    pub exit_start: f64,
    pub exit_end: f64,
    pub points: Vec<ClickPoint>,
    pub init_x: f64,
    pub init_y: f64,
    pub pans: Vec<PanStep>,
}

#[derive(Clone, Copy, Debug)]
pub struct CameraState {
    #[allow(dead_code)]
    pub k: f64,
    pub scale: f64,
    pub cx_eff: f64,
    pub cy_eff: f64,
    pub left: f64,
    pub top: f64,
    pub view_w: f64,
}

/// Quintic smootherstep C2: đạo hàm bậc 1 và bậc 2 đều bằng 0 ở hai đầu.
#[inline]
pub fn smootherstep_01(v: f64) -> f64 {
    let c = v.clamp(0.0, 1.0);
    c * c * c * (c * (c * 6.0 - 15.0) + 10.0)
}

/// Tính chuỗi bước pan ổn định cho một cụm click:
/// 1. Dead zone 50–68% khung nhìn (mặc định ~63.5% ở stability=0.75): click trong vùng an toàn -> giữ nguyên tâm.
/// 2. Chống đảo hướng tạm thời (detour suppression): click sát mép nhưng vẫn trong khung và click kế quay lại dead zone -> giữ yên.
/// 3. Lookahead gộp click luân phiên/gần nhau trong một khung nhìn chung nếu vừa `fit_half`.
/// 4. Hysteresis: chỉ pan khi độ lệch tâm mới đạt ngưỡng `hyst_min`, dịch chuyển tối thiểu vào vùng thoải mái (`comfort_half`).
/// 5. Pan quintic chậm (0.90–1.40s ở mặc định), không bao giờ chồng lấn hai bước pan.
/// Đồng nhất từng dòng công thức với `App.tsx::buildStabilizedPans`.
fn build_stabilized_pans(points: &[ClickPoint], cfg: &CameraConfig) -> (f64, f64, Vec<PanStep>) {
    if points.is_empty() {
        return (0.5, 0.5, Vec::new());
    }
    let s = cfg.stability.clamp(0.0, 1.0);
    let view_w = 1.0 / cfg.zoom.max(1.0);
    let min_c = 0.5 * view_w;
    let max_c = 1.0 - min_c;
    let clamp_c = |v: f64| v.clamp(min_c, max_c);

    // Vùng an toàn 50%..68% khung nhìn (s=0.75 -> 63.5%, nằm trọn khoảng 55-65%)
    let dead_zone_frac = 0.50 + 0.18 * s;
    let half_dz = 0.5 * dead_zone_frac * view_w;
    // Khung bao chung để gộp click luân phiên hai phía gần nhau thành một khung tĩnh
    let fit_half = 0.5 * (dead_zone_frac + 0.12).min(0.80) * view_w;
    // Vùng định tâm thoải mái (nhỏ hơn dead zone để tạo biên hysteresis tự nhiên)
    let comfort_half = 0.5 * (0.28 + 0.10 * s) * view_w;
    // Ngưỡng hysteresis tối thiểu cho độ dời tâm camera
    let hyst_min = (0.04 + 0.08 * s) * view_w;
    // Cửa sổ nhìn trước để gộp các click gần nhau/luân phiên
    let lookahead_sec = 1.4 + 2.2 * s;
    // Cửa sổ giữ khung khi có 1 click lệch nhẹ nhưng click ngay sau quay lại vùng an toàn
    let detour_sec = 0.6 + 1.4 * s;
    let visible_half = 0.45 * view_w;

    let group_from = |start_idx: usize| -> (usize, (f64, f64, f64, f64)) {
        let mut bx0 = points[start_idx].x;
        let mut bx1 = bx0;
        let mut by0 = points[start_idx].y;
        let mut by1 = by0;
        let mut end_idx = start_idx;
        let t0 = points[start_idx].t;

        for j in (start_idx + 1)..points.len() {
            if points[j].t - t0 > lookahead_sec {
                break;
            }
            let nbx0 = bx0.min(points[j].x);
            let nbx1 = bx1.max(points[j].x);
            let nby0 = by0.min(points[j].y);
            let nby1 = by1.max(points[j].y);
            let mx = clamp_c(0.5 * (nbx0 + nbx1));
            let my = clamp_c(0.5 * (nby0 + nby1));
            let mut ok = true;
            for pt in &points[start_idx..=j] {
                if (pt.x - mx).abs() > fit_half || (pt.y - my).abs() > fit_half {
                    ok = false;
                    break;
                }
            }
            if ok {
                bx0 = nbx0;
                bx1 = nbx1;
                by0 = nby0;
                by1 = nby1;
                end_idx = j;
            } else {
                break;
            }
        }
        (end_idx, (bx0, bx1, by0, by1))
    };

    let (end0, (bx0, bx1, by0, by1)) = group_from(0);
    let init_x = clamp_c(0.5 * (bx0 + bx1));
    let init_y = clamp_c(0.5 * (by0 + by1));
    let mut cur_tx = init_x;
    let mut cur_ty = init_y;
    let mut pans: Vec<PanStep> = Vec::new();
    let mut last_pan_end = points[0].t + 0.12;
    let mut i = end0 + 1;

    while i < points.len() {
        let pt = &points[i];
        // 1. Dead zone: click nằm trong vùng an toàn -> giữ nguyên tâm, không pan.
        if (pt.x - cur_tx).abs() <= half_dz && (pt.y - cur_ty).abs() <= half_dz {
            i += 1;
            continue;
        }

        // 2. Chống lia qua lại tạm thời: click vẫn nằm trong khung nhìn và click kế tiếp quay lại dead zone.
        if (pt.x - cur_tx).abs() <= visible_half
            && (pt.y - cur_ty).abs() <= visible_half
            && i + 1 < points.len()
            && (points[i + 1].t - pt.t) <= detour_sec
            && (points[i + 1].x - cur_tx).abs() <= half_dz
            && (points[i + 1].y - cur_ty).abs() <= half_dz
        {
            i += 1;
            continue;
        }

        // 3. Lookahead gộp các click gần nhau/luân phiên vào cùng một khung nhìn.
        let (end_i, (gbx0, gbx1, gby0, gby1)) = group_from(i);
        let lo_x = min_c.max(gbx1 - comfort_half);
        let hi_x = max_c.min(gbx0 + comfort_half);
        let cand_x = if lo_x <= hi_x {
            cur_tx.clamp(lo_x, hi_x)
        } else {
            clamp_c(0.5 * (gbx0 + gbx1))
        };

        let lo_y = min_c.max(gby1 - comfort_half);
        let hi_y = max_c.min(gby0 + comfort_half);
        let cand_y = if lo_y <= hi_y {
            cur_ty.clamp(lo_y, hi_y)
        } else {
            clamp_c(0.5 * (gby0 + gby1))
        };

        // 4. Hysteresis: tâm mới phải lệch đủ ngưỡng mới thực hiện pan.
        let dist = (cand_x - cur_tx).hypot(cand_y - cur_ty);
        if dist < hyst_min {
            i += 1;
            continue;
        }

        // 5. Pan quintic chậm (~0.90–1.40s ở stability=0.75) tỉ lệ mượt theo khoảng cách.
        let min_dur = 0.75 + 0.20 * s;
        let max_dur = 1.10 + 0.40 * s;
        let dist_norm = (dist / (view_w * 0.85).max(0.15)).clamp(0.0, 1.0);
        let pan_dur = min_dur + (max_dur - min_dur) * dist_norm;

        // Đón đầu: pan gần như tới nơi trước click (85% hành trình), phần còn lại lắng nhẹ sau click.
        let ideal_start = pt.t - pan_dur * if cfg.anticipate { 0.85 } else { 0.48 };
        let pan_start = (last_pan_end + 0.08).max(ideal_start);
        pans.push(PanStep {
            start: pan_start,
            dur: pan_dur,
            dx: cand_x - cur_tx,
            dy: cand_y - cur_ty,
        });
        cur_tx = cand_x;
        cur_ty = cand_y;
        last_pan_end = pan_start + pan_dur;
        i = end_i + 1;
    }

    (init_x, init_y, pans)
}

/// Gom các cú click gần nhau thành cụm zoom không chồng lấn + tính sẵn quỹ đạo pan ổn định.
/// Đồng nhất thuật toán với `App.tsx::buildClusters`.
pub fn build_clusters(events: &[CursorEvent], cfg: &CameraConfig) -> Vec<ZoomCluster> {
    let cfg = cfg.sanitized();
    let min_rest = 0.25;
    let mut clusters: Vec<ZoomCluster> = Vec::new();

    for c in events.iter().filter(|e| e.kind == "click") {
        let ct = c.t as f64 / 1000.0;
        // Đón đầu: zoom vào [click - lead, click] — đầy zoom đúng lúc click, tâm trượt dần
        // về điểm click trong lúc zoom (kẹp ở đầu video nếu click quá sớm).
        // Tắt đón đầu: giữ hành vi cũ, bắt đầu trước click một đoạn ngắn rồi đầy sau click.
        let (next_enter_start, next_enter_end) = if cfg.anticipate {
            ((ct - cfg.lead).max(0.0), ct.max(0.05))
        } else {
            let start = (ct - (cfg.zoom_in * 0.45).min(0.55)).max(0.0);
            (start, start + cfg.zoom_in)
        };
        let next_exit_start = (ct + cfg.hold).max(next_enter_end + 0.15);
        let next_exit_end = next_exit_start + cfg.zoom_out;

        if let Some(last) = clusters.last_mut() {
            if next_enter_start <= last.exit_end + min_rest {
                last.exit_start = last.exit_start.max(next_exit_start);
                last.exit_end = last.exit_start + cfg.zoom_out;
                last.points.push(ClickPoint {
                    t: ct,
                    x: c.x,
                    y: c.y,
                });
                continue;
            }
        }

        clusters.push(ZoomCluster {
            enter_start: next_enter_start,
            enter_end: next_enter_end,
            exit_start: next_exit_start,
            exit_end: next_exit_end,
            points: vec![ClickPoint {
                t: ct,
                x: c.x,
                y: c.y,
            }],
            init_x: 0.5,
            init_y: 0.5,
            pans: Vec::new(),
        });
    }

    for idx in 0..clusters.len() {
        let (init_x, init_y, pans) = build_stabilized_pans(&clusters[idx].points, &cfg);
        clusters[idx].init_x = init_x;
        clusters[idx].init_y = init_y;
        if let Some(last_pan) = pans.last() {
            let pan_end = last_pan.start + last_pan.dur;
            let max_exit_start = if idx + 1 < clusters.len() {
                (clusters[idx + 1].enter_start - cfg.zoom_out - 0.05)
                    .max(clusters[idx].exit_start)
            } else {
                f64::INFINITY
            };
            clusters[idx].exit_start = clusters[idx]
                .exit_start
                .max(pan_end + 0.15)
                .min(max_exit_start);
            clusters[idx].exit_end = clusters[idx].exit_start + cfg.zoom_out;
        }
        clusters[idx].pans = pans;
    }

    clusters
}

/// Cụm zoom theo tick "Zoom theo chuột": tắt -> rỗng (camera đứng yên 1x,
/// không đoạn zoom nào được sinh hay áp dụng ở preview lẫn bản xuất).
pub fn zoom_clusters(
    events: &[CursorEvent],
    cfg: &CameraConfig,
    mouse_zoom_enabled: bool,
) -> Vec<ZoomCluster> {
    if mouse_zoom_enabled {
        build_clusters(events, cfg)
    } else {
        Vec::new()
    }
}

/// Nội suy tâm mục tiêu liên tục C2 theo danh sách `PanStep` đã ổn định của cụm.
fn cluster_target_at(cluster: &ZoomCluster, t: f64, cfg: &CameraConfig) -> (f64, f64) {
    let min_c = 0.5 / cfg.zoom;
    let max_c = 1.0 - min_c;
    let mut tx = cluster.init_x;
    let mut ty = cluster.init_y;
    for p in &cluster.pans {
        let w = smootherstep_01((t - p.start) / p.dur.max(0.05));
        tx += p.dx * w;
        ty += p.dy * w;
    }
    (tx.clamp(min_c, max_c), ty.clamp(min_c, max_c))
}

/// Đánh giá trạng thái camera liên tục tại thời điểm `t` (giây).
/// Nội suy trong không gian khung nhìn (viewport) giúp:
/// - Kẹp biên hoàn hảo `[0, 1]` ở mọi khung hình mà không có điểm gãy đạo hàm khi gặp mép.
/// - Tốc độ phóng đại cảm quan đều và mượt (không vọt nhanh lúc đầu rồi chậm đột ngột).
/// Đồng nhất từng công thức với `App.tsx::cameraAt`.
pub fn camera_at(clusters: &[ZoomCluster], t: f64, cfg: &CameraConfig) -> CameraState {
    let cfg = cfg.sanitized();
    if cfg.zoom <= 1.001 || clusters.is_empty() {
        return CameraState {
            k: 0.0,
            scale: 1.0,
            cx_eff: 0.5,
            cy_eff: 0.5,
            left: 0.0,
            top: 0.0,
            view_w: 1.0,
        };
    }

    for c in clusters {
        if t < c.enter_start || t > c.exit_end {
            continue;
        }
        let k_in = smootherstep_01((t - c.enter_start) / (c.enter_end - c.enter_start).max(0.05));
        let k_out =
            1.0 - smootherstep_01((t - c.exit_start) / (c.exit_end - c.exit_start).max(0.05));
        let k = (k_in * k_out).clamp(0.0, 1.0);
        if k <= 1e-7 {
            break;
        }

        let (tx, ty) = cluster_target_at(c, t, &cfg);
        let min_c = 0.5 / cfg.zoom;
        let max_c = 1.0 - min_c;
        let tx_clamped = tx.clamp(min_c, max_c);
        let ty_clamped = ty.clamp(min_c, max_c);

        let left_full = tx_clamped - min_c;
        let top_full = ty_clamped - min_c;
        let left = left_full * k;
        let top = top_full * k;
        let view_w = 1.0 - (1.0 - 1.0 / cfg.zoom) * k;
        let scale = 1.0 / view_w;
        let cx_eff = left + view_w * 0.5;
        let cy_eff = top + view_w * 0.5;

        return CameraState {
            k,
            scale,
            cx_eff,
            cy_eff,
            left,
            top,
            view_w,
        };
    }

    CameraState {
        k: 0.0,
        scale: 1.0,
        cx_eff: 0.5,
        cy_eff: 0.5,
        left: 0.0,
        top: 0.0,
        view_w: 1.0,
    }
}

fn interp_raw_cursor(events: &[CursorEvent], tt: f64) -> (f64, f64) {
    let n = events.len();
    if n == 0 {
        return (0.5, 0.5);
    }
    let t_ms = tt * 1000.0;
    if t_ms <= events[0].t as f64 {
        return (events[0].x, events[0].y);
    }
    if t_ms >= events[n - 1].t as f64 {
        return (events[n - 1].x, events[n - 1].y);
    }
    let idx = events.partition_point(|e| (e.t as f64) <= t_ms);
    let hi = idx.min(n - 1);
    let lo = hi.saturating_sub(1);
    let a = &events[lo];
    let b = &events[hi];
    let span = ((b.t - a.t) as f64).max(1.0);
    let f = ((t_ms - a.t as f64) / span).clamp(0.0, 1.0);
    (a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f)
}

/// Làm mượt đường chuột đa điểm + khóa điểm click (±75ms) đồng nhất với `App.tsx::cursorAt`.
pub fn cursor_at(
    events: &[CursorEvent],
    clicks: &[&CursorEvent],
    t: f64,
    smoothing: f64,
) -> (f64, f64) {
    if events.is_empty() {
        return (0.5, 0.5);
    }
    if events.iter().any(|e| e.kind == "key") {
        let pointer_only: Vec<CursorEvent> = events
            .iter()
            .filter(|e| e.kind != "key")
            .cloned()
            .collect();
        return cursor_at(&pointer_only, clicks, t, smoothing);
    }
    let (mut sx, mut sy) = if smoothing <= 0.01 {
        interp_raw_cursor(events, t)
    } else {
        let step = smoothing.clamp(0.0, 1.0) * 0.022;
        const WEIGHTS: [f64; 5] = [0.34, 0.25, 0.19, 0.13, 0.09];
        let mut ax = 0.0;
        let mut ay = 0.0;
        let mut wt = 0.0;
        for (i, &w) in WEIGHTS.iter().enumerate() {
            let (px, py) = interp_raw_cursor(events, (t - (i as f64) * step).max(0.0));
            ax += px * w;
            ay += py * w;
            wt += w;
        }
        (ax / wt, ay / wt)
    };
    let lock_win = 0.075;
    let mut best_click: Option<&CursorEvent> = None;
    let mut best_dist = lock_win;
    for &c in clicks {
        let d = (t - c.t as f64 / 1000.0).abs();
        if d < best_dist {
            best_dist = d;
            best_click = Some(c);
        }
    }
    if let Some(c) = best_click {
        let w = smootherstep_01(1.0 - best_dist / lock_win);
        sx += (c.x - sx) * w;
        sy += (c.y - sy) * w;
    }
    (sx, sy)
}

fn press_scale_at(clicks: &[&CursorEvent], t: f64) -> f64 {
    let mut ps = 1.0f64;
    for &c in clicks {
        let dt = t - c.t as f64 / 1000.0;
        if dt >= 0.0 && dt <= CLICK_PRESS_DURATION {
            let s = 1.0 - 0.16 * ((dt / CLICK_PRESS_DURATION) * std::f64::consts::PI).sin();
            if s < ps {
                ps = s;
            }
        }
    }
    ps
}

/// Phân tích chuỗi CSS `linear-gradient(...)` lấy danh sách `(stop 0..1, [r,g,b])`.
fn parse_css_gradient(bg: &str) -> Vec<(f64, [u8; 3])> {
    let mut raw: Vec<(Option<f64>, [u8; 3])> = Vec::new();
    let bytes = bg.as_bytes();
    let mut i = 0;
    while i + 6 < bytes.len() {
        if bytes[i] == b'#' {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 7]) {
                if hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(24);
                    let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(28);
                    let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(48);
                    let mut j = i + 7;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    let start_num = j;
                    while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                        j += 1;
                    }
                    let pct = if j > start_num && j < bytes.len() && bytes[j] == b'%' {
                        std::str::from_utf8(&bytes[start_num..j])
                            .ok()
                            .and_then(|s| s.parse::<f64>().ok())
                            .map(|v| (v / 100.0).clamp(0.0, 1.0))
                    } else {
                        None
                    };
                    raw.push((pct, [r, g, b]));
                    i += 7;
                    continue;
                }
            }
        }
        i += 1;
    }
    if raw.is_empty() {
        return vec![
            (0.0, [0x1e, 0x1b, 0x4b]),
            (0.5, [0x43, 0x38, 0xca]),
            (1.0, [0x7e, 0x22, 0xce]),
        ];
    }
    if raw.len() == 1 {
        return vec![(0.0, raw[0].1), (1.0, raw[0].1)];
    }
    let n = raw.len();
    let mut stops: Vec<(f64, [u8; 3])> = Vec::with_capacity(n);
    for (idx, (pct, rgb)) in raw.into_iter().enumerate() {
        let pos = pct.unwrap_or_else(|| idx as f64 / (n - 1) as f64);
        stops.push((pos, rgb));
    }
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    stops
}

fn sample_gradient(stops: &[(f64, [u8; 3])], t: f64) -> [u8; 3] {
    let t = t.clamp(0.0, 1.0);
    if t <= stops[0].0 {
        return stops[0].1;
    }
    for w in stops.windows(2) {
        let (t0, c0) = w[0];
        let (t1, c1) = w[1];
        if t <= t1 {
            let f = ((t - t0) / (t1 - t0).max(1e-6)).clamp(0.0, 1.0);
            return [
                (c0[0] as f64 + (c1[0] as f64 - c0[0] as f64) * f).round() as u8,
                (c0[1] as f64 + (c1[1] as f64 - c0[1] as f64) * f).round() as u8,
                (c0[2] as f64 + (c1[2] as f64 - c0[2] as f64) * f).round() as u8,
            ];
        }
    }
    stops[stops.len() - 1].1
}

/// Dựng ảnh nền RGB24 gradient 135° kèm bóng đổ mềm phía sau khung video.
fn build_background_rgb(
    cw: usize,
    ch: usize,
    pad_x: usize,
    pad_y: usize,
    iw: usize,
    ih: usize,
    radius: f64,
    stops: &[(f64, [u8; 3])],
    shadow_strength: f64,
) -> Vec<u8> {
    let mut buf = vec![0u8; cw * ch * 3];
    let cx = pad_x as f64 + iw as f64 * 0.5;
    let cy_sh = pad_y as f64 + ih as f64 * 0.5 + 14.0;
    let half_w = (iw as f64 * 0.5 - radius).max(0.0);
    let half_h = (ih as f64 * 0.5 - radius).max(0.0);
    let spread = 48.0;
    let inv_cw = 1.0 / (cw as f64);
    let inv_ch = 1.0 / (ch as f64);

    for y in 0..ch {
        let yf = y as f64;
        let dy = ((yf - cy_sh).abs() - half_h).max(0.0);
        let row_off = y * cw * 3;
        for x in 0..cw {
            let xf = x as f64;
            let t = (xf * inv_cw + yf * inv_ch) * 0.5;
            let [mut r, mut g, mut b] = sample_gradient(stops, t);

            let dx = ((xf - cx).abs() - half_w).max(0.0);
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            if dist < spread {
                let s = (1.0 - dist.max(0.0) / spread).clamp(0.0, 1.0);
                let dark = s * s * shadow_strength.clamp(0.0, 1.0);
                let keep = 1.0 - dark;
                r = (r as f64 * keep) as u8;
                g = (g as f64 * keep) as u8;
                b = (b as f64 * keep) as u8;
            }
            let idx = row_off + x * 3;
            buf[idx] = r;
            buf[idx + 1] = g;
            buf[idx + 2] = b;
        }
    }
    buf
}

/// Giải mã ảnh nền phủ kín canvas (cover-crop giữa) thành RGB24.
fn decode_bg_image(
    ffmpeg: &Path,
    path: &str,
    canvas_w: usize,
    canvas_h: usize,
) -> Result<Vec<u8>, String> {
    if !Path::new(path).exists() {
        return Err(format!("Không thấy file ảnh nền: {path}"));
    }
    let vf = format!(
        "scale={canvas_w}:{canvas_h}:force_original_aspect_ratio=increase,crop={canvas_w}:{canvas_h},format=rgb24"
    );
    let output = crate::hidden_command(ffmpeg)
        .args([
            "-hide_banner", "-loglevel", "error", "-i", path,
            "-frames:v", "1", "-vf", &vf,
            "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Không đọc được ảnh nền {path}: {e}"))?;
    if !output.status.success() || output.stdout.len() != canvas_w * canvas_h * 3 {
        return Err(format!(
            "Không đọc được ảnh nền {path}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

/// Lấy bytes PNG nhúng sẵn cho nền dải màu ("Dải màu") — dùng chung đúng file với preview React.
fn bg_preset_bytes(id: &str) -> Option<&'static [u8]> {
    match id {
        "ocean-amber" => Some(include_bytes!("../../src/assets/backgrounds/ocean-amber.png")),
        "sunset-coral" => Some(include_bytes!("../../src/assets/backgrounds/sunset-coral.png")),
        "forest-mist" => Some(include_bytes!("../../src/assets/backgrounds/forest-mist.png")),
        "violet-dream" => Some(include_bytes!("../../src/assets/backgrounds/violet-dream.png")),
        "desert-sand" => Some(include_bytes!("../../src/assets/backgrounds/desert-sand.png")),
        "midnight-aurora" => Some(include_bytes!("../../src/assets/backgrounds/midnight-aurora.png")),
        _ => None,
    }
}

/// Giải mã ảnh PNG nhúng sẵn qua FFmpeg stdin (image2pipe) phủ kín canvas (cover-crop giữa) thành RGB24.
fn decode_bg_bytes(
    ffmpeg: &Path,
    png_bytes: &'static [u8],
    label: &str,
    canvas_w: usize,
    canvas_h: usize,
) -> Result<Vec<u8>, String> {
    let vf = format!(
        "scale={canvas_w}:{canvas_h}:force_original_aspect_ratio=increase,crop={canvas_w}:{canvas_h},format=rgb24"
    );
    let mut child = crate::hidden_command(ffmpeg)
        .args([
            "-hide_banner", "-loglevel", "error",
            "-f", "image2pipe", "-vcodec", "png", "-i", "pipe:0",
            "-frames:v", "1", "-vf", &vf,
            "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Không chạy được FFmpeg giải mã nền preset {label}: {e}"))?;
    let writer = child.stdin.take().map(|mut stdin| {
        std::thread::spawn(move || {
            let _ = stdin.write_all(png_bytes);
            let _ = stdin.flush();
        })
    });
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Không đọc được nền preset {label}: {e}"))?;
    if let Some(handle) = writer {
        let _ = handle.join();
    }
    if !output.status.success() || output.stdout.len() != canvas_w * canvas_h * 3 {
        return Err(format!(
            "Không giải mã được nền preset {label}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

/// Áp bóng đổ mềm quanh khung màn hình lên nền có sẵn (ảnh nền tự chọn).
#[allow(clippy::too_many_arguments)]
fn apply_screen_shadow(
    buf: &mut [u8],
    cw: usize,
    ch: usize,
    pad_x: usize,
    pad_y: usize,
    iw: usize,
    ih: usize,
    radius: f64,
    shadow_strength: f64,
) {
    if shadow_strength <= 0.001 {
        return;
    }
    let cx = pad_x as f64 + iw as f64 * 0.5;
    let cy_sh = pad_y as f64 + ih as f64 * 0.5 + 14.0;
    let half_w = (iw as f64 * 0.5 - radius).max(0.0);
    let half_h = (ih as f64 * 0.5 - radius).max(0.0);
    let spread = 48.0 * (cw as f64 / 1280.0).max(0.5);
    for y in 0..ch {
        let dy = ((y as f64 - cy_sh).abs() - half_h).max(0.0);
        for x in 0..cw {
            let dx = ((x as f64 - cx).abs() - half_w).max(0.0);
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            if dist < spread {
                let t = (1.0 - dist.max(0.0) / spread).clamp(0.0, 1.0);
                let keep = 1.0 - t * t * shadow_strength.clamp(0.0, 1.0);
                let idx = (y * cw + x) * 3;
                for c in 0..3 {
                    buf[idx + c] = (buf[idx + c] as f64 * keep) as u8;
                }
            }
        }
    }
}

/// Dựng mặt nạ bo góc anti-aliased (`0..=255`) cho khung màn hình `iw x ih`.
fn build_rounded_mask(iw: usize, ih: usize, radius: f64) -> Vec<u8> {
    let mut mask = vec![255u8; iw * ih];
    if radius <= 0.5 {
        return mask;
    }
    let cx = iw as f64 * 0.5;
    let cy = ih as f64 * 0.5;
    let half_w = (cx - radius).max(0.0);
    let half_h = (cy - radius).max(0.0);
    let r_lim = (radius.ceil() as usize + 2).min(iw / 2).min(ih / 2);

    for y in 0..ih {
        if y >= r_lim && y < ih - r_lim {
            continue;
        }
        let dy = ((y as f64 + 0.5 - cy).abs() - half_h).max(0.0);
        let row_off = y * iw;
        for x in 0..r_lim {
            let dx = ((x as f64 + 0.5 - cx).abs() - half_w).max(0.0);
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            let a = ((0.5 - dist).clamp(0.0, 1.0) * 255.0).round() as u8;
            mask[row_off + x] = a;
            mask[row_off + (iw - 1 - x)] = a;
        }
    }
    mask
}

/// Khoảng cách có dấu từ điểm `(px, py)` tới đa giác lồi/lõm (âm = bên trong).
fn signed_dist_polygon(px: f64, py: f64, poly: &[(f64, f64)]) -> f64 {
    let n = poly.len();
    let mut min_d2 = f64::INFINITY;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (ax, ay) = poly[i];
        let (bx, by) = poly[j];
        // Ray-cast kiểm tra trong/ngoài
        if ((ay > py) != (by > py)) && (px < (bx - ax) * (py - ay) / (by - ay + 1e-12) + ax) {
            inside = !inside;
        }
        // Khoảng cách bình phương tới đoạn [a, b]
        let ex = bx - ax;
        let ey = by - ay;
        let wx = px - ax;
        let wy = py - ay;
        let t = ((wx * ex + wy * ey) / (ex * ex + ey * ey).max(1e-12)).clamp(0.0, 1.0);
        let dx = wx - ex * t;
        let dy = wy - ey * t;
        let d2 = dx * dx + dy * dy;
        if d2 < min_d2 {
            min_d2 = d2;
        }
        j = i;
    }
    let d = min_d2.sqrt();
    if inside {
        -d
    } else {
        d
    }
}

/// Dựng sprite con trỏ macOS 128x128 RGBA bằng SDF + supersampling 2x2 sắc nét tuyệt đối
/// (khớp hoàn toàn hình học SVG trong `App.tsx` và `scripts/generate-cursor.py`).
/// Hotspot nằm tại tỉ lệ `(4.0/32, 2.5/32) = (0.125, 0.078125)`.
fn build_macos_cursor_sprite(size: usize, style: &str) -> Vec<u8> {
    const POLY: [(f64, f64); 7] = [
        (4.0, 2.5),
        (4.0, 25.0),
        (9.3, 19.9),
        (12.9, 27.6),
        (15.9, 26.2),
        (12.3, 18.6),
        (19.8, 18.6),
    ];
    let mut out = vec![0u8; size * size * 4];
    let inv_size = 32.0 / (size as f64);
    let border_w = 1.25; // nửa độ rộng viền trắng trong không gian 32x32
    let aa = 0.16;

    for y in 0..size {
        for x in 0..size {
            let mut ar = 0.0f64;
            let mut ag = 0.0f64;
            let mut ab = 0.0f64;
            let mut aa_acc = 0.0f64;

            for sy in 0..2 {
                for sx in 0..2 {
                    let gx = (x as f64 + 0.25 + 0.5 * sx as f64) * inv_size;
                    let gy = (y as f64 + 0.25 + 0.5 * sy as f64) * inv_size;

                    // 1. Bóng đổ mềm lệch (0.65, 1.35) — khớp hình dáng style ("dot" = bóng tròn)
                    let sd_sh = if style == "dot" {
                        ((gx - 0.65 - 10.0).powi(2) + (gy - 1.35 - 10.0).powi(2)).sqrt()
                            - (6.5 + border_w)
                    } else {
                        signed_dist_polygon(gx - 0.65, gy - 1.35, &POLY) - border_w
                    };
                    let sh_a = if sd_sh < 3.2 {
                        let v = (1.0 - (sd_sh + 0.4).max(0.0) / 3.6).clamp(0.0, 1.0);
                        v * v * 0.44
                    } else {
                        0.0
                    };

                    // 2. Viền + thân theo style; "dot" là chấm tròn thay mũi tên.
                    let sd = if style == "dot" {
                        ((gx - 10.0).powi(2) + (gy - 10.0).powi(2)).sqrt() - 6.5
                    } else {
                        signed_dist_polygon(gx, gy, &POLY)
                    };
                    let white_a = ((border_w - sd) / aa + 0.5).clamp(0.0, 1.0);
                    let black_a = ((-sd) / aa + 0.5).clamp(0.0, 1.0);

                    // Ghép premultiplied: shadow -> white -> black
                    let mut r = 0.0;
                    let mut g = 0.0;
                    let mut b = 0.0;
                    let mut a = sh_a;

                    let (edge, body): ((f64, f64, f64), (f64, f64, f64)) = match style {
                        "white" => ((14.0, 15.0, 20.0), (255.0, 255.0, 255.0)),
                        "accent" => ((255.0, 255.0, 255.0), (99.0, 102.0, 241.0)),
                        "dot" => ((255.0, 255.0, 255.0), (245.0, 158.0, 11.0)),
                        _ => ((255.0, 255.0, 255.0), (14.0, 15.0, 20.0)),
                    };
                    r = edge.0 * white_a + r * (1.0 - white_a);
                    g = edge.1 * white_a + g * (1.0 - white_a);
                    b = edge.2 * white_a + b * (1.0 - white_a);
                    a = white_a + a * (1.0 - white_a);

                    r = body.0 * black_a + r * (1.0 - black_a);
                    g = body.1 * black_a + g * (1.0 - black_a);
                    b = body.2 * black_a + b * (1.0 - black_a);
                    a = black_a + a * (1.0 - black_a);

                    ar += r;
                    ag += g;
                    ab += b;
                    aa_acc += a;
                }
            }

            let a_final = (aa_acc * 0.25).clamp(0.0, 1.0);
            let idx = (y * size + x) * 4;
            if a_final > 1e-4 {
                // Lưu premultiplied RGBA để nội suy bilinear sub-pixel không bị viền đen.
                out[idx] = (ar * 0.25).clamp(0.0, 255.0).round() as u8;
                out[idx + 1] = (ag * 0.25).clamp(0.0, 255.0).round() as u8;
                out[idx + 2] = (ab * 0.25).clamp(0.0, 255.0).round() as u8;
                out[idx + 3] = (a_final * 255.0).round() as u8;
            }
        }
    }
    out
}

/// Vẽ vòng tròn click ripple anti-aliased nở mượt + mờ dần lên `out_buf` (RGB24),
/// cắt gọn trong khung màn hình bo góc.
#[allow(clippy::too_many_arguments)]
fn draw_ripple_rgb(
    out_buf: &mut [u8],
    cw: usize,
    _ch: usize,
    pad_x: usize,
    pad_y: usize,
    iw: usize,
    ih: usize,
    mask: &[u8],
    cx_px: f64,
    cy_px: f64,
    diameter: f64,
    fade: f64,
    color: (f64, f64, f64),
) {
    let radius = diameter * 0.5;
    let ring_w = (2.6 * (0.75 + 0.25 * fade)).max(1.5);
    let max_r = radius + ring_w * 3.0 + 2.0;

    let x0 = ((cx_px - max_r).floor() as isize).max(pad_x as isize) as usize;
    let x1 = ((cx_px + max_r).ceil() as isize).min((pad_x + iw) as isize) as usize;
    let y0 = ((cy_px - max_r).floor() as isize).max(pad_y as isize) as usize;
    let y1 = ((cy_px + max_r).ceil() as isize).min((pad_y + ih) as isize) as usize;
    if x0 >= x1 || y0 >= y1 || fade <= 0.004 {
        return;
    }

    for y in y0..y1 {
        let dy = (y as f64 + 0.5) - cy_px;
        let my = y - pad_y;
        let mask_row = my * iw;
        let out_row = y * cw * 3;
        for x in x0..x1 {
            let m_a = mask[mask_row + (x - pad_x)];
            if m_a == 0 {
                continue;
            }
            let dx = (x as f64 + 0.5) - cx_px;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist > max_r {
                continue;
            }
            let d_ring = (dist - radius).abs();
            let ring = (1.0 - (d_ring - ring_w * 0.35).max(0.0) / (ring_w * 0.85 + 0.9))
                .clamp(0.0, 1.0);
            let halo = (1.0 - d_ring / (ring_w * 2.8)).clamp(0.0, 1.0) * 0.32;
            let fill = if dist < radius {
                (1.0 - dist / radius.max(1.0)) * 0.24
            } else {
                0.0
            };
            let alpha = (ring * 0.95 + halo + fill).min(1.0) * fade * (m_a as f64 / 255.0);
            if alpha <= 0.004 {
                continue;
            }
            let inv = 1.0 - alpha;
            let idx = out_row + x * 3;
            out_buf[idx] = (out_buf[idx] as f64 * inv + color.0 * alpha) as u8;
            out_buf[idx + 1] = (out_buf[idx + 1] as f64 * inv + color.1 * alpha) as u8;
            out_buf[idx + 2] = (out_buf[idx + 2] as f64 * inv + color.2 * alpha) as u8;
        }
    }
}

/// Blit sprite con trỏ 128x128 với vị trí và tỉ lệ sub-pixel (bilinear) lên `out_buf` (RGB24).
#[allow(clippy::too_many_arguments)]
fn draw_cursor_subpixel(
    out_buf: &mut [u8],
    cw: usize,
    ch: usize,
    sprite: &[u8],
    sprite_size: usize,
    tip_x: f64,
    tip_y: f64,
    draw_px: f64,
    alpha: f64,
) {
    let top_left_x = tip_x - draw_px * 0.125;
    let top_left_y = tip_y - draw_px * 0.078125;
    let x0 = (top_left_x.floor() as isize).max(0) as usize;
    let y0 = (top_left_y.floor() as isize).max(0) as usize;
    let x1 = ((top_left_x + draw_px).ceil() as isize).min(cw as isize) as usize;
    let y1 = ((top_left_y + draw_px).ceil() as isize).min(ch as isize) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let scale_inv = (sprite_size as f64) / draw_px.max(1.0);
    let max_idx = (sprite_size - 1) as f64;

    for y in y0..y1 {
        let sy = ((y as f64 + 0.5) - top_left_y) * scale_inv - 0.5;
        if sy < -0.5 || sy > max_idx + 0.5 {
            continue;
        }
        let sy_c = sy.clamp(0.0, max_idx);
        let sy0 = sy_c.floor() as usize;
        let sy1 = (sy0 + 1).min(sprite_size - 1);
        let fy = sy_c - sy0 as f64;
        let fy0 = 1.0 - fy;
        let out_row = y * cw * 3;

        for x in x0..x1 {
            let sx = ((x as f64 + 0.5) - top_left_x) * scale_inv - 0.5;
            if sx < -0.5 || sx > max_idx + 0.5 {
                continue;
            }
            let sx_c = sx.clamp(0.0, max_idx);
            let sx0 = sx_c.floor() as usize;
            let sx1 = (sx0 + 1).min(sprite_size - 1);
            let fx = sx_c - sx0 as f64;
            let fx0 = 1.0 - fx;

            let i00 = (sy0 * sprite_size + sx0) * 4;
            let i10 = (sy0 * sprite_size + sx1) * 4;
            let i01 = (sy1 * sprite_size + sx0) * 4;
            let i11 = (sy1 * sprite_size + sx1) * 4;

            let w00 = fx0 * fy0;
            let w10 = fx * fy0;
            let w01 = fx0 * fy;
            let w11 = fx * fy;

            let a = (sprite[i00 + 3] as f64 * w00
                + sprite[i10 + 3] as f64 * w10
                + sprite[i01 + 3] as f64 * w01
                + sprite[i11 + 3] as f64 * w11)
                / 255.0
                * alpha;
            if a <= 0.004 {
                continue;
            }

            // Sprite premultiplied: nhân cả RGB với alpha fade như kênh A.
            let r = (sprite[i00] as f64 * w00
                + sprite[i10] as f64 * w10
                + sprite[i01] as f64 * w01
                + sprite[i11] as f64 * w11)
                * alpha;
            let g = (sprite[i00 + 1] as f64 * w00
                + sprite[i10 + 1] as f64 * w10
                + sprite[i01 + 1] as f64 * w01
                + sprite[i11 + 1] as f64 * w11)
                * alpha;
            let b = (sprite[i00 + 2] as f64 * w00
                + sprite[i10 + 2] as f64 * w10
                + sprite[i01 + 2] as f64 * w01
                + sprite[i11 + 2] as f64 * w11)
                * alpha;

            let inv = 1.0 - a;
            let idx = out_row + x * 3;
            // Sprite đã ở dạng premultiplied nên cộng trực tiếp r, g, b không nhân lại a.
            out_buf[idx] = (out_buf[idx] as f64 * inv + r).clamp(0.0, 255.0) as u8;
            out_buf[idx + 1] = (out_buf[idx + 1] as f64 * inv + g).clamp(0.0, 255.0) as u8;
            out_buf[idx + 2] = (out_buf[idx + 2] as f64 * inv + b).clamp(0.0, 255.0) as u8;
        }
    }
}

/// Đọc nhanh `(width, height, duration_secs, avg_fps, tbr)` từ stderr của `ffmpeg -i`.
fn probe_video(ffmpeg: &Path, input_path: &str) -> (u32, u32, f64, f64, f64) {
    let out = crate::hidden_command(ffmpeg)
        .args(["-hide_banner", "-i", input_path])
        .output();
    let mut w = 1280u32;
    let mut h = 800u32;
    let mut dur = 0.0f64;
    let mut avg_fps = 30.0f64;
    let mut tbr = 30.0f64;

    if let Ok(o) = out {
        let stderr = String::from_utf8_lossy(&o.stderr);
        for line in stderr.lines() {
            if let Some(pos) = line.find("Duration:") {
                let rest = line[pos + 9..].trim();
                let token = rest.split(',').next().unwrap_or("").trim();
                let parts: Vec<&str> = token.split(':').collect();
                if parts.len() == 3 {
                    let hh = parts[0].parse::<f64>().unwrap_or(0.0);
                    let mm = parts[1].parse::<f64>().unwrap_or(0.0);
                    let ss = parts[2].parse::<f64>().unwrap_or(0.0);
                    dur = hh * 3600.0 + mm * 60.0 + ss;
                }
            }
            if line.contains("Video:") {
                for seg in line.split(',') {
                    let seg_t = seg.trim();
                    if let Some(num) = seg_t.strip_suffix(" fps") {
                        if let Ok(v) = num.trim().parse::<f64>() {
                            avg_fps = v;
                        }
                    } else if let Some(num) = seg_t.strip_suffix(" tbr") {
                        if let Ok(v) = num.trim().parse::<f64>() {
                            tbr = v;
                        }
                    }
                    for part in seg_t.split(' ') {
                        if let Some((a, b)) = part.split_once('x') {
                            if let (Ok(pw), Ok(ph)) = (a.parse::<u32>(), b.parse::<u32>()) {
                                if (160..=8192).contains(&pw) && (120..=8192).contains(&ph) {
                                    w = pw;
                                    h = ph;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    (w, h, dur, avg_fps, tbr)
}

/// Dựng bảng tra ngang (LUT) cho lấy mẫu bilinear 8-bit fixed-point (siêu nhanh, sub-pixel chính xác).
#[derive(Clone, Copy)]
struct SampleX {
    o0: usize,
    o1: usize,
    fx: u32, // 0..=256
}

fn build_x_lut(inner_w: usize, dec_w: usize, left: f64, view_w: f64) -> Vec<SampleX> {
    let mut lut = Vec::with_capacity(inner_w);
    let inv_iw = 1.0 / (inner_w as f64);
    let max_x = (dec_w - 1) as f64;
    let dec_wf = dec_w as f64;
    for ox in 0..inner_w {
        let u = (ox as f64 + 0.5) * inv_iw;
        let sx = ((left + u * view_w) * dec_wf - 0.5).clamp(0.0, max_x);
        let sx0 = sx.floor() as usize;
        let sx1 = (sx0 + 1).min(dec_w - 1);
        let fx = ((sx - sx0 as f64) * 256.0).round() as u32;
        lut.push(SampleX {
            o0: sx0 * 3,
            o1: sx1 * 3,
            fx: fx.min(256),
        });
    }
    lut
}

/// Render khung hình `out_buf` (RGB24) đa luồng với bilinear sub-pixel + mặt nạ bo góc.
#[allow(clippy::too_many_arguments)]
fn render_screen_parallel(
    src_rgb: &[u8],
    dec_w: usize,
    dec_h: usize,
    bg_rgb: &[u8],
    mask: &[u8],
    out_buf: &mut [u8],
    cw: usize,
    pad_x: usize,
    pad_y: usize,
    inner_w: usize,
    inner_h: usize,
    cam: &CameraState,
    n_threads: usize,
) {
    out_buf.copy_from_slice(bg_rgb);
    let x_lut = build_x_lut(inner_w, dec_w, cam.left, cam.view_w);
    let src_stride = dec_w * 3;
    let out_stride = cw * 3;
    let inv_ih = 1.0 / (inner_h as f64);
    let max_y = (dec_h - 1) as f64;
    let dec_hf = dec_h as f64;

    let rows_per_chunk = (inner_h + n_threads - 1) / n_threads;
    let active_start = pad_y * out_stride;
    let active_len = inner_h * out_stride;
    let active_slice = &mut out_buf[active_start..active_start + active_len];

    std::thread::scope(|scope| {
        for (chunk_idx, out_chunk) in active_slice
            .chunks_mut(rows_per_chunk * out_stride)
            .enumerate()
        {
            let y_start = chunk_idx * rows_per_chunk;
            let y_count = out_chunk.len() / out_stride;
            let x_lut_ref = &x_lut;
            let left_top = cam.top;
            let view_w = cam.view_w;

            scope.spawn(move || {
                for local_y in 0..y_count {
                    let oy = y_start + local_y;
                    let v = (oy as f64 + 0.5) * inv_ih;
                    let sy = ((left_top + v * view_w) * dec_hf - 0.5).clamp(0.0, max_y);
                    let sy0 = sy.floor() as usize;
                    let sy1 = (sy0 + 1).min(dec_h - 1);
                    let fy = (((sy - sy0 as f64) * 256.0).round() as u32).min(256);
                    let fy0 = 256 - fy;

                    let row0 = &src_rgb[sy0 * src_stride..(sy0 + 1) * src_stride];
                    let row1 = &src_rgb[sy1 * src_stride..(sy1 + 1) * src_stride];
                    let mask_row = &mask[oy * inner_w..(oy + 1) * inner_w];
                    let dst_row = &mut out_chunk
                        [local_y * out_stride + pad_x * 3..local_y * out_stride + (pad_x + inner_w) * 3];

                    for ox in 0..inner_w {
                        let m = mask_row[ox] as u32;
                        if m == 0 {
                            continue;
                        }
                        let s = x_lut_ref[ox];
                        let fx = s.fx;
                        let fx0 = 256 - fx;
                        let w00 = fx0 * fy0;
                        let w10 = fx * fy0;
                        let w01 = fx0 * fy;
                        let w11 = fx * fy;

                        let r = (row0[s.o0] as u32 * w00
                            + row0[s.o1] as u32 * w10
                            + row1[s.o0] as u32 * w01
                            + row1[s.o1] as u32 * w11
                            + 32768)
                            >> 16;
                        let g = (row0[s.o0 + 1] as u32 * w00
                            + row0[s.o1 + 1] as u32 * w10
                            + row1[s.o0 + 1] as u32 * w01
                            + row1[s.o1 + 1] as u32 * w11
                            + 32768)
                            >> 16;
                        let b = (row0[s.o0 + 2] as u32 * w00
                            + row0[s.o1 + 2] as u32 * w10
                            + row1[s.o0 + 2] as u32 * w01
                            + row1[s.o1 + 2] as u32 * w11
                            + 32768)
                            >> 16;

                        let di = ox * 3;
                        if m == 255 {
                            dst_row[di] = r as u8;
                            dst_row[di + 1] = g as u8;
                            dst_row[di + 2] = b as u8;
                        } else {
                            let inv_m = 255 - m;
                            dst_row[di] = ((r * m + dst_row[di] as u32 * inv_m + 127) / 255) as u8;
                            dst_row[di + 1] =
                                ((g * m + dst_row[di + 1] as u32 * inv_m + 127) / 255) as u8;
                            dst_row[di + 2] =
                                ((b * m + dst_row[di + 2] as u32 * inv_m + 127) / 255) as u8;
                        }
                    }
                }
            });
        }
    });
}

/// Tính kích thước canvas và khung màn hình bên trong sao cho:
/// - Không bao giờ méo hình (giữ đúng tỉ lệ `src_w / src_h`).
/// - Nền gradient lấp đầy canvas theo tỉ lệ chọn (`Gốc`, `16:9`, `9:16`, `1:1`).
/// - Mọi kích thước đều chẵn (tương thích `yuv420p` / H.264).
/// - Với GIF: giới hạn độ phân giải hợp lý để dung lượng nhỏ mà chữ vẫn sắc nét.
pub fn compute_layout(
    src_w: u32,
    src_h: u32,
    padding_pct: f64,
    aspect_ratio: AspectRatio,
    format: ExportFormat,
    resolution: &str,
) -> (usize, usize, usize, usize, usize, usize) {
    let is_gif = format == ExportFormat::Gif;
    let pad_ratio = padding_pct.clamp(0.0, 12.0) / 100.0;
    let src_ar = (src_w as f64) / (src_h.max(1) as f64);
    // Cạnh đích theo lựa chọn độ phân giải; GIF kẹp 720 cho nhẹ.
    // "source" = giữ nguyên độ phân giải nguồn, trần cạnh dài 2560.
    let target: f64 = match resolution {
        "720" => 720.0,
        "1440" => 1440.0,
        "source" => 0.0,
        _ => 1080.0,
    };
    let target = if is_gif {
        if target <= 0.0 {
            720.0
        } else {
            target.min(720.0)
        }
    } else {
        target
    };

    match aspect_ratio {
        AspectRatio::Original => {
            // inner = vùng màn hình; canvas = inner + padding hai phía.
            // Độ phân giải cố định là kích thước CANVAS đích (720p/1080p/1440p
            // theo cạnh ngắn), không upscale quá nguồn. "source": inner đúng
            // độ phân giải nguồn (trần 2560 cạnh dài), canvas cộng thêm padding.
            let (inner_w_f, _inner_h_f) = if target <= 0.0 {
                let cap = 2560.0 / (src_w.max(src_h) as f64);
                let scale = cap.min(1.0);
                (src_w as f64 * scale, src_h as f64 * scale)
            } else {
                // Canvas đích: cạnh ngắn = target, cạnh dài theo tỉ lệ nguồn,
                // nhưng không vượt quá canvas nguồn+padding (tránh upscale mờ).
                let (tw, th) = if src_ar >= 1.0 {
                    (target * src_ar, target)
                } else {
                    (target, target / src_ar)
                };
                let max_cw = src_w as f64 * (1.0 + 2.0 * pad_ratio);
                let max_ch = src_h as f64 * (1.0 + 2.0 * pad_ratio);
                let fit = (max_cw / tw).min(max_ch / th).min(1.0);
                let (cw, ch) = (tw * fit, th * fit);
                (
                    cw / (1.0 + 2.0 * pad_ratio),
                    ch / (1.0 + 2.0 * pad_ratio),
                )
            };
            let inner_w = (((inner_w_f.round() as u32) & !1).max(320)) as usize;
            let inner_h = ((((inner_w as f64) / src_ar).round() as u32) & !1).max(180) as usize;
            let pad_x = if pad_ratio > 0.001 {
                (((inner_w as f64) * pad_ratio).round() as usize & !1).max(if is_gif { 8 } else { 12 })
            } else {
                0
            };
            let pad_y = if pad_ratio > 0.001 {
                (((inner_h as f64) * pad_ratio).round() as usize & !1).max(if is_gif { 8 } else { 12 })
            } else {
                0
            };
            let canvas_w = (inner_w + pad_x * 2) & !1;
            let canvas_h = (inner_h + pad_y * 2) & !1;
            (canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h)
        }
        AspectRatio::Ratio16x9 | AspectRatio::Ratio9x16 | AspectRatio::Ratio1x1 => {
            let t = if target <= 0.0 { 1080.0 } else { target };
            let (canvas_w, canvas_h): (usize, usize) = match aspect_ratio {
                AspectRatio::Ratio16x9 => ((t * 16.0 / 9.0).round() as usize & !1, t as usize),
                AspectRatio::Ratio9x16 => (t as usize, (t * 16.0 / 9.0).round() as usize & !1),
                _ => (t as usize, t as usize),
            };
            let margin_x = ((canvas_w as f64) * pad_ratio).round() as usize;
            let margin_y = ((canvas_h as f64) * pad_ratio).round() as usize;
            let avail_w = canvas_w.saturating_sub(margin_x * 2).max(160) as f64;
            let avail_h = canvas_h.saturating_sub(margin_y * 2).max(160) as f64;
            let (fit_w, fit_h) = if avail_w / avail_h > src_ar {
                (avail_h * src_ar, avail_h)
            } else {
                (avail_w, avail_w / src_ar)
            };
            let inner_w = ((fit_w.round() as usize) & !1).clamp(160, canvas_w);
            let inner_h = ((fit_h.round() as usize) & !1).clamp(120, canvas_h);
            let pad_x = (canvas_w - inner_w) / 2;
            let pad_y = (canvas_h - inner_h) / 2;
            (canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h)
        }
    }
}

/// Chữ chèn đã render sẵn: lớp RGBA trong suốt (chữ đậm, premultiplied) chỉ
/// cắt gọn theo hộp bao `bbox` (tiết kiệm RAM, không giữ toàn canvas).
/// Compositor vẽ nền pill bo góc khớp preview CSS — thay drawtext `box=1`.
struct TextPill {
    start: f64,
    end: f64,
    /// Dữ liệu RGBA cắt đúng theo `bbox`, kích thước `(x1 - x0 + 1) * (y1 - y0 + 1) * 4`.
    rgba: Vec<u8>,
    bbox: (usize, usize, usize, usize), // x0, y0, x1, y1 (bao gồm)
    font_px: f64,
    bg_enabled: bool,
    bg_rgb: (f64, f64, f64),
    bg_radius_em: f64,
    bg_alpha: f64,
    pad_x_em: f64,
}

/// Escape đường dẫn cho tham số `textfile='...'` của FFmpeg drawtext filtergraph:
/// chuyển `\` -> `/`, escape `:` thành `\:` và thoát dấu nháy đơn `'` kiểu `'\''`
/// để tài khoản OS chứa dấu nháy đơn (vd `C:\Users\O'Brien\...`) không làm lỗi cú pháp.
pub fn escape_drawtext_path(p: &Path) -> String {
    p.to_string_lossy()
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "'\\''")
}

fn render_text_pills(
    ffmpeg: &Path,
    work_dir: &Path,
    out_stamp: u128,
    overlays: &[TextOverlay],
    canvas_w: usize,
    canvas_h: usize,
) -> Result<Vec<TextPill>, String> {
    // Font thật theo đậm/nghiêng (không giả lập): [thường, nghiêng, đậm, đậm nghiêng].
    // Arial/DejaVu không có glyph Hangul/CJK/Thai... nên chữ Hàn/Trung/Nhật xuất ra
    // thành ô vuông — phát hiện script trong text và chọn font hệ thống có glyph.
    #[cfg(target_os = "windows")]
    let font_sets: &[(&str, [&str; 4])] = &[
        ("hangul", ["C\\:/Windows/Fonts/malgun.ttf", "C\\:/Windows/Fonts/malgun.ttf", "C\\:/Windows/Fonts/malgunbd.ttf", "C\\:/Windows/Fonts/malgunbd.ttf"]),
        ("kana", ["C\\:/Windows/Fonts/YuGothR.ttc", "C\\:/Windows/Fonts/YuGothR.ttc", "C\\:/Windows/Fonts/YuGothB.ttc", "C\\:/Windows/Fonts/YuGothB.ttc"]),
        ("han", ["C\\:/Windows/Fonts/msyh.ttc", "C\\:/Windows/Fonts/msyh.ttc", "C\\:/Windows/Fonts/msyhbd.ttc", "C\\:/Windows/Fonts/msyhbd.ttc"]),
        ("thai", ["C\\:/Windows/Fonts/leelawui.ttf", "C\\:/Windows/Fonts/leelawui.ttf", "C\\:/Windows/Fonts/leeluib.ttf", "C\\:/Windows/Fonts/leeluib.ttf"]),
        ("latin", ["C\\:/Windows/Fonts/arial.ttf", "C\\:/Windows/Fonts/ariali.ttf", "C\\:/Windows/Fonts/arialbd.ttf", "C\\:/Windows/Fonts/arialbi.ttf"]),
    ];
    #[cfg(target_os = "macos")]
    let font_sets: &[(&str, [&str; 4])] = &[
        ("hangul", ["/System/Library/Fonts/AppleSDGothicNeo.ttc"; 4]),
        ("kana", ["/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc", "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc", "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc"]),
        ("han", ["/System/Library/Fonts/PingFang.ttc"; 4]),
        ("thai", ["/System/Library/Fonts/Supplemental/Thonburi.ttc"; 4]),
        ("latin", ["/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial Italic.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf"]),
    ];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let font_sets: &[(&str, [&str; 4])] = &[
        ("hangul", ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"]),
        ("kana", ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"]),
        ("han", ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"]),
        ("thai", ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"; 4]),
        ("latin", ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf"]),
    ];
    fn script_of(text: &str) -> &'static str {
        for ch in text.chars() {
            let c = ch as u32;
            match c {
                0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F => return "hangul",
                0x3040..=0x30FF | 0x31F0..=0x31FF => return "kana",
                0x4E00..=0x9FFF | 0x3400..=0x4DBF => return "han",
                0x0E00..=0x0E7F => return "thai",
                _ => {}
            }
        }
        "latin"
    }
    let pick_font = |text: &str, bold: bool, italic: bool| -> &str {
        let idx = (bold as usize) * 2 + (italic as usize);
        let script = script_of(text);
        // Ưu tiên bộ font đúng script; thiếu file thì rơi xuống latin.
        for (name, fonts) in font_sets.iter().filter(|(n, _)| *n == script || *n == "latin") {
            let _ = name;
            for cand in [fonts[idx], fonts[2], fonts[0]] {
                if Path::new(&cand.replace("\\:", ":")).exists() {
                    return cand;
                }
            }
        }
        font_sets[font_sets.len() - 1].1[0]
    };

    use std::collections::HashMap;
    let mut glyph_cache: HashMap<(String, u64, String, bool, bool, u64, u64), Option<(Vec<u8>, (usize, usize, usize, usize))>> =
        HashMap::new();
    let temp_dir = if work_dir.to_string_lossy().contains('\'') {
        std::env::temp_dir()
    } else {
        work_dir.to_path_buf()
    };
    let mut pills = Vec::new();
    for (i, o) in overlays
        .iter()
        .filter(|o| !o.text.trim().is_empty() && o.end > o.start)
        .enumerate()
    {
        // Cỡ chữ khớp preview: size/12.8 cqw của chiều ngang canvas.
        let fs = (o.size.clamp(12.0, 96.0) * (canvas_w as f64 / 1280.0))
            .round()
            .max(10.0);
        let ox = o.x.clamp(0.0, 1.0);
        let oy = o.y.clamp(0.0, 1.0);
        let cache_key = (
            o.text.clone(),
            fs.to_bits(),
            o.color.clone(),
            o.bold,
            o.italic,
            ox.to_bits(),
            oy.to_bits(),
        );
        let rendered = if let Some(cached) = glyph_cache.get(&cache_key) {
            cached.clone()
        } else {
            let tf = temp_dir.join(format!("ssr-overlay-{out_stamp}-{i}.txt"));
            std::fs::write(&tf, o.text.replace('\n', " ")).map_err(|e| e.to_string())?;
            let tf_esc = escape_drawtext_path(&tf);
            let (r, g, b) = parse_hex_color(&o.color);
            let fontfile = pick_font(&o.text, o.bold, o.italic);
            let drawtext = format!(
                "drawtext=fontfile='{fontfile}':textfile='{tf_esc}':expansion=none:fontsize={fs:.0}:fontcolor=0x{r:02x}{g:02x}{b:02x}:x=(w-text_w)*{ox:.4}:y=(h-text_h)*{oy:.4},format=rgba",
                r = r as u32,
                g = g as u32,
                b = b as u32
            );
            let output = crate::hidden_command(ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color=c=black@0.0:s={canvas_w}x{canvas_h},format=rgba"),
                    "-vf",
                    &drawtext,
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "pipe:1",
                ])
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Không render được chữ chèn: {e}"))?;
            let _ = std::fs::remove_file(&tf);
            if !output.status.success() || output.stdout.len() != canvas_w * canvas_h * 4 {
                return Err(format!(
                    "Không render được chữ chèn \"{}\": {}",
                    o.text,
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            let full_rgba = output.stdout;
            let (mut x0, mut y0, mut x1, mut y1) = (canvas_w, canvas_h, 0usize, 0usize);
            let mut found = false;
            for y in 0..canvas_h {
                for x in 0..canvas_w {
                    if full_rgba[(y * canvas_w + x) * 4 + 3] > 8 {
                        found = true;
                        x0 = x0.min(x);
                        y0 = y0.min(y);
                        x1 = x1.max(x);
                        y1 = y1.max(y);
                    }
                }
            }
            let entry = if found {
                let bw = x1 - x0 + 1;
                let bh = y1 - y0 + 1;
                let mut cropped = vec![0u8; bw * bh * 4];
                for y in y0..=y1 {
                    let s = (y * canvas_w + x0) * 4;
                    let d = (y - y0) * bw * 4;
                    cropped[d..d + bw * 4].copy_from_slice(&full_rgba[s..s + bw * 4]);
                }
                Some((cropped, (x0, y0, x1, y1)))
            } else {
                None
            };
            glyph_cache.insert(cache_key, entry.clone());
            entry
        };
        if let Some((rgba, bbox)) = rendered {
            pills.push(TextPill {
                start: o.start,
                end: o.end,
                rgba,
                bbox,
                font_px: fs,
                bg_enabled: o.bg_enabled,
                bg_rgb: parse_hex_color(&o.bg_color),
                bg_radius_em: o.bg_radius.clamp(0.0, 1.0),
                bg_alpha: o.bg_alpha.clamp(0.0, 1.0),
                pad_x_em: o.pad_x_em.clamp(0.0, 2.0),
            });
        }
    }
    Ok(pills)
}

/// Vẽ nền pill bo góc (SDF + khử răng cưa) rồi phủ lớp chữ premultiplied.
fn draw_text_pill(out: &mut [u8], canvas_w: usize, canvas_h: usize, pill: &TextPill) {
    let (bx0, by0, bx1, by1) = pill.bbox;
    let bw = bx1 - bx0 + 1;
    let fs = pill.font_px;
    // Padding khớp CSS preview; dọc cộng thêm nửa phần line-height 1.25 thừa.
    let pad_x = pill.pad_x_em * fs;
    let pad_y = 0.305 * fs;
    let radius = pill.bg_radius_em * fs;
    let rx0 = bx0 as f64 - pad_x;
    let ry0 = by0 as f64 - pad_y;
    let rx1 = bx1 as f64 + 1.0 + pad_x;
    let ry1 = by1 as f64 + 1.0 + pad_y;
    let cx = (rx0 + rx1) / 2.0;
    let cy = (ry0 + ry1) / 2.0;
    let hx = (rx1 - rx0) / 2.0;
    let hy = (ry1 - ry0) / 2.0;
    let x_lo = (rx0.floor() as i64).max(0) as usize;
    let y_lo = (ry0.floor() as i64).max(0) as usize;
    let x_hi = ((rx1.ceil() as i64).max(0) as usize).min(canvas_w);
    let y_hi = ((ry1.ceil() as i64).max(0) as usize).min(canvas_h);
    if pill.bg_enabled {
        let (br, bgc, bb) = pill.bg_rgb;
        for y in y_lo..y_hi {
            for x in x_lo..x_hi {
                let qx = (x as f64 + 0.5 - cx).abs() - (hx - radius);
                let qy = (y as f64 + 0.5 - cy).abs() - (hy - radius);
                let sdf = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt()
                    + qx.max(qy).min(0.0)
                    - radius;
                let cov = (0.5 - sdf).clamp(0.0, 1.0);
                if cov <= 0.0 {
                    continue;
                }
                let a = pill.bg_alpha * cov;
                let idx = (y * canvas_w + x) * 3;
                out[idx] = (br * a + out[idx] as f64 * (1.0 - a)).round() as u8;
                out[idx + 1] = (bgc * a + out[idx + 1] as f64 * (1.0 - a)).round() as u8;
                out[idx + 2] = (bb * a + out[idx + 2] as f64 * (1.0 - a)).round() as u8;
            }
        }
    }
    // Lớp chữ premultiplied (đọc theo tọa độ cục bộ trong bbox): dst = src_rgb + dst * (1 - alpha).
    for y in by0..=by1.min(canvas_h - 1) {
        let ly = y - by0;
        for x in bx0..=bx1.min(canvas_w - 1) {
            let lx = x - bx0;
            let s = (ly * bw + lx) * 4;
            let a = pill.rgba[s + 3] as f64 / 255.0;
            if a <= 0.0 {
                continue;
            }
            let d = (y * canvas_w + x) * 3;
            for c in 0..3 {
                out[d + c] =
                    (pill.rgba[s + c] as f64 + out[d + c] as f64 * (1.0 - a)).round() as u8;
            }
        }
    }
}

/// Trạng thái chạy của một media overlay trong lúc xuất.
/// Ảnh: giải mã một lần thành RGBA đúng kích thước đích rồi cache.
/// Video: decoder FFmpeg riêng, chỉ spawn khi overlay bắt đầu hiện (không đọc
/// frame nào trước `start`), đọc tuần tự 1 frame / frame xuất qua luồng đọc
/// riêng để hủy xuất + watchdog áp dụng được ở mọi điểm chờ.
struct MediaOverlayRuntime {
    overlay: MediaOverlay,
    rect: MediaOverlayRect,
    mask: Vec<u8>,
    is_video: bool,
    image_rgba: Option<Vec<u8>>,
    child: Option<Child>,
    rx: Option<mpsc::Receiver<Result<Vec<u8>, String>>>,
    reader: Option<std::thread::JoinHandle<()>>,
    stderr_thread: Option<std::thread::JoinHandle<String>>,
    frame: Option<Vec<u8>>,
    started: bool,
    eof: bool,
    /// Mốc thời gian BẢN XUẤT của lần lấy frame gần nhất (phát hiện nhảy cóc).
    last_fetch_out: Option<f64>,
}

impl MediaOverlayRuntime {
    /// Giết decoder video (nếu có) và thu hồi các luồng đọc. Gọi ở mọi đường
    /// kết thúc xuất (xong/hủy/lỗi) để không rò tiến trình FFmpeg.
    fn shutdown(&mut self) {
        // Bỏ receiver trước: luồng đọc đang chặn ở send sẽ thoát ngay.
        drop(self.rx.take());
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(r) = self.reader.take() {
            let _ = r.join();
        }
        if let Some(s) = self.stderr_thread.take() {
            let _ = s.join();
        }
    }

    fn label(&self) -> String {
        if self.overlay.name.trim().is_empty() {
            self.overlay.path.clone()
        } else {
            format!("{} ({})", self.overlay.name, self.overlay.path)
        }
    }
}

/// Kiểm tra file + giải mã sẵn ảnh; video chỉ kiểm tra tồn tại (decoder spawn
/// lười khi tới `start`). File thiếu/hỏng -> lỗi nêu rõ tên file, không treo.
fn prepare_media_overlays(
    ffmpeg: &Path,
    overlays: &[MediaOverlay],
    canvas_w: usize,
    canvas_h: usize,
) -> Result<Vec<MediaOverlayRuntime>, String> {
    // Cảnh báo nếu >3 video overlay chồng nhau cùng lúc (vẫn xuất tiếp).
    let mut marks: Vec<(f64, i64)> = Vec::new();
    for o in overlays
        .iter()
        .filter(|o| media_overlay_is_video(o) && o.end > o.start)
    {
        marks.push((o.start, 1));
        marks.push((o.end, -1));
    }
    marks.sort_by(|a, b| a.0.total_cmp(&b.0).then(b.1.cmp(&a.1)));
    let (mut cur, mut peak) = (0i64, 0i64);
    for (_, d) in &marks {
        cur += d;
        peak = peak.max(cur);
    }
    if peak > 3 {
        eprintln!(
            "[export] Cảnh báo: {peak} video chèn chồng nhau cùng lúc (>3) — xuất có thể chậm."
        );
    }

    let mut out = Vec::new();
    for o in overlays {
        if o.end <= o.start || o.w <= 0.0 || o.h <= 0.0 || o.path.trim().is_empty() {
            continue;
        }
        if !Path::new(&o.path).exists() {
            let name = if o.name.trim().is_empty() {
                o.path.clone()
            } else {
                format!("{} ({})", o.name, o.path)
            };
            return Err(format!("Không thấy file media chèn: {name}"));
        }
        let rect = media_overlay_rect(o, canvas_w, canvas_h);
        let mask = build_rounded_mask(rect.w, rect.h, rect.radius_px);
        let is_video = media_overlay_is_video(o);
        let image_rgba = if is_video {
            None
        } else {
            // Ảnh (kể cả GIF/WebP động: lấy frame đầu) -> RGBA đúng cỡ đích.
            let vf = format!("scale={}:{}:flags=bilinear,format=rgba", rect.w, rect.h);
            let output = crate::hidden_command(ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    &o.path,
                    "-frames:v",
                    "1",
                    "-vf",
                    &vf,
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "pipe:1",
                ])
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Không đọc được ảnh chèn {}: {e}", o.path))?;
            if !output.status.success() || output.stdout.len() != rect.w * rect.h * 4 {
                return Err(format!(
                    "Không đọc được ảnh chèn {}: {}",
                    o.path,
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            Some(output.stdout)
        };
        out.push(MediaOverlayRuntime {
            overlay: o.clone(),
            rect,
            mask,
            is_video,
            image_rgba,
            child: None,
            rx: None,
            reader: None,
            stderr_thread: None,
            frame: None,
            started: false,
            eof: false,
            last_fetch_out: None,
        });
    }
    Ok(out)
}

/// Spawn decoder cho một video overlay. Nội dung chèn chạy theo thời gian
/// BẢN XUẤT (không tua nhanh theo tốc độ đoạn): seek tới
/// `trim_start + (out_t - window_out_start)`, `-t` chặn phần cửa sổ còn lại
/// tính theo thời gian xuất. `loop` dùng `-stream_loop -1`.
fn spawn_media_video_decoder(
    rt: &mut MediaOverlayRuntime,
    ffmpeg: &Path,
    out_t: f64,
    window_out_start: f64,
    window_out_end: f64,
    export_fps: u32,
) -> Result<(), String> {
    let o = &rt.overlay;
    let seek = o.trim_start.max(0.0) + (out_t - window_out_start).max(0.0);
    let remain = (window_out_end - out_t).max(0.1) + 0.5;
    let vf = format!(
        "fps={export_fps},scale={}:{}:flags=bilinear,format=rgba",
        rt.rect.w, rt.rect.h
    );
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if o.loop_ {
        args.push("-stream_loop".into());
        args.push("-1".into());
    }
    if seek > 0.001 {
        args.push("-ss".into());
        args.push(format!("{seek:.4}"));
    }
    args.extend([
        "-i".into(),
        o.path.clone(),
        "-an".into(),
        "-t".into(),
        format!("{remain:.4}"),
        "-vf".into(),
        vf,
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "pipe:1".into(),
    ]);
    let mut child = crate::hidden_command(ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Không chạy được FFmpeg cho video chèn {}: {e}", rt.label()))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("Không mở được stdout video chèn {}", rt.label()))?;
    let stderr = child.stderr.take();
    rt.stderr_thread = Some(std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut e) = stderr {
            let _ = e.read_to_string(&mut s);
        }
        s
    }));
    let frame_bytes = rt.rect.w * rt.rect.h * 4;
    let (tx, rx) = mpsc::sync_channel::<Result<Vec<u8>, String>>(2);
    rt.reader = Some(std::thread::spawn(move || loop {
        let mut buf = vec![0u8; frame_bytes];
        match read_exact_or_eof(&mut stdout, &mut buf) {
            Ok(true) => {
                if tx.send(Ok(buf)).is_err() {
                    break;
                }
            }
            Ok(false) => break,
            Err(e) => {
                let _ = tx.send(Err(e));
                break;
            }
        }
    }));
    rt.child = Some(child);
    rt.rx = Some(rx);
    rt.started = true;
    Ok(())
}

/// Lấy frame hiện tại của overlay đang hiện. Trả `Ok(false)` khi video nguồn
/// đã hết (không loop) — overlay ẩn đi thay vì đóng băng frame cuối.
/// Chờ frame có kiểm tra hủy + watchdog 30s như decoder chính.
fn media_overlay_fetch_frame(
    rt: &mut MediaOverlayRuntime,
    ffmpeg: &Path,
    out_t: f64,
    window_out_start: f64,
    window_out_end: f64,
    export_fps: u32,
    last_progress: Instant,
) -> Result<bool, String> {
    if !rt.is_video {
        return Ok(rt.image_rgba.is_some());
    }
    if rt.eof {
        return Ok(false);
    }
    if !rt.started {
        spawn_media_video_decoder(rt, ffmpeg, out_t, window_out_start, window_out_end, export_fps)?;
    }
    // Decoder cho 1 frame / frame xuất và nội dung chèn chạy theo thời gian
    // xuất, nên cắt/tốc độ KHÔNG gây nhảy cóc (thời gian xuất liên tục).
    // Chỉ bỏ frame khi thời gian xuất nhảy cóc thật (vd overlay ẩn rồi hiện lại).
    let mut skip_frames: u64 = 0;
    if let Some(prev_out) = rt.last_fetch_out {
        let jump = out_t - prev_out;
        let step = 1.0 / export_fps.max(1) as f64;
        if jump > step * 1.5 {
            skip_frames = ((jump / step).round() as u64).saturating_sub(1);
        }
    }
    rt.last_fetch_out = Some(out_t);
    let rx = match rt.rx.as_ref() {
        Some(rx) => rx,
        None => return Ok(false),
    };
    loop {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Ok(buf)) => {
                if skip_frames > 0 {
                    skip_frames -= 1;
                    continue;
                }
                rt.frame = Some(buf);
                return Ok(true);
            }
            Ok(Err(e)) => {
                return Err(format!("Đọc video chèn {} lỗi: {e}", rt.label()));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                rt.eof = true;
                rt.frame = None;
                // Hết stream: nếu decoder chết vì lỗi (file hỏng) thì báo rõ,
                // còn hết nguồn bình thường thì chỉ ẩn overlay.
                let failed = match rt.child.as_mut() {
                    Some(child) => match child.try_wait() {
                        Ok(Some(st)) => !st.success(),
                        _ => false,
                    },
                    None => false,
                };
                if failed {
                    let err = rt
                        .stderr_thread
                        .take()
                        .map(|h| h.join().unwrap_or_default())
                        .unwrap_or_default();
                    return Err(format!(
                        "Không đọc được video chèn {}: {}",
                        rt.label(),
                        err.trim()
                    ));
                }
                return Ok(false);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if export_cancelled() {
                    return Err("Đã hủy xuất video.".into());
                }
                if last_progress.elapsed() > Duration::from_secs(30) {
                    return Err(format!(
                        "Xuất video bị treo quá 30 giây không tiến triển (video chèn {} không trả frame) nên đã dừng để tránh kẹt cứng.",
                        rt.label()
                    ));
                }
            }
        }
    }
}

/// Vẽ một media overlay lên `out` (RGB24): bóng đổ rẻ (2 lớp mặt nạ bo góc
/// lệch dần, alpha thấp) rồi alpha-blend RGBA với mặt nạ bo góc + opacity.
fn draw_media_overlay(out: &mut [u8], canvas_w: usize, canvas_h: usize, rt: &MediaOverlayRuntime) {
    let rgba: &[u8] = if rt.is_video {
        match rt.frame.as_deref() {
            Some(f) => f,
            None => return,
        }
    } else {
        match rt.image_rgba.as_deref() {
            Some(f) => f,
            None => return,
        }
    };
    let opacity = rt.overlay.opacity.clamp(0.0, 1.0);
    if opacity <= 0.0 {
        return;
    }
    let (rx, ry, rw, rh) = (rt.rect.x, rt.rect.y, rt.rect.w, rt.rect.h);

    if rt.overlay.shadow {
        let off = ((6.0 * canvas_w as f64 / 1280.0).round() as i64).max(1);
        // Hai lớp: lệch xa mờ nhạt + lệch gần đậm hơn (tổng alpha ~0.3).
        for (mult, alpha_u) in [(2i64, 26u32), (1i64, 56u32)] {
            let dx = off * mult;
            let dy = off * mult;
            let a_max = (alpha_u as f64 * opacity).round() as u32;
            if a_max == 0 {
                continue;
            }
            for sy in 0..rh {
                let oy = ry + sy as i64 + dy;
                if oy < 0 || oy >= canvas_h as i64 {
                    continue;
                }
                let mask_row = sy * rw;
                let out_row = oy as usize * canvas_w * 3;
                for sx in 0..rw {
                    let m = rt.mask[mask_row + sx] as u32;
                    if m == 0 {
                        continue;
                    }
                    let ox = rx + sx as i64 + dx;
                    if ox < 0 || ox >= canvas_w as i64 {
                        continue;
                    }
                    let a = (m * a_max + 127) / 255;
                    if a == 0 {
                        continue;
                    }
                    let inv = 255 - a;
                    let idx = out_row + ox as usize * 3;
                    out[idx] = ((out[idx] as u32 * inv + 127) / 255) as u8;
                    out[idx + 1] = ((out[idx + 1] as u32 * inv + 127) / 255) as u8;
                    out[idx + 2] = ((out[idx + 2] as u32 * inv + 127) / 255) as u8;
                }
            }
        }
    }

    let opacity_u = (opacity * 255.0).round() as u32;
    for sy in 0..rh {
        let oy = ry + sy as i64;
        if oy < 0 || oy >= canvas_h as i64 {
            continue;
        }
        let mask_row = sy * rw;
        let src_row = sy * rw * 4;
        let out_row = oy as usize * canvas_w * 3;
        for sx in 0..rw {
            let m = rt.mask[mask_row + sx] as u32;
            if m == 0 {
                continue;
            }
            let ox = rx + sx as i64;
            if ox < 0 || ox >= canvas_w as i64 {
                continue;
            }
            let s = src_row + sx * 4;
            let a = (rgba[s + 3] as u32 * m * opacity_u + 32512) / 65025;
            if a == 0 {
                continue;
            }
            let inv = 255 - a;
            let idx = out_row + ox as usize * 3;
            out[idx] = ((rgba[s] as u32 * a + out[idx] as u32 * inv + 127) / 255) as u8;
            out[idx + 1] =
                ((rgba[s + 1] as u32 * a + out[idx + 1] as u32 * inv + 127) / 255) as u8;
            out[idx + 2] =
                ((rgba[s + 2] as u32 * a + out[idx + 2] as u32 * inv + 127) / 255) as u8;
        }
    }
}

/// File có stream audio không (đọc stderr `ffmpeg -i` như `probe_video`).
fn probe_has_audio(ffmpeg: &Path, input_path: &str) -> bool {
    match crate::hidden_command(ffmpeg)
        .args(["-hide_banner", "-i", input_path])
        .output()
    {
        Ok(o) => String::from_utf8_lossy(&o.stderr)
            .lines()
            .any(|l| l.contains("Audio:")),
        Err(_) => false,
    }
}

/// Vẽ vùng mờ lên frame đã composite: vùng ở tọa độ màn hình nguồn, đổi qua
/// camera (scale + tâm hiệu dụng) sang pixel canvas rồi blur/pixelate tại chỗ,
/// kẹp trong khung màn hình (pad..pad+inner) và cắt theo mặt nạ bo góc `mask`
/// để không bao giờ lem ra ngoài 4 góc bo tròn lên nền gradient/ảnh.
#[allow(clippy::too_many_arguments)]
fn draw_blur_region(
    out: &mut [u8],
    canvas_w: usize,
    canvas_h: usize,
    pad_x: usize,
    pad_y: usize,
    inner_w: usize,
    inner_h: usize,
    mask: &[u8],
    cam: &CameraState,
    region: &BlurRegion,
) {
    let fx0 = 0.5 + (region.x - cam.cx_eff) * cam.scale;
    let fy0 = 0.5 + (region.y - cam.cy_eff) * cam.scale;
    let fx1 = 0.5 + (region.x + region.w - cam.cx_eff) * cam.scale;
    let fy1 = 0.5 + (region.y + region.h - cam.cy_eff) * cam.scale;
    let x0 = ((pad_x as f64 + fx0 * inner_w as f64).floor() as i64).clamp(pad_x as i64, (pad_x + inner_w) as i64) as usize;
    let y0 = ((pad_y as f64 + fy0 * inner_h as f64).floor() as i64).clamp(pad_y as i64, (pad_y + inner_h) as i64) as usize;
    let x1 = ((pad_x as f64 + fx1 * inner_w as f64).ceil() as i64).clamp(pad_x as i64, (pad_x + inner_w) as i64) as usize;
    let y1 = ((pad_y as f64 + fy1 * inner_h as f64).ceil() as i64).clamp(pad_y as i64, (pad_y + inner_h) as i64) as usize;
    if x1 <= x0 || y1 <= y0 || x1 > canvas_w || y1 > canvas_h {
        return;
    }
    let (rw, rh) = (x1 - x0, y1 - y0);
    let strength = region.strength.clamp(1.0, 40.0) * (canvas_w as f64 / 1280.0).max(0.35);
    let mask_at = |ly: usize, lx: usize| -> u8 {
        let my = y0 + ly - pad_y;
        let mx = x0 + lx - pad_x;
        mask.get(my * inner_w + mx).copied().unwrap_or(255)
    };
    // Sao chép vùng ra buffer riêng để blur không tự lem theo chiều quét.
    let mut src = vec![0u8; rw * rh * 3];
    for y in 0..rh {
        let srow = ((y0 + y) * canvas_w + x0) * 3;
        src[y * rw * 3..(y + 1) * rw * 3].copy_from_slice(&out[srow..srow + rw * 3]);
    }
    if region.mode == "pixelate" {
        let block = (strength.round() as usize).clamp(2, 64);
        for by in (0..rh).step_by(block) {
            for bx in (0..rw).step_by(block) {
                let bw = block.min(rw - bx);
                let bh = block.min(rh - by);
                let mut sum = [0u64; 3];
                let mut n = 0u64;
                for y in by..by + bh {
                    for x in bx..bx + bw {
                        if mask_at(y, x) == 0 {
                            continue;
                        }
                        let i = (y * rw + x) * 3;
                        for c in 0..3 { sum[c] += src[i + c] as u64; }
                        n += 1;
                    }
                }
                if n == 0 {
                    continue;
                }
                let avg = [(sum[0] / n) as u8, (sum[1] / n) as u8, (sum[2] / n) as u8];
                for y in by..by + bh {
                    let drow = ((y0 + y) * canvas_w + x0 + bx) * 3;
                    for x in 0..bw {
                        let m = mask_at(y, bx + x);
                        if m == 0 {
                            continue;
                        }
                        let di = drow + x * 3;
                        if m == 255 {
                            out[di..di + 3].copy_from_slice(&avg);
                        } else {
                            let mf = m as f64 / 255.0;
                            for c in 0..3 {
                                out[di + c] = (avg[c] as f64 * mf + out[di + c] as f64 * (1.0 - mf)).round() as u8;
                            }
                        }
                    }
                }
            }
        }
        return;
    }
    // Box blur tách trục (ngang rồi dọc), bán kính = strength.
    let r = (strength.round() as i64).clamp(1, 48);
    let mut tmp = vec![0u8; rw * rh * 3];
    for y in 0..rh {
        for x in 0..rw {
            let mut sum = [0u64; 3];
            let mut n = 0u64;
            for dx in -r..=r {
                let sx = (x as i64 + dx).clamp(0, rw as i64 - 1) as usize;
                let i = (y * rw + sx) * 3;
                for c in 0..3 { sum[c] += src[i + c] as u64; }
                n += 1;
            }
            let d = (y * rw + x) * 3;
            for c in 0..3 { tmp[d + c] = (sum[c] / n) as u8; }
        }
    }
    for y in 0..rh {
        for x in 0..rw {
            let m = mask_at(y, x);
            if m == 0 {
                continue;
            }
            let mut sum = [0u64; 3];
            let mut n = 0u64;
            for dy in -r..=r {
                let sy = (y as i64 + dy).clamp(0, rh as i64 - 1) as usize;
                let i = (sy * rw + x) * 3;
                for c in 0..3 { sum[c] += tmp[i + c] as u64; }
                n += 1;
            }
            let d = ((y0 + y) * canvas_w + x0 + x) * 3;
            if m == 255 {
                for c in 0..3 { out[d + c] = (sum[c] / n) as u8; }
            } else {
                let mf = m as f64 / 255.0;
                for c in 0..3 {
                    let bv = (sum[c] / n) as f64;
                    out[d + c] = (bv * mf + out[d + c] as f64 * (1.0 - mf)).round() as u8;
                }
            }
        }
    }
}


/// Box blur tách trục cửa sổ trượt O(w*h) (không phụ thuộc bán kính) — nền
/// ngoài vùng nổi bật chiếm gần hết khung nên không dùng bản naive của vùng mờ.
fn box_blur_rgb(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    if w == 0 || h == 0 || r == 0 {
        return src.to_vec();
    }
    let n = (2 * r + 1) as u32;
    let mut tmp = vec![0u8; w * h * 3];
    // Ngang: cửa sổ [x-r, x+r] kẹp biên (lặp pixel mép).
    for y in 0..h {
        let row = y * w * 3;
        let mut sum = [0u32; 3];
        for dx in -(r as i64)..=(r as i64) {
            let sx = dx.clamp(0, w as i64 - 1) as usize;
            for c in 0..3 {
                sum[c] += src[row + sx * 3 + c] as u32;
            }
        }
        for x in 0..w {
            let d = row + x * 3;
            for c in 0..3 {
                tmp[d + c] = (sum[c] / n) as u8;
            }
            let sub = (x as i64 - r as i64).clamp(0, w as i64 - 1) as usize;
            let add = (x as i64 + 1 + r as i64).clamp(0, w as i64 - 1) as usize;
            for c in 0..3 {
                sum[c] = sum[c] - src[row + sub * 3 + c] as u32 + src[row + add * 3 + c] as u32;
            }
        }
    }
    // Dọc: cùng cửa sổ trượt trên tmp.
    let mut out = vec![0u8; w * h * 3];
    for x in 0..w {
        let mut sum = [0u32; 3];
        for dy in -(r as i64)..=(r as i64) {
            let sy = dy.clamp(0, h as i64 - 1) as usize;
            let i = (sy * w + x) * 3;
            for c in 0..3 {
                sum[c] += tmp[i + c] as u32;
            }
        }
        for y in 0..h {
            let d = (y * w + x) * 3;
            for c in 0..3 {
                out[d + c] = (sum[c] / n) as u8;
            }
            let sub = (y as i64 - r as i64).clamp(0, h as i64 - 1) as usize;
            let add = (y as i64 + 1 + r as i64).clamp(0, h as i64 - 1) as usize;
            for c in 0..3 {
                sum[c] = sum[c]
                    - tmp[(sub * w + x) * 3 + c] as u32
                    + tmp[(add * w + x) * 3 + c] as u32;
            }
        }
    }
    out
}

/// Vẽ vùng nổi bật lên frame đã composite: nền NGOÀI vùng (trong khung màn
/// hình) bị blur (nếu bật) rồi phủ màu tối theo độ đậm; vùng chọn giữ nguyên
/// nét và được kẻ viền màu/độ dày/kiểu đã chọn. Tọa độ screen space qua camera
/// như vùng mờ — preview dùng 4 dải backdrop-filter + hộp viền tương đương.
#[allow(clippy::too_many_arguments)]
/// Alpha fade của vùng nổi bật tại t: fade-in 180ms ease-out, fade-out
/// 150ms ease-in, áp đồng bộ cho dim + blur + viền (khớp preview).
pub fn highlight_fade_alpha(region: &HighlightRegion, t: f64) -> f64 {
    if t < region.start || t > region.end || region.end <= region.start {
        return 0.0;
    }
    let dur = region.end - region.start;
    let fade_in = 0.180_f64.min(dur / 2.0);
    let fade_out = 0.150_f64.min(dur / 2.0);
    let mut alpha: f64 = 1.0;
    if fade_in > 0.0 && t < region.start + fade_in {
        let q = ((t - region.start) / fade_in).clamp(0.0, 1.0);
        alpha = alpha.min(1.0 - (1.0 - q).powi(3)); // ease-out
    }
    if fade_out > 0.0 && t > region.end - fade_out {
        let q = ((t - (region.end - fade_out)) / fade_out).clamp(0.0, 1.0);
        alpha = alpha.min(1.0 - q.powi(3)); // ease-in khi biến mất
    }
    alpha.clamp(0.0, 1.0)
}

/// Vẽ TẤT CẢ vùng nổi bật đang hiện trong 1 lần hợp nhất mask: pixel nằm
/// trong BẤT KỲ vùng nào cũng giữ nét; nền ngoài mọi vùng chỉ bị blur 1 lần
/// (cường độ mạnh nhất) + dim 1 lần (đậm nhất) — nhiều vùng không cộng dồn
/// độ tối, tôn trọng mặt nạ bo góc `mask`. Viền từng vùng sinh trên toạ độ
/// chưa kẹp (không tạo viền giả dọc mép khi camera zoom) và đóng dấu vào mask
/// để blend alpha đúng 1 lần mỗi pixel (không cộng dồn khi fade-in/fade-out).
#[allow(clippy::too_many_arguments)]
fn draw_highlight_regions(
    out: &mut [u8],
    canvas_w: usize,
    canvas_h: usize,
    pad_x: usize,
    pad_y: usize,
    inner_w: usize,
    inner_h: usize,
    mask: &[u8],
    cam: &CameraState,
    regions: &[&HighlightRegion],
    t: f64,
) {
    if inner_w == 0 || inner_h == 0 || canvas_w == 0 || canvas_h == 0 || regions.is_empty() {
        return;
    }
    let ix0 = pad_x as i64;
    let iy0 = pad_y as i64;
    let ix1 = (pad_x + inner_w) as i64;
    let iy1 = (pad_y + inner_h) as i64;
    let scale_px = canvas_w as f64 / 1280.0;

    // Hình chữ nhật từng vùng trong toạ độ canvas CHƯA KẸP vào khung màn hình
    // để khi camera zoom đẩy một cạnh ra ngoài khung, vùng bị cắt tự nhiên
    // như CSS overflow:hidden (không vẽ cạnh viền giả dọc mép màn hình).
    struct Rect {
        x0: f64,
        y0: f64,
        x1: f64,
        y1: f64,
        radius: f64,
        alpha: f64,
        full_screen: bool,
    }
    let rects: Vec<Rect> = regions
        .iter()
        .map(|region| {
            let fx0 = 0.5 + (region.x - cam.cx_eff) * cam.scale;
            let fy0 = 0.5 + (region.y - cam.cy_eff) * cam.scale;
            let fx1 = 0.5 + (region.x + region.w - cam.cx_eff) * cam.scale;
            let fy1 = 0.5 + (region.y + region.h - cam.cy_eff) * cam.scale;
            Rect {
                x0: (pad_x as f64 + fx0 * inner_w as f64).floor(),
                y0: (pad_y as f64 + fy0 * inner_h as f64).floor(),
                x1: (pad_x as f64 + fx1 * inner_w as f64).ceil(),
                y1: (pad_y as f64 + fy1 * inner_h as f64).ceil(),
                radius: region.border_radius.clamp(0.0, 32.0) * scale_px,
                alpha: highlight_fade_alpha(region, t),
                full_screen: region.x <= 0.001
                    && region.y <= 0.001
                    && region.w >= 0.999
                    && region.h >= 0.999,
            }
        })
        .collect();
    let inside_any = |px: i64, py: i64| -> bool {
        let pxf = px as f64 + 0.5;
        let pyf = py as f64 + 0.5;
        rects.iter().any(|r| {
            if pxf < r.x0 || pxf >= r.x1 || pyf < r.y0 || pyf >= r.y1 {
                return false;
            }
            let hw = (r.x1 - r.x0) / 2.0;
            let hh = (r.y1 - r.y0) / 2.0;
            let rad = r.radius.min(hw).min(hh);
            if rad <= 0.5 {
                return true;
            }
            let cx = (r.x0 + r.x1) / 2.0;
            let cy = (r.y0 + r.y1) / 2.0;
            let qx = ((pxf - cx).abs() - (hw - rad)).max(0.0);
            let qy = ((pyf - cy).abs() - (hh - rad)).max(0.0);
            (qx * qx + qy * qy).sqrt() <= rad
        })
    };

    // Dim/blur mạnh nhất trong các vùng (vùng toàn màn hình không đóng góp
    // dim/blur vì vô tác dụng). Blur chỉ tính 1 lần cho cả frame.
    let mut dim_best: Option<(f64, (f64, f64, f64))> = None;
    let mut blur_strength = 0.0f64;
    for (region, rect) in regions.iter().zip(rects.iter()) {
        if rect.full_screen || rect.alpha <= 0.001 {
            continue;
        }
        if region.dim_enabled {
            let eff = region.dim_opacity.clamp(0.0, 0.85) * rect.alpha;
            if eff > 0.001 && dim_best.map_or(true, |(best, _)| eff > best) {
                dim_best = Some((eff, parse_hex_color_or(&region.dim_color, (0.0, 0.0, 0.0))));
            }
        }
        if region.blur_enabled {
            blur_strength = blur_strength.max(region.blur_strength.clamp(1.0, 40.0) * rect.alpha);
        }
    }
    let blurred: Option<Vec<u8>> = if blur_strength > 0.5 {
        let r = ((blur_strength * scale_px.max(0.35)).round() as usize).clamp(1, 64);
        let mut src = vec![0u8; inner_w * inner_h * 3];
        for y in 0..inner_h {
            let srow = ((pad_y + y) * canvas_w + pad_x) * 3;
            src[y * inner_w * 3..(y + 1) * inner_w * 3]
                .copy_from_slice(&out[srow..srow + inner_w * 3]);
        }
        Some(box_blur_rgb(&src, inner_w, inner_h, r))
    } else {
        None
    };
    if blurred.is_some() || dim_best.is_some() {
        for y in 0..inner_h {
            let py = iy0 + y as i64;
            let mask_row = &mask[y * inner_w..(y + 1) * inner_w];
            for x in 0..inner_w {
                let m = mask_row[x];
                if m == 0 {
                    continue;
                }
                let px = ix0 + x as i64;
                if inside_any(px, py) {
                    continue;
                }
                let d = (py as usize * canvas_w + px as usize) * 3;
                let mut cur = [out[d] as f64, out[d + 1] as f64, out[d + 2] as f64];
                if let Some(blurred) = &blurred {
                    let src_i = (y * inner_w + x) * 3;
                    cur = [
                        blurred[src_i] as f64,
                        blurred[src_i + 1] as f64,
                        blurred[src_i + 2] as f64,
                    ];
                }
                if let Some((opacity, (dr, dg, db))) = dim_best {
                    let dim = [dr, dg, db];
                    for c in 0..3 {
                        cur[c] = cur[c] * (1.0 - opacity) + dim[c] * opacity;
                    }
                }
                if m == 255 {
                    for c in 0..3 {
                        out[d + c] = cur[c].round() as u8;
                    }
                } else {
                    let mf = m as f64 / 255.0;
                    for c in 0..3 {
                        out[d + c] = (cur[c] * mf + out[d + c] as f64 * (1.0 - mf)).round() as u8;
                    }
                }
            }
        }
    }

    // Viền từng vùng: đi dọc chu vi hình chữ nhật bo góc (chưa kẹp), đóng dấu
    // vào mặt nạ cục bộ rồi blend màu viền ĐÚNG 1 LẦN mỗi pixel theo `rect.alpha`
    // và cắt theo `mask` bo góc màn hình (không cộng dồn alpha, không tạo viền giả).
    for (region, rect) in regions.iter().zip(rects.iter()) {
        if region.border_width <= 0.01 || rect.x1 <= rect.x0 || rect.y1 <= rect.y0 {
            continue;
        }
        if rect.alpha <= 0.001 {
            continue;
        }
        let rw = rect.x1 - rect.x0;
        let rh = rect.y1 - rect.y0;
        let t_px = (region.border_width.clamp(0.0, 16.0) * scale_px)
            .round()
            .clamp(1.0, (rw.min(rh) / 2.0).max(1.0));
        let (br, bgc, bb) = parse_hex_color_or(&region.border_color, (53.0, 167.0, 255.0));
        let border = [br, bgc, bb];
        let dashed = region.border_style == "dashed";
        let dash = (t_px * 3.0).max(6.0);
        let period = dash * 2.0;
        let half = t_px / 2.0;
        let (x0, y0, x1, y1) = (rect.x0, rect.y0, rect.x1, rect.y1);
        let rad = rect
            .radius
            .min(rw / 2.0)
            .min(rh / 2.0)
            .max(0.0);
        let rc = (rad - half).max(0.0); // bán kính đường tâm viền
        let stamp_r = half.ceil() as i64;
        // Bbox viền đã cắt vào khung màn hình: nếu ngoài hoàn toàn thì bỏ qua sớm.
        let bx0 = ((x0.floor() as i64) - stamp_r).max(ix0);
        let by0 = ((y0.floor() as i64) - stamp_r).max(iy0);
        let bx1 = ((x1.ceil() as i64) + stamp_r).min(ix1);
        let by1 = ((y1.ceil() as i64) + stamp_r).min(iy1);
        if bx1 <= bx0 || by1 <= by0 {
            continue;
        }
        let bw = (bx1 - bx0) as usize;
        let bh = (by1 - by0) as usize;
        let mut border_mask = vec![0u8; bw * bh];

        // Các đoạn chu vi: (điểm đầu, điểm cuối) thẳng + cung góc.
        // Sinh điểm mẫu mỗi ~0.5px kèm độ dài cung tích lũy.
        let mut pts: Vec<(f64, f64, f64)> = Vec::new();
        let mut arc = 0.0f64;
        let push_seg = |pts: &mut Vec<(f64, f64, f64)>, arc: &mut f64, ax: f64, ay: f64, bx: f64, by: f64| {
            let len = ((bx - ax).powi(2) + (by - ay).powi(2)).sqrt();
            let steps = (len / 0.5).ceil().max(1.0) as usize;
            for i in 0..steps {
                let f = i as f64 / steps as f64;
                pts.push((ax + (bx - ax) * f, ay + (by - ay) * f, *arc + len * f));
            }
            *arc += len;
        };
        let push_arc = |pts: &mut Vec<(f64, f64, f64)>, arc: &mut f64, cx: f64, cy: f64, a0: f64, a1: f64| {
            if rc <= 0.01 {
                return;
            }
            let len = rc * (a1 - a0).abs();
            let steps = (len / 0.5).ceil().max(1.0) as usize;
            for i in 0..steps {
                let f = i as f64 / steps as f64;
                let a = a0 + (a1 - a0) * f;
                pts.push((cx + rc * a.cos(), cy + rc * a.sin(), *arc + len * f));
            }
            *arc += len;
        };
        let (l, tp, rgt, bt) = (x0 + half, y0 + half, x1 - half, y1 - half);
        push_seg(&mut pts, &mut arc, l + rc, tp, rgt - rc, tp);
        push_arc(&mut pts, &mut arc, rgt - rc, tp + rc, -std::f64::consts::FRAC_PI_2, 0.0);
        push_seg(&mut pts, &mut arc, rgt, tp + rc, rgt, bt - rc);
        push_arc(&mut pts, &mut arc, rgt - rc, bt - rc, 0.0, std::f64::consts::FRAC_PI_2);
        push_seg(&mut pts, &mut arc, rgt - rc, bt, l + rc, bt);
        push_arc(&mut pts, &mut arc, l + rc, bt - rc, std::f64::consts::FRAC_PI_2, std::f64::consts::PI);
        push_seg(&mut pts, &mut arc, l, bt - rc, l, tp + rc);
        push_arc(&mut pts, &mut arc, l + rc, tp + rc, std::f64::consts::PI, 3.0 * std::f64::consts::FRAC_PI_2);

        for (cx, cy, dist) in pts {
            if dashed && dist.rem_euclid(period) >= dash {
                continue;
            }
            let cx_i = cx.round() as i64;
            let cy_i = cy.round() as i64;
            if cx_i + stamp_r < bx0 || cx_i - stamp_r >= bx1 || cy_i + stamp_r < by0 || cy_i - stamp_r >= by1 {
                continue;
            }
            for dy in -stamp_r..=stamp_r {
                for dx in -stamp_r..=stamp_r {
                    if (dx * dx + dy * dy) as f64 > half * half + 0.01 {
                        continue;
                    }
                    let px = cx_i + dx;
                    let py = cy_i + dy;
                    if px < bx0 || px >= bx1 || py < by0 || py >= by1 {
                        continue;
                    }
                    border_mask[(py - by0) as usize * bw + (px - bx0) as usize] = 1;
                }
            }
        }
        for ly in 0..bh {
            let py = (by0 + ly as i64) as usize;
            let my = py - pad_y;
            let row_off = ly * bw;
            for lx in 0..bw {
                if border_mask[row_off + lx] == 0 {
                    continue;
                }
                let px = (bx0 + lx as i64) as usize;
                let mx = px - pad_x;
                let m = mask.get(my * inner_w + mx).copied().unwrap_or(255);
                if m == 0 {
                    continue;
                }
                let eff_a = rect.alpha * (m as f64 / 255.0);
                let d = (py * canvas_w + px) * 3;
                for c in 0..3 {
                    out[d + c] =
                        (out[d + c] as f64 * (1.0 - eff_a) + border[c] * eff_a).round() as u8;
                }
            }
        }
    }
}

/// Dựng các "chữ" keycap từ sự kiện phím tắt: hiện tối đa 1.4s, lọc bỏ phím
/// ngoài trim hoặc trong đoạn cắt ripple, gộp lần lặp cùng tổ hợp và cắt
/// `end` của phím cũ khi có phím mới để không bao giờ chồng chữ lên nhau.
/// Nền alpha 0.82 và padding ngang 0.55em khớp CSS preview `.keycap-pill`.
fn keystroke_overlays(
    events: &[CursorEvent],
    size: f64,
    trim_start: f64,
    trim_end: f64,
    cuts: &[(f64, f64)],
) -> Vec<TextOverlay> {
    let mut out: Vec<TextOverlay> = Vec::new();
    for e in events.iter().filter(|e| e.kind == "key") {
        let Some(label) = e.key.as_deref().filter(|k| !k.trim().is_empty()) else {
            continue;
        };
        let t = e.t as f64 / 1000.0;
        if t < trim_start - 0.001 || t > trim_end + 0.001 || in_cut(t, cuts) {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if last.text == label && t <= last.end {
                last.end = t + 1.4;
                continue;
            }
            if t < last.end {
                last.end = t;
            }
        }
        out.push(TextOverlay {
            text: label.to_string(),
            start: t,
            end: t + 1.4,
            x: 0.5,
            y: 0.945,
            size: size.clamp(16.0, 64.0),
            color: "#ffffff".into(),
            bg_enabled: true,
            bg_color: "#111827".into(),
            bg_radius: 0.35,
            bold: true,
            italic: false,
            bg_alpha: 0.82,
            pad_x_em: 0.55,
        });
    }
    out.retain(|o| o.end > o.start + 1e-6);
    out
}

/// Kế hoạch trộn tiếng của một video overlay vào encoder (MP4).
struct OverlayAudioPlan {
    path: String,
    seek: f64,
    dur: f64,
    delay_ms: u64,
    volume: f64,
    loop_: bool,
}

/// Chỉ video overlay không mute, volume > 0, chồng đoạn xuất và thật sự có
/// stream audio mới vào kế hoạch — thiếu audio thì bỏ qua lặng lẽ phần tiếng
/// (hình vẫn ghép), không để encoder sập vì map stream không tồn tại.
fn plan_overlay_audio(
    ffmpeg: &Path,
    overlays: &[MediaOverlay],
    spans: &[SpeedSpan],
) -> Vec<OverlayAudioPlan> {
    let mut plans = Vec::new();
    for o in overlays {
        if !media_overlay_is_video(o)
            || o.muted
            || o.volume <= 0.001
            || o.end <= o.start
            || o.path.trim().is_empty()
        {
            continue;
        }
        // Giao của cửa sổ hiện với từng span còn giữ: mỗi giao là 1 kế hoạch
        // riêng, delay đặt theo thời gian bản xuất (cắt + tốc độ nhất quán).
        // Tiếng chèn chạy theo thời gian xuất như hình chèn (không atempo).
        let mut hits: Vec<(f64, f64)> = Vec::new();
        for span in spans {
            let s = o.start.max(span.start);
            let e = o.end.min(span.end);
            if e > s {
                hits.push((s, e));
            }
        }
        if hits.is_empty() {
            continue;
        }
        if !probe_has_audio(ffmpeg, &o.path) {
            eprintln!(
                "[export] Video chèn {} không có tiếng — chỉ ghép hình.",
                o.path
            );
            continue;
        }
        let window_out_start = source_to_output_clamped(o.start, spans);
        for (s, e) in hits {
            let out_s = source_to_output(s, spans).unwrap_or(0.0);
            let out_e = source_to_output(e, spans).unwrap_or(out_s);
            plans.push(OverlayAudioPlan {
                path: o.path.clone(),
                seek: o.trim_start.max(0.0) + (out_s - window_out_start).max(0.0),
                dur: (out_e - out_s).max(0.0),
                delay_ms: (out_s * 1000.0).round().max(0.0) as u64,
                volume: o.volume.clamp(0.0, 2.0),
                loop_: o.loop_,
            });
        }
    }
    plans
}

pub fn run_export(
    ffmpeg: &Path,
    work_dir: &Path,
    input_path: String,
    events: Vec<CursorEvent>,
    opts: ExportOptions,
    progress: &dyn Fn(f64),
) -> Result<String, String> {
    EXPORT_CANCEL.store(false, Ordering::SeqCst);
    progress(0.0);
    if !PathBuf::from(&input_path).exists() {
        return Err(format!("Không thấy file video: {input_path}"));
    }

    let (src_w, src_h, probed_dur_raw, avg_fps, tbr) = probe_video(ffmpeg, &input_path);
    let probed_dur = if probed_dur_raw > 0.0 {
        probed_dur_raw
    } else {
        opts.duration_hint
            .filter(|d| d.is_finite() && *d > 0.0)
            .unwrap_or(0.0)
    };

    // Chuẩn hóa khoảng cắt đầu/cuối (trim in/out).
    let mut trim_start = opts.trim_start.unwrap_or(0.0).max(0.0);
    if probed_dur > 0.25 {
        trim_start = trim_start.min((probed_dur - 0.15).max(0.0));
    }
    let trim_end: Option<f64> = opts.trim_end.map(|v| {
        if probed_dur > 0.25 {
            v.clamp(trim_start + 0.15, probed_dur)
        } else {
            v.max(trim_start + 0.15)
        }
    });
    let clip_dur: Option<f64> = trim_end.map(|te| (te - trim_start).max(0.15));
    let trim_end_abs = trim_end.unwrap_or_else(|| probed_dur.max(trim_start + 0.15));
    // Đoạn xóa ripple + đoạn còn giữ: mọi thứ (frame/click/chữ/media/tiếng)
    // đánh giá theo thời gian nguồn của frame còn giữ nên dồn lại nhất quán.
    let cuts_norm = normalize_cuts(&opts.cut_ranges, trim_start, trim_end_abs);
    let kept = kept_segments(trim_start, trim_end_abs, &cuts_norm);
    // Span tốc độ: ánh xạ duy nhất cắt + tốc độ cho frame/tiếng/overlay.
    let spans = speed_spans(
        trim_start,
        trim_end_abs,
        &cuts_norm,
        opts.global_speed,
        &opts.speed_segments,
    );
    if kept.is_empty() || spans.is_empty() {
        return Err("Toàn bộ video đã bị cắt bỏ — khôi phục ít nhất một đoạn trước khi xuất.".into());
    }

    let mut moves = events;
    moves.sort_by_key(|e| e.t);
    // Chỉ giữ sự kiện chuột (move/click) cho con trỏ + idle — bỏ `kind == "key"`
    // có tọa độ giả (0.5, 0.5) để chuột không giật về tâm mỗi lần bấm phím tắt.
    let pointer_moves: Vec<CursorEvent> = moves
        .iter()
        .filter(|e| e.kind != "key")
        .cloned()
        .collect();
    // Lọc click nằm trong đoạn cắt để cụm camera không bị kéo về các click đã cắt bỏ.
    let active_events: Vec<CursorEvent> = pointer_moves
        .iter()
        .filter(|e| {
            if e.kind != "click" {
                return true;
            }
            let ct = e.t as f64 / 1000.0;
            ct >= trim_start - 0.001
                && trim_end.map(|te| ct <= te + 0.001).unwrap_or(true)
                && !in_cut(ct, &cuts_norm)
        })
        .cloned()
        .collect();
    let clicks: Vec<&CursorEvent> = active_events
        .iter()
        .filter(|e| e.kind == "click")
        .collect();
    let cam_cfg = opts.camera.sanitized();
    let clusters = zoom_clusters(&active_events, &cam_cfg, opts.mouse_zoom_enabled);
    let smoothing = opts.smoothing.clamp(0.0, 1.0);
    // Mốc hoạt động chuột cho ẩn-khi-đứng-yên (rỗng khi tắt option).
    let cursor_activity = if opts.cursor_hide_idle {
        cursor_activity_times(&pointer_moves)
    } else {
        Vec::new()
    };

    let is_gif = opts.format == ExportFormat::Gif;
    // FPS do người dùng chọn; mặc định nhẹ hơn trước (30fps) vì file xuất bị chê nặng.
    let export_fps: u32 = match opts.fps {
        Some(f) => f.clamp(10, 60),
        None if is_gif => 15,
        None if avg_fps >= 48.0 || tbr >= 50.0 => 60,
        None => 30,
    };
    let export_fps = if is_gif { export_fps.min(30) } else { export_fps };
    // Preset nén: light = nhẹ nhất, balanced = mặc định cân bằng, quality = nét nhất.
    let crf_custom_str = opts
        .crf_custom
        .map(|v| v.clamp(14, 34).to_string())
        .unwrap_or_else(|| "23".into());
    let (crf, x264_preset, gif_colors): (&str, &str, u32) = match opts.compression.as_str() {
        "light" => ("28", "superfast", 128),
        "quality" => ("17", "medium", 256),
        "custom" => (crf_custom_str.as_str(), "veryfast", 192),
        _ => ("23", "veryfast", 192),
    };
    let _total_dur = clip_dur
        .unwrap_or_else(|| (probed_dur - trim_start).max(0.15));
    let total_dur_out: f64 = output_duration(&spans).max(0.15);
    let total_frames = ((total_dur_out * export_fps as f64).ceil() as u64).max(1);

    let (canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h) = compute_layout(
        src_w,
        src_h,
        opts.padding_pct,
        opts.aspect_ratio,
        opts.format,
        &opts.resolution,
    );
    let ui_scale = (inner_w as f64 / 1280.0).clamp(0.45, 2.0);
    let radius = (opts.border_radius.clamp(0.0, 32.0) * ui_scale)
        .min((inner_w.min(inner_h) as f64) * 0.25);

    // Giải mã ở độ phân giải đủ nét khi zoom tối đa (tối đa 2x inner_w và không vượt nguồn gốc).
    let dec_w = if !clusters.is_empty() && cam_cfg.zoom > 1.01 {
        (((inner_w as f64 * cam_cfg.zoom).ceil() as u32)
            .min(src_w)
            .min((inner_w as u32) * 2)
            .max(inner_w as u32)
            & !1) as usize
    } else {
        inner_w
    };
    let dec_h = if dec_w == inner_w {
        inner_h
    } else {
        ((((dec_w as f64) * (src_h as f64) / (src_w as f64)).round() as u32) & !1)
            .max(inner_h as u32) as usize
    };

    // Dựng trước nền gradient + bóng đổ, mặt nạ bo góc, và sprite con trỏ 128x128 (chạy < 15ms).
    let stops = parse_css_gradient(&opts.bg);
    let shadow_strength = if opts.shadow_enabled {
        opts.shadow_strength
    } else {
        0.0
    };
    let bg_rgb = if !opts.bg_image_path.trim().is_empty() {
        // Ảnh nền tự chọn: scale/crop phủ kín canvas (như CSS background-size: cover),
        // rồi áp bóng đổ khung màn hình lên trên cho khớp preview.
        match decode_bg_image(ffmpeg, &opts.bg_image_path, canvas_w, canvas_h) {
            Ok(mut buf) => {
                apply_screen_shadow(
                    &mut buf, canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h, radius,
                    shadow_strength,
                );
                buf
            }
            Err(e) => return Err(e),
        }
    } else if let Some(preset_bytes) = bg_preset_bytes(opts.bg_preset_id.trim()) {
        // Nền dải màu dựng sẵn (cùng file PNG nhúng với preview): cover-crop + bóng đổ.
        match decode_bg_bytes(ffmpeg, preset_bytes, opts.bg_preset_id.trim(), canvas_w, canvas_h) {
            Ok(mut buf) => {
                apply_screen_shadow(
                    &mut buf, canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h, radius,
                    shadow_strength,
                );
                buf
            }
            Err(e) => return Err(e),
        }
    } else {
        build_background_rgb(
            canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h, radius, &stops,
            shadow_strength,
        )
    };
    let mask = build_rounded_mask(inner_w, inner_h, radius);
    const CURSOR_SPRITE_SIZE: usize = 128;
    let cursor_sprite = if !pointer_moves.is_empty() {
        Some(build_macos_cursor_sprite(CURSOR_SPRITE_SIZE, &opts.cursor_style))
    } else {
        None
    };

    let out_stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let ext = if is_gif { "gif" } else { "mp4" };
    let out_path = work_dir.join(format!("xuat-{out_stamp}.{ext}"));

    // Chữ chèn: render sẵn lớp trong suốt, compositor vẽ pill bo góc khớp preview.
    let mut all_text_overlays = opts.text_overlays.clone();
    if opts.keystrokes_enabled {
        all_text_overlays.extend(keystroke_overlays(
            &moves,
            opts.keystroke_size,
            trim_start,
            trim_end_abs,
            &cuts_norm,
        ));
    }
    let text_pills = render_text_pills(
        ffmpeg,
        work_dir,
        out_stamp,
        &all_text_overlays,
        canvas_w,
        canvas_h,
    )?;

    // Media chèn: kiểm tra file + giải mã sẵn ảnh trước khi spawn decoder/encoder
    // chính để lỗi file thiếu/hỏng báo ngay, không để lại tiến trình treo.
    let mut media_runtimes =
        prepare_media_overlays(ffmpeg, &opts.media_overlays, canvas_w, canvas_h)?;
    // Tiếng của video chèn (chỉ MP4): trộn bằng amix trong encoder.
    let overlay_audio = if is_gif {
        Vec::new()
    } else {
        plan_overlay_audio(ffmpeg, &opts.media_overlays, &spans)
    };
    let source_has_audio = !is_gif && probe_has_audio(ffmpeg, &input_path);

    // 1. FFmpeg decoder: giải mã đoạn video (có trim chính xác theo frame) -> RGB24.
    let vf_dec = format!("fps={export_fps},scale={dec_w}:{dec_h}:flags=bilinear");
    let mut dec_args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        input_path.clone(),
    ];
    if trim_start > 0.001 {
        dec_args.push("-ss".into());
        dec_args.push(format!("{trim_start:.4}"));
    }
    if let Some(d) = clip_dur {
        dec_args.push("-t".into());
        dec_args.push(format!("{d:.4}"));
    }
    dec_args.extend([
        "-an".into(),
        "-vf".into(),
        vf_dec,
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgb24".into(),
        "pipe:1".into(),
    ]);

    let mut decoder = crate::hidden_command(ffmpeg)
        .args(&dec_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Không chạy được FFmpeg decoder: {e}"))?;

    let mut dec_stdout = decoder
        .stdout
        .take()
        .ok_or("Không mở được stdout FFmpeg decoder")?;
    let dec_stderr = decoder.stderr.take();
    let dec_err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut e) = dec_stderr {
            let _ = e.read_to_string(&mut s);
        }
        s
    });

    // Preset encoder user chọn (Advanced) ghi đè mặc định theo mức nén.
    let x264_preset = if ["superfast", "veryfast", "fast", "medium", "slow"]
        .contains(&opts.encoder_preset.as_str())
    {
        opts.encoder_preset.as_str()
    } else {
        x264_preset
    };
    // Điều khiển bitrate: CRF (mặc định) hoặc bitrate đích; keyframe 2s; Rec.709.
    let rate_args: Vec<String> = if opts.rate_mode == "bitrate" {
        let mbps = opts.bitrate_mbps.clamp(1.0, 80.0);
        vec![
            "-b:v".into(), format!("{mbps:.2}M"),
            "-maxrate".into(), format!("{:.2}M", mbps * 1.5),
            "-bufsize".into(), format!("{:.2}M", mbps * 2.0),
        ]
    } else {
        vec!["-crf".into(), crf.into()]
    };
    let keyframe_args: Vec<String> = vec![
        "-g".into(), (export_fps * 2).to_string(),
        "-keyint_min".into(), export_fps.to_string(),
        "-color_primaries".into(), "bt709".into(),
        "-color_trc".into(), "bt709".into(),
        "-colorspace".into(), "bt709".into(),
    ];

    // 2. FFmpeg encoder:
    // - MP4: H.264 + giữ âm thanh gốc đã cắt đồng bộ nếu có.
    // - GIF: palettegen + paletteuse chất lượng cao (sierra2_4a, diff_mode=rectangle).
    let mut enc_args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgb24".into(),
        "-s".into(),
        format!("{canvas_w}x{canvas_h}"),
        "-r".into(),
        export_fps.to_string(),
        "-i".into(),
        "pipe:0".into(),
    ];
    if is_gif {
        let chain = format!(
            "[0:v]split[s0][s1];[s0]palettegen=max_colors={gif_colors}:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle"
        );
        enc_args.extend([
            "-filter_complex".into(),
            chain,
            "-loop".into(),
            "0".into(),
        ]);
    } else if cuts_norm.is_empty()
        && overlay_audio.is_empty()
        && spans.iter().all(|sp| (sp.speed - 1.0).abs() < 1e-9)
    {
        // Đường đơn giản như trước: tiếng gốc cắt bằng -ss/-t ở input.
        if trim_start > 0.001 {
            enc_args.push("-ss".into());
            enc_args.push(format!("{trim_start:.4}"));
        }
        if let Some(d) = clip_dur {
            enc_args.push("-t".into());
            enc_args.push(format!("{d:.4}"));
        }
        enc_args.extend(["-i".into(), input_path.clone()]);
        enc_args.extend(["-vf".into(), "format=yuv420p".into()]);
        enc_args.extend([
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a?".into(),
        ]);
        enc_args.extend([
            "-c:v".into(), "libx264".into(),
            "-preset".into(), x264_preset.into(),
        ]);
        enc_args.extend(rate_args.clone());
        enc_args.extend(keyframe_args.clone());
        enc_args.extend([
            "-threads".into(), "0".into(),
            "-pix_fmt".into(), "yuv420p".into(),
            "-c:a".into(), "aac".into(),
            "-b:a".into(), "192k".into(),
            "-movflags".into(), "+faststart".into(),
            // KHÔNG dùng -shortest (bài học v0.2.3 treo 69%): chặn bằng -t.
            "-t".into(), format!("{total_dur_out:.4}"),
        ]);
    } else {
        // Có đoạn cắt ripple và/hoặc tiếng video chèn: tiếng gốc lấy theo
        // từng đoạn còn giữ (atrim + concat), tiếng chèn delay theo thời
        // gian bản xuất. Input gốc KHÔNG seek để atrim dùng giờ tuyệt đối.
        // Vẫn KHÔNG -shortest; -t cuối chặn độ dài bản xuất.
        enc_args.extend(["-i".into(), input_path.clone()]);
        for plan in &overlay_audio {
            if plan.loop_ {
                enc_args.push("-stream_loop".into());
                enc_args.push("-1".into());
            }
            if plan.seek > 0.001 {
                enc_args.push("-ss".into());
                enc_args.push(format!("{:.4}", plan.seek));
            }
            enc_args.push("-t".into());
            enc_args.push(format!("{:.4}", plan.dur));
            enc_args.push("-i".into());
            enc_args.push(plan.path.clone());
        }
        let mut parts: Vec<String> = vec!["[0:v]format=yuv420p[vout]".into()];
        let mut labels: Vec<String> = Vec::new();
        if source_has_audio {
            // Tiếng gốc theo từng span: atrim khoảng nguồn + atempo tốc độ của
            // span, rồi concat — độ dài mỗi mảnh = (end-start)/speed, khớp frame.
            if spans.len() == 1 {
                let sp = spans[0];
                parts.push(format!(
                    "[1:a]atrim={:.4}:{:.4},asetpts=PTS-STARTPTS{}[amain]",
                    sp.start,
                    sp.end,
                    atempo_chain(sp.speed)
                ));
            } else {
                let split_labels: Vec<String> =
                    (0..spans.len()).map(|i| format!("[s{i}]")).collect();
                parts.push(format!("[1:a]asplit={}{}", spans.len(), split_labels.concat()));
                let mut seg_labels = String::new();
                for (i, sp) in spans.iter().enumerate() {
                    parts.push(format!(
                        "[s{i}]atrim={:.4}:{:.4},asetpts=PTS-STARTPTS{}[seg{i}]",
                        sp.start,
                        sp.end,
                        atempo_chain(sp.speed)
                    ));
                    seg_labels.push_str(&format!("[seg{i}]"));
                }
                parts.push(format!(
                    "{seg_labels}concat=n={}:v=0:a=1[amain]",
                    spans.len()
                ));
            }
            labels.push("[amain]".into());
        }
        for (i, plan) in overlay_audio.iter().enumerate() {
            let idx = i + 2;
            parts.push(format!(
                "[{idx}:a]atrim=0:{:.4},asetpts=PTS-STARTPTS,volume={:.4},adelay={}:all=1[a{idx}]",
                plan.dur, plan.volume, plan.delay_ms
            ));
            labels.push(format!("[a{idx}]"));
        }
        let has_audio_out = !labels.is_empty();
        if labels.len() == 1 {
            parts.push(format!("{}anull[aout]", labels[0]));
        } else if labels.len() > 1 {
            parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0[aout]",
                labels.concat(),
                labels.len()
            ));
        }
        enc_args.extend(["-filter_complex".into(), parts.join(";")]);
        enc_args.extend(["-map".into(), "[vout]".into()]);
        if has_audio_out {
            enc_args.extend(["-map".into(), "[aout]".into()]);
        }
        enc_args.extend([
            "-c:v".into(), "libx264".into(),
            "-preset".into(), x264_preset.into(),
        ]);
        enc_args.extend(rate_args.clone());
        enc_args.extend(keyframe_args.clone());
        enc_args.extend([
            "-threads".into(), "0".into(),
            "-pix_fmt".into(), "yuv420p".into(),
        ]);
        if has_audio_out {
            enc_args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
        }
        enc_args.extend([
            "-movflags".into(), "+faststart".into(),
            "-t".into(), format!("{total_dur_out:.4}"),
        ]);
    }
    let mut encoder = crate::hidden_command(ffmpeg)
        .args(&enc_args)
        .arg(&out_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let _ = decoder.kill();
            format!("Không chạy được FFmpeg encoder: {e}")
        })?;

    let mut enc_stdin = encoder
        .stdin
        .take()
        .ok_or("Không mở được stdin FFmpeg encoder")?;
    let enc_stderr = encoder.stderr.take();
    let enc_err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut e) = enc_stderr {
            let _ = e.read_to_string(&mut s);
        }
        s
    });

    // Luồng ghi pipe riêng dùng 3 buffer quay vòng để decode, composite, encode chạy song song.
    let out_frame_bytes = canvas_w * canvas_h * 3;
    let (tx_full, rx_full) = mpsc::sync_channel::<Vec<u8>>(2);
    let (tx_free, rx_free) = mpsc::sync_channel::<Vec<u8>>(3);
    for _ in 0..3 {
        let _ = tx_free.send(vec![0u8; out_frame_bytes]);
    }
    let tx_free_writer = tx_free.clone();
    // Bỏ sender của luồng chính: nếu writer chết (encoder lỗi/vỡ pipe),
    // rx_free sẽ ngắt kết nối thay vì chặn vĩnh viễn (deadlock treo 69%).
    drop(tx_free);
    let writer_handle = std::thread::spawn(move || -> Result<(), String> {
        while let Ok(buf) = rx_full.recv() {
            enc_stdin
                .write_all(&buf)
                .map_err(|e| format!("Ghi frame vào FFmpeg encoder lỗi: {e}"))?;
            let _ = tx_free_writer.send(buf);
        }
        let _ = enc_stdin.flush();
        Ok(())
    });

    let n_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8);
    let cur_base_px = ((inner_w as f64) * 0.0235).clamp(16.0, 36.0) * opts.cursor_size.clamp(0.6, 2.0);
    let highlight_scaled = (opts.highlight as f64) * ui_scale;

    // Luồng đọc frame decoder riêng để luồng chính dùng recv_timeout:
    // hủy xuất + watchdog chống treo áp dụng được ở mọi điểm chờ.
    let src_frame_bytes = dec_w * dec_h * 3;
    let (tx_src, rx_src) = mpsc::sync_channel::<Result<Vec<u8>, String>>(2);
    let reader_handle = std::thread::spawn(move || {
        loop {
            let mut buf = vec![0u8; src_frame_bytes];
            match read_exact_or_eof(&mut dec_stdout, &mut buf) {
                Ok(true) => {
                    if tx_src.send(Ok(buf)).is_err() {
                        break;
                    }
                }
                Ok(false) => break,
                Err(e) => {
                    let _ = tx_src.send(Err(e));
                    break;
                }
            }
        }
    });

    let mut frame_idx: u64 = 0; // frame bản xuất
    // Frame nguồn hiện giữ: tốc độ <1 dùng lại frame (slow-motion), tốc độ >1
    // đọc bỏ qua frame thừa. Decoder vẫn chạy fps xuất theo thời gian nguồn.
    let mut src_holder: Option<Vec<u8>> = None;
    let mut colored_src_buf: Vec<u8> = Vec::new();
    let mut src_holder_idx: i64 = -1;
    let mut next_src_idx: u64 = 0;
    let mut decoder_eof = false;
    let mut read_err: Option<String> = None;
    let mut abort: Option<String> = None;
    let mut last_progress = Instant::now();
    const WATCHDOG: Duration = Duration::from_secs(30);

    'export_loop: loop {
        // Kiểm tra hủy mỗi frame, kể cả khi frame đang chảy đều.
        if export_cancelled() {
            abort = Some("Đã hủy xuất video.".into());
            break;
        }
        if frame_idx >= total_frames {
            break;
        }
        // Lấy mẫu theo frame xuất: out_t -> t nguồn qua ánh xạ ngược cắt+tốc độ.
        // Mọi hiệu ứng bên dưới đánh giá theo t nguồn nên tự remap nhất quán.
        let out_t = frame_idx as f64 / export_fps as f64;
        let t = match output_to_source(out_t, &spans) {
            Some(v) => v,
            None => break,
        };
        // Đóng băng hình (vùng nổi bật bật freezeFrame): frame nguồn + camera +
        // con trỏ giữ tại start của vùng (kẹp >= trim_start, bỏ qua nếu trong cut);
        // chữ/media/viền vẫn theo t thật.
        let scene_t = freeze_scene_time_clamped(
            &opts.highlight_regions,
            t,
            trim_start,
            &cuts_norm,
        );
        let desired_idx = ((scene_t - trim_start) * export_fps as f64).floor().max(0.0) as u64;
        while !decoder_eof
            && (src_holder.is_none() || (src_holder_idx as u64) < desired_idx)
        {
            match rx_src.recv_timeout(Duration::from_millis(250)) {
                Ok(Ok(b)) => {
                    src_holder = Some(b);
                    src_holder_idx = next_src_idx as i64;
                    next_src_idx += 1;
                    last_progress = Instant::now();
                }
                Ok(Err(e)) => {
                    read_err = Some(e);
                    break 'export_loop;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    decoder_eof = true;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if export_cancelled() {
                        abort = Some("Đã hủy xuất video.".into());
                        break 'export_loop;
                    }
                    if last_progress.elapsed() > WATCHDOG {
                        abort = Some(
                            "Xuất video bị treo quá 30 giây không tiến triển (decoder không trả frame) nên đã dừng để tránh kẹt cứng. Thử xuất lại; nếu lặp lại, giảm FPS hoặc mức nén."
                                .into(),
                        );
                        break 'export_loop;
                    }
                }
            }
        }
        if src_holder.is_none() {
            break;
        }
        // Nguồn hết sớm hơn dự kiến quá 1s frame xuất: dừng thay vì đóng băng
        // frame cuối kéo dài (lệch nhỏ ở cuối do làm tròn thì giữ frame cuối).
        if decoder_eof
            && (src_holder_idx as u64) < desired_idx
            && total_frames - frame_idx > export_fps as u64
        {
            break;
        }
        let Some(src_buf) = src_holder.as_deref() else {
            break;
        };

        // Chờ buffer trống từ writer; writer chết -> kênh ngắt -> báo lỗi ngay.
        let mut out_buf = loop {
            match rx_free.recv_timeout(Duration::from_millis(250)) {
                Ok(b) => break b,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    abort = Some(
                        "FFmpeg encoder đã dừng giữa chừng khi xuất. Thử xuất lại; nếu lặp lại, giảm FPS hoặc mức nén."
                            .into(),
                    );
                    break 'export_loop;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if export_cancelled() {
                        abort = Some("Đã hủy xuất video.".into());
                        break 'export_loop;
                    }
                    if last_progress.elapsed() > WATCHDOG {
                        abort = Some(
                            "Xuất video bị treo quá 30 giây không tiến triển (encoder không nhận frame) nên đã dừng để tránh kẹt cứng. Thử xuất lại; nếu lặp lại, giảm FPS hoặc mức nén."
                                .into(),
                        );
                        break 'export_loop;
                    }
                }
            }
        };

        let cam = camera_at(&clusters, scene_t, &cam_cfg);

        // 0. Bộ lọc màu (toàn video / đoạn ghi đè / vùng khoanh screen-space):
        //    chỉ tác động frame video nguồn TRƯỚC khi ghép nền/chữ/con trỏ/media.
        let frame_for_screen: &[u8] = if apply_color_filters_to_frame(
            src_buf,
            &mut colored_src_buf,
            dec_w,
            dec_h,
            &opts.color_filter,
            &opts.color_segments,
            &opts.color_regions,
            t,
        ) {
            &colored_src_buf
        } else {
            src_buf
        };

        // 1. Sub-pixel bilinear zoom/pan + nền gradient + bóng đổ + mặt nạ bo góc.
        render_screen_parallel(
            frame_for_screen,
            dec_w,
            dec_h,
            &bg_rgb,
            &mask,
            &mut out_buf,
            canvas_w,
            pad_x,
            pad_y,
            inner_w,
            inner_h,
            &cam,
            n_threads,
        );

        // 1a. Vùng nổi bật: hợp nhất mask mọi vùng đang hiện (dim/blur nền
        // ngoài vùng 1 lần, không cộng dồn) + viền từng vùng (screen space).
        let active_highlight: Vec<&HighlightRegion> = opts
            .highlight_regions
            .iter()
            .filter(|r| r.end > r.start && t >= r.start && t <= r.end)
            .collect();
        draw_highlight_regions(
            &mut out_buf, canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h,
            &mask, &cam, &active_highlight, t,
        );

        // 1b. Vùng mờ dữ liệu nhạy cảm (screen space, bám camera) — vẽ sau
        // vùng nổi bật để che dữ liệu nhạy cảm thắng hiệu ứng làm rõ.
        for region in &opts.blur_regions {
            if region.end > region.start && t >= region.start && t <= region.end {
                draw_blur_region(
                    &mut out_buf, canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h,
                    &mask, &cam, region,
                );
            }
        }

        // 2. Vòng tròn ripple cho tất cả cú click đang kích hoạt (dt >= 0).
        if opts.highlight > 0 {
            for &c in &clicks {
                let dt = scene_t - (c.t as f64 / 1000.0);
                if !(0.0..=RIPPLE_DURATION).contains(&dt) {
                    continue;
                }
                let p = dt / RIPPLE_DURATION;
                let ease = 1.0 - (1.0 - p).powi(3);
                let fade = (1.0 - p).powf(1.35);
                let diameter = highlight_scaled * (0.35 + 1.0 * ease);
                let fx = 0.5 + (c.x - cam.cx_eff) * cam.scale;
                let fy = 0.5 + (c.y - cam.cy_eff) * cam.scale;
                let cx_px = pad_x as f64 + fx * inner_w as f64;
                let cy_px = pad_y as f64 + fy * inner_h as f64;
                draw_ripple_rgb(
                    &mut out_buf,
                    canvas_w,
                    canvas_h,
                    pad_x,
                    pad_y,
                    inner_w,
                    inner_h,
                    &mask,
                    cx_px,
                    cy_px,
                    diameter,
                    fade,
                    parse_hex_color(&opts.highlight_color),
                );
            }
        }

        // 3. Media chèn (ảnh/video) theo thứ tự mảng: trên màn hình + ripple,
        //    dưới con trỏ + chữ. Chỉ đọc frame video khi overlay đang hiện.
        for rt in media_runtimes.iter_mut() {
            if !media_overlay_active(&rt.overlay, t) {
                continue;
            }
            let window_out_start = source_to_output_clamped(rt.overlay.start, &spans);
            let window_out_end = source_to_output_clamped(rt.overlay.end, &spans);
            match media_overlay_fetch_frame(
                rt,
                ffmpeg,
                out_t,
                window_out_start,
                window_out_end,
                export_fps,
                last_progress,
            ) {
                Ok(true) => draw_media_overlay(&mut out_buf, canvas_w, canvas_h, rt),
                Ok(false) => {}
                Err(e) => {
                    abort = Some(e);
                    break 'export_loop;
                }
            }
        }

        // 4. Con trỏ sub-pixel + nhún nhẹ khi click (ẩn ngoài cửa sổ click nếu
        //    chọn; fade/ẩn khi đứng yên quá 1.2s nếu bật cursorHideIdle).
        if let Some(ref sprite) = cursor_sprite {
            let cursor_alpha = cursor_idle_alpha(&cursor_activity, scene_t, opts.cursor_hide_idle);
            if cursor_alpha > 0.004 && cursor_visible_at(&clicks, scene_t, &opts.cursor_visibility) {
            let (cx_raw, cy_raw) = cursor_at(&pointer_moves, &clicks, scene_t, smoothing);
            let fx = 0.5 + (cx_raw - cam.cx_eff) * cam.scale;
            let fy = 0.5 + (cy_raw - cam.cy_eff) * cam.scale;
            if (-0.06..=1.06).contains(&fx) && (-0.06..=1.06).contains(&fy) {
                let ps = press_scale_at(&clicks, scene_t);
                let tip_x = pad_x as f64 + fx * inner_w as f64;
                let tip_y = pad_y as f64 + fy * inner_h as f64;
                draw_cursor_subpixel(
                    &mut out_buf,
                    canvas_w,
                    canvas_h,
                    sprite,
                    CURSOR_SPRITE_SIZE,
                    tip_x,
                    tip_y,
                    cur_base_px * ps,
                    cursor_alpha,
                );
            }
            }
        }

        // 5. Chữ chèn theo thời điểm: nền pill bo góc + chữ, khớp preview.
        for pill in &text_pills {
            if t >= pill.start && t <= pill.end {
                draw_text_pill(&mut out_buf, canvas_w, canvas_h, pill);
            }
        }

        // Gửi frame cho writer không chặn cứng: kiểm tra hủy/watchdog trong lúc chờ.
        let mut pending = out_buf;
        loop {
            match tx_full.try_send(pending) {
                Ok(()) => break,
                Err(mpsc::TrySendError::Full(b)) => {
                    pending = b;
                    if export_cancelled() {
                        abort = Some("Đã hủy xuất video.".into());
                        break 'export_loop;
                    }
                    if last_progress.elapsed() > WATCHDOG {
                        abort = Some(
                            "Xuất video bị treo quá 30 giây không tiến triển (encoder không nhận frame) nên đã dừng để tránh kẹt cứng. Thử xuất lại; nếu lặp lại, giảm FPS hoặc mức nén."
                                .into(),
                        );
                        break 'export_loop;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(mpsc::TrySendError::Disconnected(_)) => {
                    abort = Some(
                        "FFmpeg encoder đã dừng giữa chừng khi xuất. Thử xuất lại; nếu lặp lại, giảm FPS hoặc mức nén."
                            .into(),
                    );
                    break 'export_loop;
                }
            }
        }
        frame_idx += 1;
        last_progress = Instant::now();
        if frame_idx % 5 == 0 || frame_idx >= total_frames {
            // Pha frame tối đa 95%; 97% là pha đóng gói/faststart, 100% khi xong hẳn.
            progress(((frame_idx as f64 / total_frames as f64) * 95.0).min(95.0));
        }
    }

    drop(tx_full);
    drop(rx_src);
    // Giết mọi decoder video chèn ở mọi đường kết thúc (xong/hủy/lỗi/watchdog):
    // chúng có thể đang chặn ở pipe đầy nếu overlay đã hết cửa sổ hiện.
    for rt in media_runtimes.iter_mut() {
        rt.shutdown();
    }
    let mut decoder_stopped_early = false;
    if abort.is_some() {
        // Giết cả hai FFmpeg để writer/reader đang chặn pipe được giải phóng.
        let _ = decoder.kill();
        let _ = encoder.kill();
    } else {
        // Khi đóng băng hình hoặc cắt ripple ở cuối clip, vòng lặp hoàn tất bình thường
        // trước khi decoder chạy tới EOF: đóng decoder chủ động và bỏ qua mã thoát
        // Broken pipe/SIGPIPE của decoder để không tự xóa file đã xuất xong (P0-1).
        if !decoder_eof {
            decoder_stopped_early = true;
            let _ = decoder.kill();
        }
        progress(97.0);
    }
    let writer_res = writer_handle
        .join()
        .unwrap_or_else(|_| Err("Luồng ghi frame gặp lỗi".into()));
    let _ = reader_handle.join();
    // Chờ encoder đóng gói nhưng vẫn hủy được; quá 60s ở pha cuối cũng không treo.
    let enc_deadline = Instant::now() + Duration::from_secs(60);
    let enc_status = loop {
        match encoder.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if abort.is_none() && export_cancelled() {
                    abort = Some("Đã hủy xuất video.".into());
                    let _ = encoder.kill();
                    let _ = decoder.kill();
                } else if abort.is_none() && Instant::now() > enc_deadline {
                    abort = Some(
                        "FFmpeg đóng gói video quá 60 giây không xong nên đã dừng để tránh kẹt cứng."
                            .into(),
                    );
                    let _ = encoder.kill();
                    let _ = decoder.kill();
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(_) => break None,
        }
    };
    let dec_status = decoder.wait().ok();
    let dec_err = dec_err_thread.join().unwrap_or_default();
    let enc_err = enc_err_thread.join().unwrap_or_default();

    if let Some(msg) = abort {
        let _ = std::fs::remove_file(&out_path);
        let tail = enc_err.trim();
        if !tail.is_empty() && !msg.starts_with("Đã hủy") {
            let tail: String = tail.chars().rev().take(300).collect::<String>().chars().rev().collect();
            return Err(format!("{msg} Chi tiết FFmpeg: {tail}"));
        }
        return Err(msg);
    }
    if let Some(e) = read_err {
        let _ = std::fs::remove_file(&out_path);
        return Err(e);
    }
    if let Err(e) = writer_res {
        let _ = std::fs::remove_file(&out_path);
        let tail = enc_err.trim();
        if tail.is_empty() {
            return Err(e);
        }
        let tail: String = tail.chars().rev().take(300).collect::<String>().chars().rev().collect();
        return Err(format!("{e} Chi tiết FFmpeg: {tail}"));
    }
    if !decoder_stopped_early && dec_status.map(|s| !s.success()).unwrap_or(true) {
        let _ = std::fs::remove_file(&out_path);
        return Err(format!("FFmpeg giải mã lỗi: {}", dec_err.trim()));
    }
    if enc_status.map(|s| !s.success()).unwrap_or(true) {
        let _ = std::fs::remove_file(&out_path);
        return Err(format!("FFmpeg xuất lỗi: {}", enc_err.trim()));
    }
    if frame_idx == 0 {
        let _ = std::fs::remove_file(&out_path);
        return Err("Không đọc được khung hình nào từ video nguồn.".into());
    }
    progress(100.0);

    Ok(out_path.to_string_lossy().to_string())
}

fn read_exact_or_eof<R: Read>(r: &mut R, buf: &mut [u8]) -> Result<bool, String> {
    let mut filled = 0usize;
    while filled < buf.len() {
        match r.read(&mut buf[filled..]) {
            Ok(0) => {
                if filled == 0 {
                    return Ok(false);
                }
                return Ok(false);
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("Đọc frame từ FFmpeg lỗi: {e}")),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod ripple_blur_key_tests {
    use super::*;

    #[test]
    fn cuts_normalize_kept_and_map() {
        let cuts = vec![
            CutRange { id: 1, start: 4.0, end: 7.0 },
            CutRange { id: 2, start: 6.5, end: 8.0 },
            CutRange { id: 3, start: 20.0, end: 21.0 },
        ];
        let norm = normalize_cuts(&cuts, 0.0, 12.0);
        assert_eq!(norm, vec![(4.0, 8.0)]);
        let kept = kept_segments(0.0, 12.0, &norm);
        assert_eq!(kept, vec![(0.0, 4.0), (8.0, 12.0)]);
        let spans = speed_spans(0.0, 12.0, &norm, 1.0, &[]);
        assert_eq!(output_duration(&spans), 8.0);
        assert_eq!(source_to_output(2.0, &spans), Some(2.0));
        assert_eq!(source_to_output(6.0, &spans), None);
        assert_eq!(source_to_output(10.0, &spans), Some(6.0));
        assert_eq!(output_to_source(6.0, &spans), Some(10.0));
        assert!(in_cut(5.0, &norm));
        assert!(!in_cut(8.0, &norm));
    }

    #[test]
    fn speed_global_segment_override_and_cut() {
        let seg = |id: i64, start: f64, end: f64, speed: f64| SpeedSegment {
            id,
            start,
            end,
            speed,
        };
        // Toàn cục 2x: 12s -> 6s.
        let spans = speed_spans(0.0, 12.0, &[], 2.0, &[]);
        assert_eq!(output_duration(&spans), 6.0);
        assert_eq!(output_to_source(3.0, &spans), Some(6.0));
        // Đoạn 4-8 ở 2x (toàn cục 1x): 4 + 2 + 4 = 10s; đoạn ghi đè toàn cục.
        let spans = speed_spans(0.0, 12.0, &[], 1.0, &[seg(1, 4.0, 8.0, 2.0)]);
        assert_eq!(output_duration(&spans), 10.0);
        assert_eq!(source_to_output(6.0, &spans), Some(5.0));
        assert_eq!(output_to_source(5.0, &spans), Some(6.0));
        let spans = speed_spans(0.0, 12.0, &[], 4.0, &[seg(1, 4.0, 8.0, 0.5)]);
        assert_eq!(output_duration(&spans), 1.0 + 8.0 + 1.0);
        // Cắt 4-7 + đoạn 8-12 ở 2x: giữ 0-4 (4s) + 7-8 (1s) + 8-12 (2s) = 7s.
        let cuts = normalize_cuts(&[CutRange { id: 1, start: 4.0, end: 7.0 }], 0.0, 12.0);
        let spans = speed_spans(0.0, 12.0, &cuts, 1.0, &[seg(2, 8.0, 12.0, 2.0)]);
        assert_eq!(output_duration(&spans), 7.0);
        assert_eq!(source_to_output(5.0, &spans), None);
        assert_eq!(source_to_output(10.0, &spans), Some(6.0));
        assert_eq!(output_to_source(6.0, &spans), Some(10.0));
        // Kẹp: mốc trong đoạn cắt -> điểm nối ripple (4s xuất).
        assert_eq!(source_to_output_clamped(5.5, &spans), 4.0);
        // Chồng nhau: đoạn thêm sau thắng, đoạn cũ bị tách quanh nó.
        let norm = normalize_speed_segments(&[seg(1, 0.0, 10.0, 2.0), seg(2, 4.0, 6.0, 4.0)]);
        assert_eq!(norm, vec![(0.0, 4.0, 2.0), (4.0, 6.0, 4.0), (6.0, 10.0, 2.0)]);
        // Kẹp tốc độ + atempo nối chuỗi trong [0.5, 2].
        assert_eq!(clamp_speed(99.0), 4.0);
        assert_eq!(clamp_speed(0.01), 0.5);
        assert_eq!(atempo_chain(1.0), "");
        assert_eq!(atempo_chain(4.0), ",atempo=2.0000,atempo=2.0000");
        assert_eq!(atempo_chain(0.5), ",atempo=0.5000");
        assert_eq!(atempo_chain(1.5), ",atempo=1.5000");
    }

    #[test]
    fn blur_pixelate_averages_checkerboard() {
        // Bàn cờ đen/trắng 64x64, pixelate block lớn -> xám đều.
        let (w, h) = (64usize, 64usize);
        let mut out = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                let v = if (x + y) % 2 == 0 { 255 } else { 0 };
                let i = (y * w + x) * 3;
                out[i] = v;
                out[i + 1] = v;
                out[i + 2] = v;
            }
        }
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let region = BlurRegion {
            id: 1, start: 0.0, end: 1.0, x: 0.0, y: 0.0, w: 1.0, h: 1.0,
            strength: 32.0, mode: "pixelate".into(),
        };
        let mask = vec![255u8; w * h];
        draw_blur_region(&mut out, w, h, 0, 0, w, h, &mask, &cam, &region);
        let mid = out[(32 * w + 32) * 3];
        assert!((100..=155).contains(&mid), "pixelate phải ra xám, got {mid}");
    }

    #[test]
    fn keystroke_overlays_merge_repeats() {
        let mk = |t: u64, key: &str| CursorEvent {
            t, x: 0.5, y: 0.5, kind: "key".into(), key: Some(key.into()),
        };
        let overlays = keystroke_overlays(
            &[mk(1000, "Ctrl+S"), mk(1800, "Ctrl+S"), mk(5000, "Ctrl+Z")],
            30.0,
            0.0,
            10.0,
            &[],
        );
        assert_eq!(overlays.len(), 2);
        assert_eq!(overlays[0].text, "Ctrl+S");
        assert!((overlays[0].end - 3.2).abs() < 1e-9);
        assert!((overlays[0].bg_alpha - 0.82).abs() < 1e-9);
    }

    #[test]
    fn keystroke_overlays_truncate_overlap_and_filter_cuts() {
        let mk = |t: u64, key: &str| CursorEvent {
            t, x: 0.5, y: 0.5, kind: "key".into(), key: Some(key.into()),
        };
        // P1-10: Ctrl+C lúc 1.0s và Ctrl+V lúc 1.5s -> cắt end của Ctrl+C về 1.5s;
        // Ctrl+X lúc 4.5s trong đoạn cắt [3.0, 5.0] phải bị loại bỏ.
        let overlays = keystroke_overlays(
            &[mk(1000, "Ctrl+C"), mk(1500, "Ctrl+V"), mk(4500, "Ctrl+X"), mk(6000, "Ctrl+A")],
            30.0,
            0.0,
            10.0,
            &[(3.0, 5.0)],
        );
        assert_eq!(overlays.len(), 3);
        assert_eq!(overlays[0].text, "Ctrl+C");
        assert!((overlays[0].end - 1.5).abs() < 1e-9, "phải cắt end về 1.5s để không chồng chữ");
        assert_eq!(overlays[1].text, "Ctrl+V");
        assert!((overlays[1].start - 1.5).abs() < 1e-9);
        assert_eq!(overlays[2].text, "Ctrl+A");
    }

    #[test]
    fn cursor_ignores_key_events_at_center() {
        // P1-5: event kind="key" ở (0.5, 0.5) không được làm chuột giật về giữa màn hình
        // và không được đánh thức cursor_activity_times.
        let events = vec![
            CursorEvent { t: 0, x: 0.1, y: 0.1, kind: "move".into(), key: None },
            CursorEvent { t: 1000, x: 0.5, y: 0.5, kind: "key".into(), key: Some("Ctrl+S".into()) },
            CursorEvent { t: 2000, x: 0.1, y: 0.1, kind: "move".into(), key: None },
        ];
        let (x, y) = cursor_at(&events, &[], 1.0, 0.5);
        assert!((x - 0.1).abs() < 1e-6 && (y - 0.1).abs() < 1e-6, "got ({x},{y})");
        let act = cursor_activity_times(&events);
        assert_eq!(act, vec![0.0], "event key không được tính là hoạt động chuột");
    }

    #[test]
    fn gif_source_resolution_is_capped_at_720p() {
        // P1-4: GIF với resolution = "source" phải kẹp cạnh ngắn <= 720 cho mọi tỉ lệ.
        for ratio in [
            AspectRatio::Original,
            AspectRatio::Ratio16x9,
            AspectRatio::Ratio9x16,
            AspectRatio::Ratio1x1,
        ] {
            let (cw, ch, _, _, _, _) =
                compute_layout(1920, 1080, 5.0, ratio, ExportFormat::Gif, "source");
            let short_edge = cw.min(ch);
            assert!(
                short_edge <= 720,
                "GIF source ở {ratio:?} vượt 720p: {cw}x{ch}"
            );
        }
    }

    #[test]
    fn cursor_dot_sprite_has_round_shadow_not_arrow() {
        // P2-4: style "dot" không được vẽ bóng hình đuôi mũi tên ở (gx=14, gy=26).
        let sprite = build_macos_cursor_sprite(128, "dot");
        let px = (14.0 / 32.0 * 128.0) as usize;
        let py = (26.0 / 32.0 * 128.0) as usize;
        let alpha = sprite[(py * 128 + px) * 4 + 3];
        assert_eq!(alpha, 0, "đuôi mũi tên không được có bóng ở style dot, alpha={alpha}");
    }

    #[test]
    fn drawtext_path_escapes_single_quotes() {
        // P2-7: đường dẫn có dấu nháy đơn không làm vỡ cú pháp single-quoted filter.
        let esc = escape_drawtext_path(Path::new("C:\\Users\\O'Brien\\a:b.txt"));
        assert_eq!(esc, "C\\:/Users/O'\\''Brien/a\\:b.txt");
    }

    fn hl_region() -> HighlightRegion {
        HighlightRegion {
            id: 1, start: 2.0, end: 5.0,
            x: 0.25, y: 0.25, w: 0.5, h: 0.5,
            blur_enabled: true, blur_strength: 8.0,
            dim_enabled: true, dim_color: "#000000".into(), dim_opacity: 0.5,
            border_color: "#ff0000".into(), border_width: 4.0, border_radius: 6.0,
            border_style: "solid".into(), freeze_frame: false,
        }
    }

    #[test]
    fn highlight_keeps_inside_sharp_dims_and_borders_outside() {
        // Canvas 128x128, vùng chọn giữa 64x64. Trong vùng: trắng nguyên vẹn
        // (trừ viền đỏ ở mép); ngoài vùng: phủ đen 50% -> xám ~128.
        let (w, h) = (128usize, 128usize);
        let mut out = vec![255u8; w * h * 3];
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let mask = vec![255u8; w * h];
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&hl_region()], 3.5);
        let px = |x: usize, y: usize| {
            let i = (y * w + x) * 3;
            [out[i], out[i + 1], out[i + 2]]
        };
        assert_eq!(px(64, 64), [255, 255, 255], "tâm vùng chọn phải giữ nét");
        let corner = px(4, 4);
        assert!(
            corner.iter().all(|&v| (110..=145).contains(&v)),
            "ngoài vùng phải tối đi ~50%, got {corner:?}"
        );
        // Viền dày 4px ở thang 1280 -> 4*128/1280 = 0.4 -> tối thiểu 1px tại mép vùng (32,64).
        assert_eq!(px(33, 64), [255, 0, 0], "mép vùng phải là viền đỏ");
    }

    #[test]
    fn highlight_border_alpha_not_accumulated_and_respects_screen_mask() {
        // P1-2: viền dày 8px ở canvas 1280 (t_px = 8) tại fade ~ 0.2 trên nền đen
        // chỉ blend đúng 1 lần -> kênh R nằm quanh ~51 (20% của 255), không vọt >100.
        let (w, h) = (1280usize, 200usize);
        let mut out = vec![0u8; w * h * 3];
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let mut region = hl_region();
        region.start = 2.0;
        region.end = 5.0;
        region.x = 0.2;
        region.y = 0.2;
        region.w = 0.6;
        region.h = 0.6;
        region.blur_enabled = false;
        region.dim_enabled = false;
        region.border_width = 8.0;
        region.border_radius = 0.0;
        region.border_color = "#ff0000".into();
        // Tại t = 2.013 -> q = 0.013/0.18 = 0.0722 -> alpha = 1 - (1-q)^3 ≈ 0.201.
        let t_fade = 2.013;
        let alpha = highlight_fade_alpha(&region, t_fade);
        assert!((alpha - 0.20).abs() < 0.02, "alpha={alpha}");
        let mask = build_rounded_mask(w, h, 24.0);
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&region], t_fade);
        // Điểm giữa cạnh trên viền: y = 40..48, x = 640
        let r_val = out[(44 * w + 640) * 3];
        assert!(
            (40..=65).contains(&r_val),
            "viền alpha ~0.2 không được cộng dồn, expected ~51, got {r_val}"
        );

        // P1-9: góc bo tròn màn hình (0, 0) nơi mask == 0 không bị dim/blur đè lên.
        let mut out2 = vec![120u8; 200 * 200 * 3];
        let mask2 = build_rounded_mask(200, 200, 24.0);
        assert_eq!(mask2[0], 0);
        let mut hl2 = hl_region();
        hl2.dim_enabled = true;
        hl2.dim_opacity = 0.8;
        draw_highlight_regions(&mut out2, 200, 200, 0, 0, 200, 200, &mask2, &cam, &[&hl2], 3.5);
        assert_eq!(out2[0], 120, "góc ngoài bo tròn màn hình phải giữ nguyên màu nền sau highlight");
        let blur_corner = BlurRegion {
            id: 1, start: 0.0, end: 5.0, x: 0.0, y: 0.0, w: 0.5, h: 0.5,
            strength: 12.0, mode: "blur".into(),
        };
        draw_blur_region(&mut out2, 200, 200, 0, 0, 200, 200, &mask2, &cam, &blur_corner);
        assert_eq!(out2[0], 120, "góc ngoài bo tròn màn hình phải giữ nguyên màu nền sau blur");
    }

    #[test]
    fn highlight_zoom_clip_does_not_draw_fake_edge_border() {
        // P1-9: vùng nổi bật kéo ra ngoài mép trái khi zoom -> không vẽ viền giả dọc x=0.
        let (w, h) = (200usize, 200usize);
        let mut out = vec![100u8; w * h * 3];
        let mask = vec![255u8; w * h];
        let cam = CameraState {
            k: 1.0, scale: 2.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.25, top: 0.25, view_w: 0.5,
        };
        let mut region = hl_region();
        region.x = 0.1; // fx0 = 0.5 + (0.1 - 0.5)*2 = -0.3 (ngoài khung trái)
        region.y = 0.35;
        region.w = 0.4; // fx1 = 0.5 + (0.5 - 0.5)*2 = 0.5 (giữa khung)
        region.h = 0.3;
        region.dim_enabled = false;
        region.blur_enabled = false;
        region.border_width = 8.0;
        region.border_radius = 0.0;
        region.border_color = "#ff0000".into();
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&region], 3.5);
        // Cạnh trái x=0, y=100 phải là nền 100 (không có viền đỏ giả).
        let left_edge = [out[(100 * w + 1) * 3], out[(100 * w + 1) * 3 + 1], out[(100 * w + 1) * 3 + 2]];
        assert_eq!(left_edge, [100, 100, 100], "không được vẽ viền giả dọc mép trái khi bị zoom cắt");
    }

    #[test]
    fn highlight_no_blur_no_dim_only_border() {
        // Tắt blur + độ đậm 0: nền ngoài vùng nguyên vẹn, chỉ còn viền.
        let (w, h) = (128usize, 128usize);
        let mut out = vec![200u8; w * h * 3];
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let mut region = hl_region();
        region.blur_enabled = false;
        region.dim_enabled = false;
        region.dim_opacity = 0.0;
        region.border_style = "dashed".into();
        let mask = vec![255u8; w * h];
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&region], 3.5);
        let px = |x: usize, y: usize| out[(y * w + x) * 3];
        assert_eq!(px(4, 4), 200, "ngoài vùng không được đổi khi tắt blur + dim");
        assert_eq!(px(64, 64), 200);
        // Nét đứt: đầu cạnh trên có viền, đoạn hở sau dash thì không.
        assert_eq!(out[(33 * w + 33) * 3], 255, "đầu nét đứt phải có viền đỏ (R=255)");
        assert_eq!(px(32 + 8, 33), 200, "khe nét đứt phải trống");
    }

    #[test]
    fn highlight_blur_softens_outside_checkerboard() {
        // Bàn cờ ngoài vùng + blur mạnh, không dim: ngoài vùng thành xám đều,
        // trong vùng vẫn giữ bàn cờ tương phản cao.
        let (w, h) = (128usize, 128usize);
        let mut out = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                let v = if (x + y) % 2 == 0 { 255 } else { 0 };
                let i = (y * w + x) * 3;
                out[i] = v;
                out[i + 1] = v;
                out[i + 2] = v;
            }
        }
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let mut region = hl_region();
        region.blur_strength = 40.0;
        region.dim_enabled = false;
        region.dim_opacity = 0.0;
        region.border_width = 0.0;
        let mask = vec![255u8; w * h];
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&region], 3.5);
        let outside = out[(8 * w + 8) * 3];
        assert!((90..=165).contains(&outside), "nền ngoài phải mờ thành xám, got {outside}");
        let inside_a = out[(64 * w + 64) * 3];
        let inside_b = out[(64 * w + 65) * 3];
        assert!(
            (inside_a as i32 - inside_b as i32).abs() > 200,
            "trong vùng phải giữ tương phản gốc {inside_a}/{inside_b}"
        );
    }


    #[test]
    fn highlight_two_regions_dim_not_cumulative_and_fade() {
        // 2 vùng cùng dim 55%: nền ngoài cả hai chỉ tối 55% (hợp nhất mask),
        // không cộng dồn thành ~80%.
        let (w, h) = (128usize, 128usize);
        let mut out = vec![255u8; w * h * 3];
        let cam = CameraState {
            k: 0.0, scale: 1.0, cx_eff: 0.5, cy_eff: 0.5,
            left: 0.0, top: 0.0, view_w: 1.0,
        };
        let mut a = hl_region();
        a.blur_enabled = false;
        a.dim_opacity = 0.55;
        a.border_width = 0.0;
        let mut b = a.clone();
        b.id = 2;
        b.x = 0.55;
        let mask = vec![255u8; w * h];
        draw_highlight_regions(&mut out, w, h, 0, 0, w, h, &mask, &cam, &[&a, &b], 3.5);
        let corner = out[(4 * w + 4) * 3];
        assert!((105..=125).contains(&corner), "dim 55% một lần -> ~115, got {corner}");
        // Fade: đầu vùng alpha nhỏ, giữa vùng = 1, cuối vùng nhỏ dần.
        assert!(highlight_fade_alpha(&a, 2.0) < 0.05);
        assert_eq!(highlight_fade_alpha(&a, 3.5), 1.0);
        assert!(highlight_fade_alpha(&a, 4.99) < 0.2);
        assert_eq!(highlight_fade_alpha(&a, 5.5), 0.0);
    }

    #[test]
    fn freeze_scene_time_and_mouse_zoom_gate() {
        let mut region = hl_region();
        // Mặc định chạy tiếp: scene time = t thật.
        assert_eq!(freeze_scene_time(&[region.clone()], 3.5), 3.5);
        region.freeze_frame = true;
        assert_eq!(freeze_scene_time(&[region.clone()], 3.5), 2.0, "đóng băng tại start");
        assert_eq!(freeze_scene_time(&[region.clone()], 5.0), 5.0, "hết vùng thì chạy tiếp");
        assert_eq!(freeze_scene_time(&[region.clone()], 1.0), 1.0);

        // P1-3: r.start < trim_start được kẹp lên trim_start; 2 vùng chồng đảo thứ tự
        // chọn vùng bắt đầu sớm hơn để không giật lùi; r.start trong đoạn cắt bị bỏ qua.
        let mut a = region.clone();
        a.id = 10;
        a.start = 3.0;
        a.end = 5.0;
        let mut b = region.clone();
        b.id = 11;
        b.start = 2.0;
        b.end = 6.0;
        // Thứ tự mảng [A(3..5), B(2..6)]: tại t=3.5 chọn 2.0 (sớm nhất) để đơn điệu!
        assert_eq!(freeze_scene_time_clamped(&[a.clone(), b.clone()], 3.5, 0.0, &[]), 2.0);
        // Kẹp theo trim_start = 2.5 -> trả 2.5 thay vì 2.0.
        assert_eq!(freeze_scene_time_clamped(&[b.clone()], 3.5, 2.5, &[]), 2.5);
        // r.start nằm trong đoạn cắt [1.5, 2.5] -> bỏ qua freeze, trả t thật 3.5.
        assert_eq!(freeze_scene_time_clamped(&[b], 3.5, 0.0, &[(1.5, 2.5)]), 3.5);

        // Tick zoom chuột tắt -> không cụm zoom nào; bật -> như cũ.
        let events = vec![CursorEvent {
            t: 2000, x: 0.5, y: 0.5, kind: "click".into(), key: None,
        }];
        let cfg = CameraConfig::default();
        assert!(zoom_clusters(&events, &cfg, false).is_empty());
        assert_eq!(zoom_clusters(&events, &cfg, true).len(), 1);
    }
}

#[cfg(test)]
mod pill_gradient_tests {
    use super::*;

    #[test]
    fn text_pill_corners_rounded_not_square() {
        let (w, h) = (200usize, 100usize);
        // Lớp chữ cắt gọn đúng bbox (60..=139, 40..=59) -> 80x20x4 bytes.
        let (bw, bh) = (80usize, 20usize);
        let rgba = vec![255u8; bw * bh * 4];
        let pill = TextPill {
            start: 0.0,
            end: 1.0,
            rgba,
            bbox: (60, 40, 139, 59),
            font_px: 40.0,
            bg_enabled: true,
            bg_rgb: (0.0, 0.0, 0.0),
            bg_radius_em: 0.3,
            bg_alpha: 0.45,
            pad_x_em: 0.45,
        };
        assert_eq!(pill.rgba.len(), bw * bh * 4);
        let mut out = vec![200u8; w * h * 3];
        draw_text_pill(&mut out, w, h, &pill);
        let px = |x: usize, y: usize| out[(y * w + x) * 3];
        // Góc pill (ngoài bán kính bo) giữ nguyên nền — không vuông góc.
        assert_eq!(px(43, 29), 200);
        // Cạnh giữa pill bị tối đi đúng alpha 0.45.
        assert_eq!(px(100, 29), 110);
        // Chữ trắng phủ lên giữa.
        assert_eq!(px(100, 50), 255);
    }

    #[test]
    fn gradient_parser_multi_stop_with_percents() {
        let stops = parse_css_gradient(
            "linear-gradient(135deg,#1e1b4b 0%,#4338ca 35%,#9333ea 70%,#db2777 100%)",
        );
        assert_eq!(stops.len(), 4);
        assert_eq!(stops[0], (0.0, [0x1e, 0x1b, 0x4b]));
        assert_eq!(stops[3], (1.0, [0xdb, 0x27, 0x77]));
        assert_eq!(sample_gradient(&stops, 0.35), [0x43, 0x38, 0xca]);
    }

    #[test]
    fn bg_presets_embed_valid_png_bytes() {
        let png_sig = b"\x89PNG\r\n\x1a\n";
        for id in [
            "ocean-amber",
            "sunset-coral",
            "forest-mist",
            "violet-dream",
            "desert-sand",
            "midnight-aurora",
        ] {
            let bytes = bg_preset_bytes(id).expect("preset id must exist");
            assert!(bytes.len() > 10_000, "preset {id} png unexpectedly small");
            assert_eq!(&bytes[..8], png_sig, "preset {id} must be PNG");
        }
        assert!(bg_preset_bytes("").is_none());
        assert!(bg_preset_bytes("unknown-id").is_none());
    }

    #[test]
    fn run_export_succeeds_with_end_freeze_frame_and_end_ripple_cut() {
        // P0-1: Tự sinh clip mẫu 4s bằng FFmpeg trong temp dir rồi kiểm tra
        // run_export không tự xóa file thành phẩm khi:
        // (a) vùng nổi bật bật freeze_frame chạm cuối clip [2.5, 4.0], và
        // (b) cắt ripple phần cuối clip [2.5, 4.0].
        let ffmpeg = PathBuf::from(
            std::env::var("FFMPEG_PATH").unwrap_or_else(|_| "/usr/bin/ffmpeg".to_string()),
        );
        if !ffmpeg.exists() {
            return;
        }
        let dir = std::env::temp_dir().join(format!(
            "ssr-p01-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let sample = dir.join("sample4s.mp4");
        let st = crate::hidden_command(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
            ])
            .arg(&sample)
            .status()
            .expect("spawn ffmpeg sample");
        assert!(st.success(), "tạo clip mẫu 4s thất bại");

        // (a) freeze_frame [2.5, 4.0] chạm cuối clip
        let mut opts_freeze = ExportOptions::default();
        opts_freeze.fps = Some(15);
        opts_freeze.compression = "light".into();
        opts_freeze.highlight_regions = vec![HighlightRegion {
            id: 1,
            start: 2.5,
            end: 4.0,
            x: 0.2,
            y: 0.2,
            w: 0.5,
            h: 0.5,
            blur_enabled: false,
            blur_strength: 12.0,
            dim_enabled: true,
            dim_color: "#000000".into(),
            dim_opacity: 0.5,
            border_color: "#35a7ff".into(),
            border_width: 2.0,
            border_radius: 6.0,
            border_style: "solid".into(),
            freeze_frame: true,
        }];
        let out_a = run_export(
            &ffmpeg,
            &dir,
            sample.to_string_lossy().to_string(),
            Vec::new(),
            opts_freeze,
            &|_| {},
        )
        .expect("P0-1(a): run_export với freezeFrame chạm cuối clip phải thành công");
        assert!(PathBuf::from(&out_a).is_file(), "file xuất (a) phải tồn tại");
        assert!(std::fs::metadata(&out_a).unwrap().len() > 1000);

        // (b) ripple cut [2.5, 4.0] bỏ phần cuối clip
        let mut opts_cut = ExportOptions::default();
        opts_cut.fps = Some(15);
        opts_cut.compression = "light".into();
        opts_cut.cut_ranges = vec![CutRange {
            id: 2,
            start: 2.5,
            end: 4.0,
        }];
        let out_b = run_export(
            &ffmpeg,
            &dir,
            sample.to_string_lossy().to_string(),
            Vec::new(),
            opts_cut,
            &|_| {},
        )
        .expect("P0-1(b): run_export với cut ripple chạm cuối clip phải thành công");
        assert!(PathBuf::from(&out_b).is_file(), "file xuất (b) phải tồn tại");
        assert!(std::fs::metadata(&out_b).unwrap().len() > 1000);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn color_filter_math_bounds_segment_override_and_region_order() {
        // 1. Gốc (identity) giữ nguyên pixel mọi giá trị.
        let id_m = color_grade_matrix(&ColorGrade::default());
        assert_eq!(apply_color_matrix_rgb(123, 45, 200, &id_m), [123, 45, 200]);

        // 2. Sáng tăng/giảm + kẹp biên 0/255.
        let bright = color_grade_matrix(&ColorGrade { brightness: 50.0, ..Default::default() });
        assert_eq!(apply_color_matrix_rgb(100, 100, 100, &bright), [151, 151, 151]);
        assert_eq!(apply_color_matrix_rgb(240, 240, 240, &bright), [255, 255, 255]);
        let dark = color_grade_matrix(&ColorGrade { brightness: -100.0, ..Default::default() });
        assert_eq!(apply_color_matrix_rgb(50, 50, 50, &dark), [0, 0, 0]);

        // 3. Tương phản (+100 -> 2x quanh 0.5): 192 -> 255, 64 -> 0, 128 (0.502) -> 129.
        let hi_c = color_grade_matrix(&ColorGrade { contrast: 100.0, ..Default::default() });
        assert_eq!(apply_color_matrix_rgb(192, 64, 128, &hi_c), [255, 0, 129]);

        // 4. Bão hòa -100 -> xám thuần (R == G == B).
        let bw = color_grade_matrix(&ColorGrade { saturation: -100.0, ..Default::default() });
        let g_px = apply_color_matrix_rgb(200, 100, 50, &bw);
        assert_eq!(g_px[0], g_px[1]);
        assert_eq!(g_px[1], g_px[2]);

        // 5. Ấm (+50) tăng R, giảm B; Lạnh (-50) giảm R, tăng B.
        let warm = color_grade_matrix(&ColorGrade { temperature: 50.0, ..Default::default() });
        let w_px = apply_color_matrix_rgb(128, 128, 128, &warm);
        assert!(w_px[0] > w_px[1] && w_px[1] > w_px[2], "warm={w_px:?}");
        let cool = color_grade_matrix(&ColorGrade { temperature: -50.0, ..Default::default() });
        let c_px = apply_color_matrix_rgb(128, 128, 128, &cool);
        assert!(c_px[2] > c_px[1] && c_px[1] > c_px[0], "cool={c_px:?}");

        // 6. Sepia (brightness=4, contrast=10, saturation=-100, temperature=65):
        // mọi màu kể cả xanh dương thuần chuyển sang tông nâu ấm R > G > B.
        let sepia = color_grade_matrix(&ColorGrade {
            preset: "sepia".into(),
            brightness: 4.0,
            contrast: 10.0,
            saturation: -100.0,
            temperature: 65.0,
        });
        let s_mid = apply_color_matrix_rgb(128, 128, 128, &sepia);
        assert!(s_mid[0] > s_mid[1] && s_mid[1] > s_mid[2], "sepia mid={s_mid:?}");
        let s_blue = apply_color_matrix_rgb(0, 0, 255, &sepia);
        assert!(s_blue[0] > s_blue[1] && s_blue[1] > s_blue[2], "sepia blue={s_blue:?}");

        // 7. Đoạn thời gian GHI ĐÈ toàn video (không cộng dồn).
        let global = ColorGrade { brightness: 50.0, ..Default::default() };
        let segs = vec![ColorSegment {
            id: 1,
            start: 2.0,
            end: 5.0,
            brightness: -50.0,
            ..Default::default()
        }];
        assert_eq!(effective_color_at(1.0, &global, &segs).brightness, 50.0);
        assert_eq!(effective_color_at(3.0, &global, &segs).brightness, -50.0);
        assert_eq!(effective_color_at(5.0, &global, &segs).brightness, 50.0);

        // 8. Vùng khoanh: chỉ áp trong [start, end] và trong hình chữ nhật;
        //    áp TRÊN cơ sở; nhiều vùng chồng áp tuần tự theo thứ tự danh sách.
        let (w, h) = (10usize, 10usize);
        let src = vec![100u8; w * h * 3];
        let mut dst = Vec::new();
        let regs = vec![
            ColorRegion {
                id: 1, start: 1.0, end: 4.0, x: 0.2, y: 0.2, w: 0.6, h: 0.6,
                brightness: 50.0, ..Default::default()
            },
            ColorRegion {
                id: 2, start: 1.0, end: 4.0, x: 0.4, y: 0.4, w: 0.4, h: 0.4,
                saturation: -100.0, temperature: 50.0, ..Default::default()
            },
        ];
        // Ngoài [start, end] (t=0.5) và global Gốc -> trả false (không sửa gì).
        assert!(!apply_color_filters_to_frame(&src, &mut dst, w, h, &ColorGrade::default(), &[], &regs, 0.5));
        // Trong [start, end] (t=2.0) với global brightness = +25:
        let g25 = ColorGrade { brightness: 25.0, ..Default::default() };
        assert!(apply_color_filters_to_frame(&src, &mut dst, w, h, &g25, &[], &regs, 2.0));
        let px = |x: usize, y: usize| {
            let i = (y * w + x) * 3;
            [dst[i], dst[i + 1], dst[i + 2]]
        };
        // Ngoài mọi vùng (0, 0): chỉ có global +25 (+26 từ 100 -> 126).
        let p_out = px(0, 0);
        assert_eq!(p_out, apply_color_matrix_rgb(100, 100, 100, &color_grade_matrix(&g25)));
        // Chỉ trong vùng 1 (2, 2): global +25 rồi vùng 1 +50.
        let m_r1 = color_grade_matrix(&ColorGrade { brightness: 50.0, ..Default::default() });
        let exp_r1 = apply_color_matrix_rgb(p_out[0], p_out[1], p_out[2], &m_r1);
        assert_eq!(px(2, 2), exp_r1);
        // Trong cả vùng 1 và vùng 2 (5, 5): áp vùng 1 trước, rồi vùng 2 sau.
        let m_r2 = color_grade_matrix(&ColorGrade { saturation: -100.0, temperature: 50.0, ..Default::default() });
        let exp_r12 = apply_color_matrix_rgb(exp_r1[0], exp_r1[1], exp_r1[2], &m_r2);
        assert_eq!(px(5, 5), exp_r12);
    }
}
