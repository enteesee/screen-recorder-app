//! Pipeline xuất video sub-pixel 60fps đa luồng bằng Rust compositor + FFmpeg pipe:
//! - Cùng công thức camera C2 liên tục (`build_clusters`, `camera_at`, quintic smootherstep,
//!   nội suy không gian viewport kẹp biên không giật cục, pan mượt trong cụm click) như preview React.
//! - Lấy mẫu bilinear sub-pixel theo từng khung hình (không lượng tử hóa `trunc/2*2` như FFmpeg scale+crop).
//! - Xuất 60fps khi video nguồn đủ (fps >= 48 hoặc tbr >= 50), 30fps với nguồn 30fps.
//! - Nền gradient 135° + padding + bóng đổ mềm + viền kính mỏng + mặt nạ bo góc anti-aliased.
//! - Vòng tròn ripple click nở mượt + mờ dần bám theo camera tại từng khung hình.
//! - Con trỏ macOS 128x128 vẽ supersampling 4x sắc nét, đặt vị trí sub-pixel + nhún khi click.
//! - Giữ nguyên track âm thanh gốc nếu có (`-map 1:a?`).

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::CursorEvent;

const RIPPLE_DURATION: f64 = 0.55;
const CLICK_PRESS_DURATION: f64 = 0.16;

#[derive(Clone, Debug)]
pub struct CameraConfig {
    pub zoom: f64,
    pub zoom_in: f64,
    pub zoom_out: f64,
    pub hold: f64,
}

impl Default for CameraConfig {
    fn default() -> Self {
        Self {
            zoom: 1.65,
            zoom_in: 1.0,
            zoom_out: 1.35,
            hold: 1.8,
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
}

#[derive(Clone, Debug)]
pub struct ClickPoint {
    pub t: f64,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug)]
pub struct ZoomCluster {
    pub enter_start: f64,
    pub enter_end: f64,
    pub exit_start: f64,
    pub exit_end: f64,
    pub points: Vec<ClickPoint>,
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

/// Gom các cú click gần nhau thành cụm zoom không chồng lấn.
/// Khi các cú click gần nhau (không đủ khoảng nghỉ để zoom ra rồi vào lại),
/// camera giữ nguyên độ zoom và pan mượt sang điểm click tiếp theo.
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
                // Dead-zone nhỏ tránh rung khi double-click tại cùng một vị trí.
                let (px, py) = if let Some(prev) = last.points.last() {
                    if (prev.x - c.x).hypot(prev.y - c.y) < 0.025 {
                        (prev.x, prev.y)
                    } else {
                        (c.x, c.y)
                    }
                } else {
                    (c.x, c.y)
                };
                last.points.push(ClickPoint { t: ct, x: px, y: py });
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
        });
    }

    clusters
}

