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
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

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
}

impl Default for CameraConfig {
    fn default() -> Self {
        Self {
            zoom: 1.65,
            zoom_in: 1.0,
            zoom_out: 1.35,
            hold: 1.8,
            stability: 0.75,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportQuality {
    High,
    Balanced,
    Small,
}

impl ExportQuality {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.unwrap_or("balanced").trim().to_lowercase().as_str() {
            "high" => Self::High,
            "small" => Self::Small,
            _ => Self::Balanced,
        }
    }

    pub fn x264_crf_preset(self) -> (&'static str, &'static str) {
        match self {
            Self::High => ("18", "medium"),
            Self::Balanced => ("23", "fast"),
            Self::Small => ("28", "veryfast"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorStyle {
    Mac,
    Windows,
    Dot,
    Ring,
}

impl CursorStyle {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.unwrap_or("mac").trim().to_lowercase().as_str() {
            "windows" => Self::Windows,
            "dot" => Self::Dot,
            "ring" => Self::Ring,
            _ => Self::Mac,
        }
    }

    pub fn hotspot(self) -> (f64, f64) {
        match self {
            Self::Mac | Self::Windows => (0.125, 0.078125),
            Self::Dot | Self::Ring => (0.5, 0.5),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorVisibility {
    Always,
    ClickOnly,
}

impl CursorVisibility {
    pub fn from_str_opt(s: Option<&str>) -> Self {
        match s.unwrap_or("always").trim().to_lowercase().as_str() {
            "click-only" | "click_only" | "clickonly" => Self::ClickOnly,
            _ => Self::Always,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TextOverlay {
    pub id: String,
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub x: f64,
    pub y: f64,
    pub font_size: f64,
    pub color: String,
    pub bg: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ExportProgress {
    pub percent: u8,
    pub frame: u64,
    pub total_frames: u64,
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
    pub fps: Option<u32>,
    pub quality: ExportQuality,
    pub cursor_style: CursorStyle,
    pub cursor_size: f64,
    pub highlight_color: String,
    pub cursor_visibility: CursorVisibility,
    pub text_overlays: Vec<TextOverlay>,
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

        let ideal_start = pt.t - pan_dur * 0.48;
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
    let lead_in = (cfg.zoom_in * 0.45).min(0.55);
    let min_rest = 0.25;
    let mut clusters: Vec<ZoomCluster> = Vec::new();

    for c in events.iter().filter(|e| e.kind == "click") {
        let ct = c.t as f64 / 1000.0;
        let next_enter_start = (ct - lead_in).max(0.0);
        let next_enter_end = next_enter_start + cfg.zoom_in;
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

/// Độ mờ con trỏ theo chế độ hiện chuột — đồng nhất với `App.tsx::cursorOpacityAt`.
pub fn cursor_opacity_at(clicks: &[&CursorEvent], t: f64, visibility: CursorVisibility) -> f64 {
    if visibility == CursorVisibility::Always {
        return 1.0;
    }
    let pre_win = 0.35;
    let fade_in = 0.15;
    let post_win = 0.80;
    let fade_out = 0.25;
    let mut best = 0.0f64;
    for &c in clicks {
        let dt = t - c.t as f64 / 1000.0;
        if dt < -pre_win || dt > post_win {
            continue;
        }
        let alpha = if dt < -pre_win + fade_in {
            smootherstep_01((dt + pre_win) / fade_in)
        } else if dt > post_win - fade_out {
            1.0 - smootherstep_01((dt - (post_win - fade_out)) / fade_out)
        } else {
            1.0
        };
        if alpha > best {
            best = alpha;
        }
    }
    best
}

pub fn parse_hex_rgb(hex: &str, fallback: [u8; 3]) -> [u8; 3] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 && clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(fallback[0]);
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(fallback[1]);
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(fallback[2]);
        return [r, g, b];
    }
    fallback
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
                let dark = s * s * 0.52;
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

/// Dựng sprite con trỏ 128x128 RGBA bằng SDF + supersampling 2x2 sắc nét cho cả 4 style
/// (`Mac`, `Windows`, `Dot`, `Ring`), khớp hoàn toàn SVG preview trong `App.tsx`.
fn build_cursor_sprite(size: usize, style: CursorStyle, highlight_rgb: [u8; 3]) -> Vec<u8> {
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
    let border_w = 1.25;
    let aa = 0.16;
    let [hr, hg, hb] = [
        highlight_rgb[0] as f64,
        highlight_rgb[1] as f64,
        highlight_rgb[2] as f64,
    ];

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

                    let (r, g, b, a) = match style {
                        CursorStyle::Mac | CursorStyle::Windows => {
                            let sd_sh = signed_dist_polygon(gx - 0.65, gy - 1.35, &POLY) - border_w;
                            let sh_a = if sd_sh < 3.2 {
                                let v = (1.0 - (sd_sh + 0.4).max(0.0) / 3.6).clamp(0.0, 1.0);
                                v * v * 0.44
                            } else {
                                0.0
                            };
                            let sd = signed_dist_polygon(gx, gy, &POLY);
                            let outer_a = ((border_w - sd) / aa + 0.5).clamp(0.0, 1.0);
                            let inner_a = ((-sd) / aa + 0.5).clamp(0.0, 1.0);

                            let (outer_col, inner_col) = if style == CursorStyle::Mac {
                                ([255.0, 255.0, 255.0], [14.0, 15.0, 20.0])
                            } else {
                                ([14.0, 15.0, 20.0], [255.0, 255.0, 255.0])
                            };

                            let mut cr = 0.0;
                            let mut cg = 0.0;
                            let mut cb = 0.0;
                            let mut ca = sh_a;

                            cr = outer_col[0] * outer_a + cr * (1.0 - outer_a);
                            cg = outer_col[1] * outer_a + cg * (1.0 - outer_a);
                            cb = outer_col[2] * outer_a + cb * (1.0 - outer_a);
                            ca = outer_a + ca * (1.0 - outer_a);

                            cr = inner_col[0] * inner_a + cr * (1.0 - inner_a);
                            cg = inner_col[1] * inner_a + cg * (1.0 - inner_a);
                            cb = inner_col[2] * inner_a + cb * (1.0 - inner_a);
                            ca = inner_a + ca * (1.0 - inner_a);

                            (cr, cg, cb, ca)
                        }
                        CursorStyle::Dot => {
                            let dist_sh = ((gx - 16.4).hypot(gy - 17.0)) - 10.5;
                            let sh_a = if dist_sh < 3.4 {
                                let v = (1.0 - (dist_sh + 0.4).max(0.0) / 3.8).clamp(0.0, 1.0);
                                v * v * 0.42
                            } else {
                                0.0
                            };
                            let d = (gx - 16.0).hypot(gy - 16.0);
                            let white_a = ((10.5 - d) / aa + 0.5).clamp(0.0, 1.0);
                            let fill_a = ((8.0 - d) / aa + 0.5).clamp(0.0, 1.0);

                            let mut cr = 0.0;
                            let mut cg = 0.0;
                            let mut cb = 0.0;
                            let mut ca = sh_a;

                            cr = 255.0 * white_a + cr * (1.0 - white_a);
                            cg = 255.0 * white_a + cg * (1.0 - white_a);
                            cb = 255.0 * white_a + cb * (1.0 - white_a);
                            ca = white_a + ca * (1.0 - white_a);

                            cr = hr * fill_a + cr * (1.0 - fill_a);
                            cg = hg * fill_a + cg * (1.0 - fill_a);
                            cb = hb * fill_a + cb * (1.0 - fill_a);
                            ca = fill_a + ca * (1.0 - fill_a);

                            (cr, cg, cb, ca)
                        }
                        CursorStyle::Ring => {
                            let d_sh = ((gx - 16.4).hypot(gy - 17.0) - 10.2).abs() - 2.6;
                            let sh_a = if d_sh < 3.0 {
                                let v = (1.0 - (d_sh + 0.4).max(0.0) / 3.4).clamp(0.0, 1.0);
                                v * v * 0.40
                            } else {
                                0.0
                            };
                            let dr = ((gx - 16.0).hypot(gy - 16.0) - 10.2).abs();
                            let halo_a = ((2.6 - dr) / aa + 0.5).clamp(0.0, 1.0) * 0.72;
                            let ring_a = ((1.4 - dr) / aa + 0.5).clamp(0.0, 1.0);

                            let mut cr = 0.0;
                            let mut cg = 0.0;
                            let mut cb = 0.0;
                            let mut ca = sh_a;

                            cr = 14.0 * halo_a + cr * (1.0 - halo_a);
                            cg = 15.0 * halo_a + cg * (1.0 - halo_a);
                            cb = 20.0 * halo_a + cb * (1.0 - halo_a);
                            ca = halo_a + ca * (1.0 - halo_a);

                            cr = hr * ring_a + cr * (1.0 - ring_a);
                            cg = hg * ring_a + cg * (1.0 - ring_a);
                            cb = hb * ring_a + cb * (1.0 - ring_a);
                            ca = ring_a + ca * (1.0 - ring_a);

                            (cr, cg, cb, ca)
                        }
                    };

                    ar += r;
                    ag += g;
                    ab += b;
                    aa_acc += a;
                }
            }

            let a_final = (aa_acc * 0.25).clamp(0.0, 1.0);
            let idx = (y * size + x) * 4;
            if a_final > 1e-4 {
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
    color_rgb: [u8; 3],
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

    let cr = color_rgb[0] as f64;
    let cg = color_rgb[1] as f64;
    let cb = color_rgb[2] as f64;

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
            out_buf[idx] = (out_buf[idx] as f64 * inv + cr * alpha) as u8;
            out_buf[idx + 1] = (out_buf[idx + 1] as f64 * inv + cg * alpha) as u8;
            out_buf[idx + 2] = (out_buf[idx + 2] as f64 * inv + cb * alpha) as u8;
        }
    }
}

/// Blit sprite con trỏ 128x128 với vị trí, hotspot, opacity và tỉ lệ sub-pixel (bilinear) lên `out_buf` (RGB24).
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
    hotspot: (f64, f64),
    opacity: f64,
) {
    if opacity <= 0.004 {
        return;
    }
    let top_left_x = tip_x - draw_px * hotspot.0;
    let top_left_y = tip_y - draw_px * hotspot.1;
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

            let a = ((sprite[i00 + 3] as f64 * w00
                + sprite[i10 + 3] as f64 * w10
                + sprite[i01 + 3] as f64 * w01
                + sprite[i11 + 3] as f64 * w11)
                / 255.0)
                * opacity;
            if a <= 0.004 {
                continue;
            }

            let r = (sprite[i00] as f64 * w00
                + sprite[i10] as f64 * w10
                + sprite[i01] as f64 * w01
                + sprite[i11] as f64 * w11)
                * opacity;
            let g = (sprite[i00 + 1] as f64 * w00
                + sprite[i10 + 1] as f64 * w10
                + sprite[i01 + 1] as f64 * w01
                + sprite[i11 + 1] as f64 * w11)
                * opacity;
            let b = (sprite[i00 + 2] as f64 * w00
                + sprite[i10 + 2] as f64 * w10
                + sprite[i01 + 2] as f64 * w01
                + sprite[i11 + 2] as f64 * w11)
                * opacity;

            let inv = 1.0 - a;
            let idx = out_row + x * 3;
            out_buf[idx] = (out_buf[idx] as f64 * inv + r).clamp(0.0, 255.0) as u8;
            out_buf[idx + 1] = (out_buf[idx + 1] as f64 * inv + g).clamp(0.0, 255.0) as u8;
            out_buf[idx + 2] = (out_buf[idx + 2] as f64 * inv + b).clamp(0.0, 255.0) as u8;
        }
    }
}

/// Đọc nhanh `(width, height, duration_secs, avg_fps, tbr)` từ stderr của `ffmpeg -i`.
fn probe_video(ffmpeg: &Path, input_path: &str) -> (u32, u32, f64, f64, f64) {
    let out = Command::new(ffmpeg)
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

fn resolve_system_font() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates: &[&str] = &[
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/tahoma.ttf",
    ];
    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &[
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNS.ttf",
        "/Library/Fonts/Arial.ttf",
    ];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let candidates: &[&str] = &[
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
    ];
    candidates.iter().map(PathBuf::from).find(|p| p.is_file())
}

fn escape_drawtext_value(s: &str) -> String {
    let normalized = s.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len() + 16);
    for ch in normalized.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("'\\''"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_fontfile_path(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    escape_drawtext_value(&s)
}

/// Dựng chuỗi filter `drawtext` của FFmpeg cho danh sách text overlay theo thời gian (đã trừ `trim_start`).
#[allow(clippy::too_many_arguments)]
pub fn build_drawtext_filter(
    overlays: &[TextOverlay],
    trim_start: f64,
    clip_dur: Option<f64>,
    pad_x: usize,
    pad_y: usize,
    inner_w: usize,
    inner_h: usize,
    ui_scale: f64,
) -> Option<String> {
    if overlays.is_empty() {
        return None;
    }
    let font_part = resolve_system_font()
        .map(|p| format!("fontfile='{}':", escape_fontfile_path(&p)))
        .unwrap_or_default();

    let mut filters: Vec<String> = Vec::new();
    for ov in overlays {
        let trimmed = ov.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let rel_start = (ov.start - trim_start).max(0.0);
        let mut rel_end = ov.end - trim_start;
        if let Some(dur) = clip_dur {
            if rel_start >= dur {
                continue;
            }
            rel_end = rel_end.min(dur);
        }
        if rel_end <= rel_start + 0.01 {
            continue;
        }
        let cx = (pad_x as f64 + ov.x.clamp(0.0, 1.0) * inner_w as f64).round() as i32;
        let cy = (pad_y as f64 + ov.y.clamp(0.0, 1.0) * inner_h as f64).round() as i32;
        let fs = (ov.font_size.clamp(12.0, 144.0) * ui_scale)
            .round()
            .max(12.0) as u32;
        let [r, g, b] = parse_hex_rgb(&ov.color, [255, 255, 255]);
        let color_hex = format!("0x{r:02X}{g:02X}{b:02X}");
        let escaped_text = escape_drawtext_value(trimmed);
        let style_part = if ov.bg {
            let box_pad = ((fs as f64) * 0.28).round().clamp(5.0, 24.0) as u32;
            format!("box=1:boxcolor=black@0.58:boxborderw={box_pad}")
        } else {
            "shadowcolor=black@0.72:shadowx=0:shadowy=2".to_string()
        };
        // Đặt expansion=none trước text='...' để ký tự '%' không bị FFmpeg hiểu nhầm là format macro.
        filters.push(format!(
            "drawtext=expansion=none:{font_part}text='{escaped_text}':x={cx}-text_w/2:y={cy}-text_h/2:fontsize={fs}:fontcolor={color_hex}:{style_part}:enable='between(t,{rel_start:.3},{rel_end:.3})'"
        ));
    }

    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

/// Tính kích thước canvas và khung màn hình bên trong sao cho:
/// - Không bao giờ méo hình (giữ đúng tỉ lệ `src_w / src_h`).
/// - Nền gradient lấp đầy canvas theo tỉ lệ chọn (`Gốc`, `16:9`, `9:16`, `1:1`).
/// - Mọi kích thước đều chẵn (tương thích `yuv420p` / H.264).
/// - Với GIF: giới hạn độ phân giải hợp lý để dung lượng nhỏ mà chữ vẫn sắc nét.
/// - Với chất lượng `Small`: giới hạn chiều rộng tối đa `1280px` nếu lớn hơn.
pub fn compute_layout(
    src_w: u32,
    src_h: u32,
    padding_pct: f64,
    aspect_ratio: AspectRatio,
    format: ExportFormat,
) -> (usize, usize, usize, usize, usize, usize) {
    compute_layout_for_quality(
        src_w,
        src_h,
        padding_pct,
        aspect_ratio,
        format,
        ExportQuality::Balanced,
    )
}

pub fn compute_layout_for_quality(
    src_w: u32,
    src_h: u32,
    padding_pct: f64,
    aspect_ratio: AspectRatio,
    format: ExportFormat,
    quality: ExportQuality,
) -> (usize, usize, usize, usize, usize, usize) {
    let is_gif = format == ExportFormat::Gif;
    let pad_ratio = padding_pct.clamp(0.0, 12.0) / 100.0;
    let src_ar = (src_w as f64) / (src_h.max(1) as f64);

    match aspect_ratio {
        AspectRatio::Original => {
            let max_w = if is_gif {
                720
            } else if quality == ExportQuality::Small {
                1280
            } else {
                1920
            };
            let mut inner_w = (src_w.min(max_w) & !1).max(320) as usize;
            let mut inner_h =
                ((((inner_w as f64) / src_ar).round() as u32) & !1).max(180) as usize;
            let mut pad_x = if pad_ratio > 0.001 {
                (((inner_w as f64) * pad_ratio).round() as usize & !1)
                    .max(if is_gif { 8 } else { 12 })
            } else {
                0
            };
            let mut pad_y = if pad_ratio > 0.001 {
                (((inner_h as f64) * pad_ratio).round() as usize & !1)
                    .max(if is_gif { 8 } else { 12 })
            } else {
                0
            };
            if !is_gif && quality == ExportQuality::Small && inner_w + pad_x * 2 > 1280 {
                let target_inner = ((1280.0 / (1.0 + 2.0 * pad_ratio)).floor() as usize & !1)
                    .clamp(320, 1280);
                inner_w = target_inner;
                inner_h = ((((inner_w as f64) / src_ar).round() as usize) & !1).max(180);
                pad_x = ((1280 - inner_w) / 2) & !1;
                pad_y = if pad_ratio > 0.001 {
                    (((inner_h as f64) * pad_ratio).round() as usize & !1).max(8)
                } else {
                    0
                };
            }
            let canvas_w = (inner_w + pad_x * 2) & !1;
            let canvas_h = (inner_h + pad_y * 2) & !1;
            (canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h)
        }
        AspectRatio::Ratio16x9 | AspectRatio::Ratio9x16 | AspectRatio::Ratio1x1 => {
            let (canvas_w, canvas_h): (usize, usize) = match (aspect_ratio, is_gif, quality) {
                (AspectRatio::Ratio16x9, false, ExportQuality::High) if src_w > 1280 => {
                    (1920, 1080)
                }
                (AspectRatio::Ratio16x9, false, _) => (1280, 720),
                (AspectRatio::Ratio16x9, true, _) => (768, 432),
                (AspectRatio::Ratio9x16, false, _) => (720, 1280),
                (AspectRatio::Ratio9x16, true, _) => (432, 768),
                (AspectRatio::Ratio1x1, false, _) => (1080, 1080),
                (AspectRatio::Ratio1x1, true, _) => (640, 640),
                _ => unreachable!(),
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

pub fn run_export(
    ffmpeg: &Path,
    work_dir: &Path,
    input_path: String,
    events: Vec<CursorEvent>,
    opts: ExportOptions,
    mut on_progress: Option<Box<dyn FnMut(ExportProgress) + Send>>,
) -> Result<String, String> {
    if !PathBuf::from(&input_path).exists() {
        return Err(format!("Không thấy file video: {input_path}"));
    }

    let (src_w, src_h, probed_dur, _avg_fps, _tbr) = probe_video(ffmpeg, &input_path);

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

    let mut moves = events;
    moves.sort_by_key(|e| e.t);
    // Lọc click nằm trong đoạn cắt để cụm camera không bị kéo về các click đã cắt bỏ.
    let active_events: Vec<CursorEvent> = moves
        .iter()
        .filter(|e| {
            if e.kind != "click" {
                return true;
            }
            let ct = e.t as f64 / 1000.0;
            ct >= trim_start - 0.001 && trim_end.map(|te| ct <= te + 0.001).unwrap_or(true)
        })
        .cloned()
        .collect();
    let clicks: Vec<&CursorEvent> = active_events
        .iter()
        .filter(|e| e.kind == "click")
        .collect();
    let cam_cfg = opts.camera.sanitized();
    let clusters = build_clusters(&active_events, &cam_cfg);
    let smoothing = opts.smoothing.clamp(0.0, 1.0);

    let is_gif = opts.format == ExportFormat::Gif;
    // GIF luôn giữ 15fps; MP4 tôn trọng cấu hình người dùng (24/30/60, mặc định 60).
    let export_fps: u32 = if is_gif {
        15
    } else {
        match opts.fps.unwrap_or(60) {
            24 => 24,
            30 => 30,
            60 => 60,
            other => other.clamp(15, 60),
        }
    };

    let estimated_dur = clip_dur
        .unwrap_or_else(|| (probed_dur - trim_start).max(0.1))
        .max(0.1);
    let total_frames = (estimated_dur * export_fps as f64).ceil().max(1.0) as u64;

    if let Some(ref mut cb) = on_progress {
        cb(ExportProgress {
            percent: 0,
            frame: 0,
            total_frames,
        });
    }

    let (canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h) = compute_layout_for_quality(
        src_w,
        src_h,
        opts.padding_pct,
        opts.aspect_ratio,
        opts.format,
        opts.quality,
    );
    let ui_scale = (inner_w as f64 / 1280.0).clamp(0.45, 1.5);
    let radius = (opts.border_radius.clamp(0.0, 32.0) * ui_scale.min(1.0))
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

    let highlight_rgb = parse_hex_rgb(&opts.highlight_color, [250, 204, 21]);
    let cursor_hotspot = opts.cursor_style.hotspot();
    let cursor_size_mul = opts.cursor_size.clamp(0.5, 2.5);

    // Dựng trước nền gradient + bóng đổ, mặt nạ bo góc, và sprite con trỏ 128x128 theo style chọn.
    let stops = parse_css_gradient(&opts.bg);
    let bg_rgb = build_background_rgb(
        canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h, radius, &stops,
    );
    let mask = build_rounded_mask(inner_w, inner_h, radius);
    const CURSOR_SPRITE_SIZE: usize = 128;
    let cursor_sprite = if !moves.is_empty() {
        Some(build_cursor_sprite(
            CURSOR_SPRITE_SIZE,
            opts.cursor_style,
            highlight_rgb,
        ))
    } else {
        None
    };

    let drawtext_filter = build_drawtext_filter(
        &opts.text_overlays,
        trim_start,
        clip_dur,
        pad_x,
        pad_y,
        inner_w,
        inner_h,
        ui_scale,
    );

    let out_stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let ext = if is_gif { "gif" } else { "mp4" };
    let out_path = work_dir.join(format!("xuat-{out_stamp}.{ext}"));

    // 1. FFmpeg decoder: giải mã đoạn video (có trim chính xác theo frame) -> RGB24.
    let vf_dec = format!("fps={export_fps},scale={dec_w}:{dec_h}:flags=bicubic");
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

    let mut dec_cmd = Command::new(ffmpeg);
    dec_cmd
        .args(&dec_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        dec_cmd.creation_flags(0x0800_0000);
    }
    let mut decoder = dec_cmd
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

    // 2. FFmpeg encoder:
    // - MP4: H.264 theo preset/CRF đã chọn + text overlay (drawtext) + giữ âm thanh gốc nếu có.
    // - GIF: text overlay (drawtext) + palettegen/paletteuse chất lượng cao.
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
        let gif_fc = if let Some(ref dt) = drawtext_filter {
            format!(
                "[0:v]{dt},split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle"
            )
        } else {
            "[0:v]split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle".into()
        };
        enc_args.extend([
            "-filter_complex".into(),
            gif_fc,
            "-loop".into(),
            "0".into(),
        ]);
    } else {
        let (crf, preset) = opts.quality.x264_crf_preset();
        if trim_start > 0.001 {
            enc_args.push("-ss".into());
            enc_args.push(format!("{trim_start:.4}"));
        }
        if let Some(d) = clip_dur {
            enc_args.push("-t".into());
            enc_args.push(format!("{d:.4}"));
        }
        enc_args.extend([
            "-i".into(),
            input_path.clone(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a?".into(),
        ]);
        if let Some(ref dt) = drawtext_filter {
            enc_args.push("-vf".into());
            enc_args.push(dt.clone());
        }
        enc_args.extend([
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            preset.into(),
            "-crf".into(),
            crf.into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-movflags".into(),
            "+faststart".into(),
            "-shortest".into(),
        ]);
    }

    let mut enc_cmd = Command::new(ffmpeg);
    enc_cmd
        .args(&enc_args)
        .arg(&out_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        enc_cmd.creation_flags(0x0800_0000);
    }
    let mut encoder = enc_cmd.spawn().map_err(|e| {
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
        .clamp(2, 12);
    let cur_base_px = ((inner_w as f64) * 0.0235).clamp(16.0, 48.0);
    let highlight_scaled = (opts.highlight as f64) * ui_scale.min(1.0);

    let src_frame_bytes = dec_w * dec_h * 3;
    let mut src_buf = vec![0u8; src_frame_bytes];
    let mut frame_idx: u64 = 0;
    let mut read_err: Option<String> = None;
    let mut last_emit_pct: u8 = 0;
    let mut last_emit_at = Instant::now();

    loop {
        match read_exact_or_eof(&mut dec_stdout, &mut src_buf) {
            Ok(true) => {}
            Ok(false) => break,
            Err(e) => {
                read_err = Some(e);
                break;
            }
        }

        let mut out_buf = match rx_free.recv() {
            Ok(b) => b,
            Err(_) => break,
        };

        let t = trim_start + (frame_idx as f64) / (export_fps as f64);
        let cam = camera_at(&clusters, t, &cam_cfg);

        // 1. Sub-pixel bilinear zoom/pan + nền gradient + bóng đổ + mặt nạ bo góc.
        render_screen_parallel(
            &src_buf,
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

        // 2. Vòng tròn ripple cho tất cả cú click đang kích hoạt (dt >= 0).
        if opts.highlight > 0 {
            for &c in &clicks {
                let dt = t - (c.t as f64 / 1000.0);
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
                    highlight_rgb,
                );
            }
        }

        // 3. Con trỏ sub-pixel theo style + kích thước + chế độ hiện chuột (always / click-only).
        if let Some(ref sprite) = cursor_sprite {
            let cur_opacity = cursor_opacity_at(&clicks, t, opts.cursor_visibility);
            if cur_opacity > 0.004 {
                let (cx_raw, cy_raw) = cursor_at(&moves, &clicks, t, smoothing);
                let fx = 0.5 + (cx_raw - cam.cx_eff) * cam.scale;
                let fy = 0.5 + (cy_raw - cam.cy_eff) * cam.scale;
                if (-0.06..=1.06).contains(&fx) && (-0.06..=1.06).contains(&fy) {
                    let ps = press_scale_at(&clicks, t);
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
                        cur_base_px * cursor_size_mul * ps,
                        cursor_hotspot,
                        cur_opacity,
                    );
                }
            }
        }

        if tx_full.send(out_buf).is_err() {
            break;
        }
        frame_idx += 1;

        // Throttle progress emit: mỗi >= 1% hoặc >= 100ms, giữ tối đa 99% tới khi encoder đóng file xong.
        if let Some(ref mut cb) = on_progress {
            let pct = (((frame_idx * 99) / total_frames.max(1)).min(99)) as u8;
            if pct > last_emit_pct || last_emit_at.elapsed() >= Duration::from_millis(100) {
                last_emit_pct = pct;
                last_emit_at = Instant::now();
                cb(ExportProgress {
                    percent: pct,
                    frame: frame_idx,
                    total_frames: total_frames.max(frame_idx),
                });
            }
        }
    }

    drop(tx_full);
    let writer_res = writer_handle
        .join()
        .unwrap_or_else(|_| Err("Luồng ghi frame gặp lỗi".into()));
    let dec_status = decoder.wait().map_err(|e| e.to_string())?;
    let enc_status = encoder.wait().map_err(|e| e.to_string())?;
    let dec_err = dec_err_thread.join().unwrap_or_default();
    let enc_err = enc_err_thread.join().unwrap_or_default();

    if let Some(e) = read_err {
        return Err(e);
    }
    writer_res?;
    if !dec_status.success() {
        return Err(format!("FFmpeg giải mã lỗi: {}", dec_err.trim()));
    }
    if !enc_status.success() {
        return Err(format!("FFmpeg xuất lỗi: {}", enc_err.trim()));
    }
    if frame_idx == 0 {
        return Err("Không đọc được khung hình nào từ video nguồn.".into());
    }

    if let Some(ref mut cb) = on_progress {
        cb(ExportProgress {
            percent: 100,
            frame: frame_idx,
            total_frames: frame_idx,
        });
    }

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