/// Nội suy tâm mục tiêu liên tục C2 giữa các cú click trong cùng một cụm.
/// Kẹp từng điểm click vào `[min_c, max_c]` TRƯỚC khi nội suy để pan không bị "đập tường" mép.
fn cluster_target_at(cluster: &ZoomCluster, t: f64, cfg: &CameraConfig) -> (f64, f64) {
    let pts = &cluster.points;
    if pts.is_empty() {
        return (0.5, 0.5);
    }
    let min_c = 0.5 / cfg.zoom;
    let max_c = 1.0 - min_c;
    let mut prev_x = pts[0].x.clamp(min_c, max_c);
    let mut prev_y = pts[0].y.clamp(min_c, max_c);
    let mut tx = prev_x;
    let mut ty = prev_y;
    let base_pan = (cfg.zoom_in * 0.90).clamp(0.65, 1.20);

    for i in 1..pts.len() {
        let cur_x = pts[i].x.clamp(min_c, max_c);
        let cur_y = pts[i].y.clamp(min_c, max_c);
        let dx = cur_x - prev_x;
        let dy = cur_y - prev_y;
        prev_x = cur_x;
        prev_y = cur_y;
        if dx.hypot(dy) < 1e-6 {
            continue;
        }
        let gap = (pts[i].t - pts[i - 1].t).max(0.15);
        let pan_dur = base_pan.min((gap * 0.90).max(0.45));
        let pan_start = (pts[i].t - pan_dur * 0.45).max(pts[i - 1].t + 0.10);
        let u = (t - pan_start) / pan_dur;
        let w = smootherstep_01(u);
        tx += dx * w;
        ty += dy * w;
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

/// Dựng sprite con trỏ macOS 128x128 RGBA bằng SDF + supersampling 2x2 sắc nét tuyệt đối
/// (khớp hoàn toàn hình học SVG trong `App.tsx` và `scripts/generate-cursor.py`).
/// Hotspot nằm tại tỉ lệ `(4.0/32, 2.5/32) = (0.125, 0.078125)`.
fn build_macos_cursor_sprite(size: usize) -> Vec<u8> {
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

                    // 1. Bóng đổ mềm lệch (0.65, 1.35)
                    let sd_sh = signed_dist_polygon(gx - 0.65, gy - 1.35, &POLY) - border_w;
                    let sh_a = if sd_sh < 3.2 {
                        let v = (1.0 - (sd_sh + 0.4).max(0.0) / 3.6).clamp(0.0, 1.0);
                        v * v * 0.44
                    } else {
                        0.0
                    };

                    // 2. Viền trắng + thân đen
                    let sd = signed_dist_polygon(gx, gy, &POLY);
                    let white_a = ((border_w - sd) / aa + 0.5).clamp(0.0, 1.0);
                    let black_a = ((-sd) / aa + 0.5).clamp(0.0, 1.0);

                    // Ghép premultiplied: shadow -> white -> black
                    let mut r = 0.0;
                    let mut g = 0.0;
                    let mut b = 0.0;
                    let mut a = sh_a;

                    // Over white (255, 255, 255)
                    r = 255.0 * white_a + r * (1.0 - white_a);
                    g = 255.0 * white_a + g * (1.0 - white_a);
                    b = 255.0 * white_a + b * (1.0 - white_a);
                    a = white_a + a * (1.0 - white_a);

                    // Over black body (14, 15, 20)
                    r = 14.0 * black_a + r * (1.0 - black_a);
                    g = 15.0 * black_a + g * (1.0 - black_a);
                    b = 20.0 * black_a + b * (1.0 - black_a);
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
            // #facc15 vàng tươi chuẩn preview
            out_buf[idx] = (out_buf[idx] as f64 * inv + 250.0 * alpha) as u8;
            out_buf[idx + 1] = (out_buf[idx + 1] as f64 * inv + 204.0 * alpha) as u8;
            out_buf[idx + 2] = (out_buf[idx + 2] as f64 * inv + 21.0 * alpha) as u8;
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
                / 255.0;
            if a <= 0.004 {
                continue;
            }

            let r = sprite[i00] as f64 * w00
                + sprite[i10] as f64 * w10
                + sprite[i01] as f64 * w01
                + sprite[i11] as f64 * w11;
            let g = sprite[i00 + 1] as f64 * w00
                + sprite[i10 + 1] as f64 * w10
                + sprite[i01 + 1] as f64 * w01
                + sprite[i11 + 1] as f64 * w11;
            let b = sprite[i00 + 2] as f64 * w00
                + sprite[i10 + 2] as f64 * w10
                + sprite[i01 + 2] as f64 * w01
                + sprite[i11 + 2] as f64 * w11;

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

pub fn run_export(
    ffmpeg: &Path,
    work_dir: &Path,
    input_path: String,
    events: Vec<CursorEvent>,
    opts: ExportOptions,
) -> Result<String, String> {
    if !PathBuf::from(&input_path).exists() {
        return Err(format!("Không thấy file video: {input_path}"));
    }

    let mut moves = events;
    moves.sort_by_key(|e| e.t);
    let clicks: Vec<&CursorEvent> = moves.iter().filter(|e| e.kind == "click").collect();
    let cam_cfg = opts.camera.sanitized();
    let clusters = build_clusters(&moves, &cam_cfg);
    let smoothing = opts.smoothing.clamp(0.0, 1.0);

    let (src_w, src_h, _probed_dur, avg_fps, tbr) = probe_video(ffmpeg, &input_path);
    // Xuất 60fps nếu nguồn đủ mượt (ScreenCaptureKit tbr=60 hoặc nguồn >= 48fps).
    let export_fps: u32 = if avg_fps >= 48.0 || tbr >= 50.0 {
        60
    } else {
        30
    };

    // Kích thước khung video bên trong tối đa 1280px (số chẵn) giữ nguyên tỉ lệ gốc.
    let inner_w = (src_w.min(1280) & !1).max(320) as usize;
    let inner_h =
        ((((inner_w as f64) * (src_h as f64) / (src_w as f64)).round() as u32) & !1).max(180)
            as usize;

    let pad_ratio = (opts.padding_pct.clamp(0.0, 12.0)) / 100.0;
    let pad_x = if pad_ratio > 0.001 {
        (((inner_w as f64) * pad_ratio).round() as usize & !1).max(12)
    } else {
        0
    };
    let pad_y = if pad_ratio > 0.001 {
        (((inner_h as f64) * pad_ratio).round() as usize & !1).max(12)
    } else {
        0
    };
    let canvas_w = (inner_w + pad_x * 2) & !1;
    let canvas_h = (inner_h + pad_y * 2) & !1;
    let radius = opts.border_radius.clamp(0.0, 32.0);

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
    let bg_rgb = build_background_rgb(
        canvas_w, canvas_h, pad_x, pad_y, inner_w, inner_h, radius, &stops,
    );
    let mask = build_rounded_mask(inner_w, inner_h, radius);
    const CURSOR_SPRITE_SIZE: usize = 128;
    let cursor_sprite = if !moves.is_empty() {
        Some(build_macos_cursor_sprite(CURSOR_SPRITE_SIZE))
    } else {
        None
    };

    let out_stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let out_path = work_dir.join(format!("xuat-{out_stamp}.mp4"));

    // 1. FFmpeg decoder: giải mã nguồn gốc -> RGB24 tại `dec_w x dec_h @ export_fps`.
    let vf_dec = format!("fps={export_fps},scale={dec_w}:{dec_h}:flags=bicubic");
    let mut decoder = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &input_path,
            "-an",
            "-vf",
            &vf_dec,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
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

    // 2. FFmpeg encoder: nhận RGB24 từ pipe -> H.264 MP4 + giữ audio gốc nếu có.
    let mut encoder = Command::new(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            &format!("{canvas_w}x{canvas_h}"),
            "-r",
            &export_fps.to_string(),
            "-i",
            "pipe:0",
            "-i",
            &input_path,
            "-map",
            "0:v:0",
            "-map",
            "1:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "-shortest",
        ])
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
    let cur_base_px = ((inner_w as f64) * 0.0235).clamp(24.0, 36.0);

    let src_frame_bytes = dec_w * dec_h * 3;
    let mut src_buf = vec![0u8; src_frame_bytes];
    let mut frame_idx: u64 = 0;
    let mut read_err: Option<String> = None;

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

        let t = (frame_idx as f64) / (export_fps as f64);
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
                let diameter = (opts.highlight as f64) * (0.35 + 1.0 * ease);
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
                );
            }
        }

        // 3. Con trỏ macOS sub-pixel + nhún nhẹ khi click.
        if let Some(ref sprite) = cursor_sprite {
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
                    cur_base_px * ps,
                );
            }
        }

        if tx_full.send(out_buf).is_err() {
            break;
        }
        frame_idx += 1;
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
