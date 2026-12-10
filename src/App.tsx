import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type CursorEvent = { t: number; x: number; y: number; kind: string };
type ClickPoint = { t: number; x: number; y: number };
type PanStep = { start: number; dur: number; dx: number; dy: number };
type ZoomCluster = {
  id: number;
  enterStart: number;
  enterEnd: number;
  exitStart: number;
  exitEnd: number;
  points: ClickPoint[];
  initX: number;
  initY: number;
  pans: PanStep[];
};
type CameraConfig = {
  zoom: number;
  zoomIn: number;
  zoomOut: number;
  hold: number;
  stability: number;
};
type ExportAspect = "original" | "16:9" | "9:16" | "1:1";
type ExportFormat = "mp4" | "gif";
type ExportFps = 24 | 30 | 60;
type ExportQuality = "high" | "balanced" | "small";
type CursorStyle = "mac" | "windows" | "dot" | "ring";
type CursorVisibility = "always" | "click-only";
type MonitorInfo = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
  scale: number;
};
type RoiRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};
type ExportProgress = {
  percent: number;
  frame: number;
  total_frames: number;
};
type TextOverlay = {
  id: string;
  text: string;
  start: number;
  end: number;
  x: number;
  y: number;
  font_size: number;
  color: string;
  bg: boolean;
};

const ASPECT_OPTIONS: { id: ExportAspect; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "16:9", label: "16:9" },
  { id: "9:16", label: "9:16" },
  { id: "1:1", label: "1:1" },
];
const FPS_OPTIONS: ExportFps[] = [24, 30, 60];
const QUALITY_OPTIONS: { id: ExportQuality; label: string; hint: string }[] = [
  { id: "high", label: "High", hint: "CRF 18 · Best sharpness (larger file)" },
  { id: "balanced", label: "Balanced", hint: "CRF 23 · Good quality & size" },
  { id: "small", label: "Small", hint: "CRF 28 · Smaller file, max 1280px width" },
];
const CURSOR_STYLE_OPTIONS: { id: CursorStyle; label: string }[] = [
  { id: "mac", label: "Mac" },
  { id: "windows", label: "Windows" },
  { id: "dot", label: "Dot" },
  { id: "ring", label: "Ring" },
];
const HIGHLIGHT_PRESETS = ["#facc15", "#38bdf8", "#a855f7", "#10b981", "#f43f5e", "#ffffff"];
const TEXT_POS_PRESETS: { label: string; x: number; y: number }[] = [
  { label: "TL", x: 0.16, y: 0.14 },
  { label: "TC", x: 0.5, y: 0.14 },
  { label: "TR", x: 0.84, y: 0.14 },
  { label: "ML", x: 0.16, y: 0.5 },
  { label: "MC", x: 0.5, y: 0.5 },
  { label: "MR", x: 0.84, y: 0.5 },
  { label: "BL", x: 0.16, y: 0.86 },
  { label: "BC", x: 0.5, y: 0.86 },
  { label: "BR", x: 0.84, y: 0.86 },
];
type PlatformInfo = {
  os: string;
  arch: string;
  screen_w: number;
  screen_h: number;
  ffmpeg: boolean;
  backend?: string;
};
type RecordResult = {
  video_path: string;
  metadata_path: string;
  duration_ms: number;
  events: CursorEvent[];
};

const SAMPLE_DURATION = 14;
const RIPPLE_DURATION = 0.55;
const CLICK_PRESS_DURATION = 0.16;

const BG_PRESETS = [
  {
    name: "Indigo Studio",
    css: "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)",
  },
  {
    name: "Obsidian",
    css: "linear-gradient(135deg,#0f172a,#1e293b 55%,#334155)",
  },
  {
    name: "Ocean Cobalt",
    css: "linear-gradient(135deg,#0c4a6e,#0284c7 52%,#4f46e5)",
  },
  {
    name: "Aurora Emerald",
    css: "linear-gradient(135deg,#064e3b,#0d9488 55%,#0284c7)",
  },
  {
    name: "Velvet Dusk",
    css: "linear-gradient(135deg,#3b0764,#9333ea 52%,#db2777)",
  },
  {
    name: "Warm Ember",
    css: "linear-gradient(135deg,#7c2d12,#ea580c 52%,#e11d48)",
  },
];

function sampleEvents(): CursorEvent[] {
  const pts: [number, number, number][] = [
    [0, 0.18, 0.72],
    [1.2, 0.3, 0.55],
    [2.0, 0.42, 0.38],
    [2.6, 0.42, 0.38],
    [3.4, 0.55, 0.46],
    [4.4, 0.68, 0.3],
    [5.0, 0.68, 0.3],
    [6.2, 0.52, 0.62],
    [7.4, 0.35, 0.7],
    [8.0, 0.35, 0.7],
    [9.2, 0.6, 0.78],
    [10.4, 0.78, 0.58],
    [11.0, 0.78, 0.58],
    [12.4, 0.5, 0.45],
    [14, 0.5, 0.45],
  ];
  const ev: CursorEvent[] = pts.map(([s, x, y]) => ({ t: s * 1000, x, y, kind: "move" }));
  [2.6, 5.0, 8.0, 11.0].forEach((s) => {
    const p = pts.find(([t]) => t === s)!;
    ev.push({ t: s * 1000, x: p[1], y: p[2], kind: "click" });
  });
  return ev.sort((a, b) => a.t - b.t);
}

/** Quintic smootherstep C2 — đồng nhất với `export.rs::smootherstep_01`. */
function smootherstep01(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function sanitizeCam(cfg: CameraConfig): CameraConfig {
  return {
    zoom: Math.min(3.5, Math.max(1.0, cfg.zoom)),
    zoomIn: Math.min(2.5, Math.max(0.25, cfg.zoomIn)),
    zoomOut: Math.min(3.0, Math.max(0.3, cfg.zoomOut)),
    hold: Math.min(5.0, Math.max(0.4, cfg.hold)),
    stability: Math.min(1.0, Math.max(0.0, cfg.stability)),
  };
}

/**
 * Tính chuỗi bước pan ổn định — đồng nhất từng dòng với `export.rs::build_stabilized_pans`.
 * - Dead zone 50–68% khung nhìn (mặc định ~63.5% ở stability=0.75): click trong vùng an toàn -> giữ yên tâm.
 * - Chống lia qua lại tạm thời (detour) và gộp click luân phiên vào cùng 1 khung tĩnh nếu vừa.
 * - Hysteresis + pan quintic chậm (0.90–1.40s ở mặc định), không chồng lấn.
 */
function buildStabilizedPans(points: ClickPoint[], cfg: CameraConfig) {
  if (!points.length) return { initX: 0.5, initY: 0.5, pans: [] as PanStep[] };
  const s = Math.min(1, Math.max(0, cfg.stability));
  const viewW = 1 / Math.max(1, cfg.zoom);
  const minC = 0.5 * viewW;
  const maxC = 1 - minC;
  const clampC = (v: number) => Math.min(maxC, Math.max(minC, v));

  const deadZoneFrac = 0.5 + 0.18 * s;
  const halfDz = 0.5 * deadZoneFrac * viewW;
  const fitHalf = 0.5 * Math.min(0.8, deadZoneFrac + 0.12) * viewW;
  const comfortHalf = 0.5 * (0.28 + 0.1 * s) * viewW;
  const hystMin = (0.04 + 0.08 * s) * viewW;
  const lookaheadSec = 1.4 + 2.2 * s;
  const detourSec = 0.6 + 1.4 * s;
  const visibleHalf = 0.45 * viewW;

  const groupFrom = (startIdx: number) => {
    let bx0 = points[startIdx].x;
    let bx1 = bx0;
    let by0 = points[startIdx].y;
    let by1 = by0;
    let endIdx = startIdx;
    const t0 = points[startIdx].t;

    for (let j = startIdx + 1; j < points.length; j++) {
      if (points[j].t - t0 > lookaheadSec) break;
      const nbx0 = Math.min(bx0, points[j].x);
      const nbx1 = Math.max(bx1, points[j].x);
      const nby0 = Math.min(by0, points[j].y);
      const nby1 = Math.max(by1, points[j].y);
      const mx = clampC(0.5 * (nbx0 + nbx1));
      const my = clampC(0.5 * (nby0 + nby1));
      let ok = true;
      for (let k = startIdx; k <= j; k++) {
        if (Math.abs(points[k].x - mx) > fitHalf || Math.abs(points[k].y - my) > fitHalf) {
          ok = false;
          break;
        }
      }
      if (ok) {
        bx0 = nbx0;
        bx1 = nbx1;
        by0 = nby0;
        by1 = nby1;
        endIdx = j;
      } else {
        break;
      }
    }
    return { endIdx, bx0, bx1, by0, by1 };
  };

  const g0 = groupFrom(0);
  const initX = clampC(0.5 * (g0.bx0 + g0.bx1));
  const initY = clampC(0.5 * (g0.by0 + g0.by1));
  let curTx = initX;
  let curTy = initY;
  const pans: PanStep[] = [];
  let lastPanEnd = points[0].t + 0.12;
  let i = g0.endIdx + 1;

  while (i < points.length) {
    const pt = points[i];
    if (Math.abs(pt.x - curTx) <= halfDz && Math.abs(pt.y - curTy) <= halfDz) {
      i += 1;
      continue;
    }

    if (
      Math.abs(pt.x - curTx) <= visibleHalf &&
      Math.abs(pt.y - curTy) <= visibleHalf &&
      i + 1 < points.length &&
      points[i + 1].t - pt.t <= detourSec &&
      Math.abs(points[i + 1].x - curTx) <= halfDz &&
      Math.abs(points[i + 1].y - curTy) <= halfDz
    ) {
      i += 1;
      continue;
    }

    const gi = groupFrom(i);
    const loX = Math.max(minC, gi.bx1 - comfortHalf);
    const hiX = Math.min(maxC, gi.bx0 + comfortHalf);
    const candX =
      loX <= hiX ? Math.min(hiX, Math.max(loX, curTx)) : clampC(0.5 * (gi.bx0 + gi.bx1));

    const loY = Math.max(minC, gi.by1 - comfortHalf);
    const hiY = Math.min(maxC, gi.by0 + comfortHalf);
    const candY =
      loY <= hiY ? Math.min(hiY, Math.max(loY, curTy)) : clampC(0.5 * (gi.by0 + gi.by1));

    const dist = Math.hypot(candX - curTx, candY - curTy);
    if (dist < hystMin) {
      i += 1;
      continue;
    }

    const minDur = 0.75 + 0.2 * s;
    const maxDur = 1.1 + 0.4 * s;
    const distNorm = Math.min(1, Math.max(0, dist / Math.max(0.15, viewW * 0.85)));
    const panDur = minDur + (maxDur - minDur) * distNorm;

    const idealStart = pt.t - panDur * 0.48;
    const panStart = Math.max(lastPanEnd + 0.08, idealStart);
    pans.push({
      start: panStart,
      dur: panDur,
      dx: candX - curTx,
      dy: candY - curTy,
    });
    curTx = candX;
    curTy = candY;
    lastPanEnd = panStart + panDur;
    i = gi.endIdx + 1;
  }

  return { initX, initY, pans };
}

/**
 * Gom click thành cụm zoom không chồng lấn + quỹ đạo pan ổn định — đồng nhất `export.rs::build_clusters`.
 */
function buildClusters(events: CursorEvent[], rawCfg: CameraConfig): ZoomCluster[] {
  const cfg = sanitizeCam(rawCfg);
  const leadIn = Math.min(0.55, cfg.zoomIn * 0.45);
  const minRest = 0.25;
  const clusters: ZoomCluster[] = [];

  for (const c of events) {
    if (c.kind !== "click") continue;
    const ct = c.t / 1000;
    const nextEnterStart = Math.max(0, ct - leadIn);
    const nextEnterEnd = nextEnterStart + cfg.zoomIn;
    const nextExitStart = Math.max(nextEnterEnd + 0.15, ct + cfg.hold);
    const nextExitEnd = nextExitStart + cfg.zoomOut;

    const last = clusters[clusters.length - 1];
    if (last && nextEnterStart <= last.exitEnd + minRest) {
      last.exitStart = Math.max(last.exitStart, nextExitStart);
      last.exitEnd = last.exitStart + cfg.zoomOut;
      last.points.push({ t: ct, x: c.x, y: c.y });
    } else {
      clusters.push({
        id: clusters.length,
        enterStart: nextEnterStart,
        enterEnd: nextEnterEnd,
        exitStart: nextExitStart,
        exitEnd: nextExitEnd,
        points: [{ t: ct, x: c.x, y: c.y }],
        initX: 0.5,
        initY: 0.5,
        pans: [],
      });
    }
  }

  for (let idx = 0; idx < clusters.length; idx++) {
    const { initX, initY, pans } = buildStabilizedPans(clusters[idx].points, cfg);
    clusters[idx].initX = initX;
    clusters[idx].initY = initY;
    if (pans.length > 0) {
      const lastPan = pans[pans.length - 1];
      const panEnd = lastPan.start + lastPan.dur;
      const maxExitStart =
        idx + 1 < clusters.length
          ? Math.max(clusters[idx].exitStart, clusters[idx + 1].enterStart - cfg.zoomOut - 0.05)
          : Infinity;
      clusters[idx].exitStart = Math.min(
        maxExitStart,
        Math.max(clusters[idx].exitStart, panEnd + 0.15)
      );
      clusters[idx].exitEnd = clusters[idx].exitStart + cfg.zoomOut;
    }
    clusters[idx].pans = pans;
  }

  return clusters;
}

function clusterTargetAt(cluster: ZoomCluster, t: number, cfg: CameraConfig) {
  const minC = 0.5 / cfg.zoom;
  const maxC = 1 - minC;
  const clampC = (v: number) => Math.min(maxC, Math.max(minC, v));
  let tx = cluster.initX;
  let ty = cluster.initY;
  for (const p of cluster.pans) {
    const w = smootherstep01((t - p.start) / Math.max(0.05, p.dur));
    tx += p.dx * w;
    ty += p.dy * w;
  }
  return { tx: clampC(tx), ty: clampC(ty) };
}

/**
 * Đánh giá camera liên tục C2 — đồng nhất hoàn toàn với `export.rs::camera_at`.
 */
function cameraAt(clusters: ZoomCluster[], t: number, rawCfg: CameraConfig) {
  const cfg = sanitizeCam(rawCfg);
  if (cfg.zoom <= 1.001 || clusters.length === 0) {
    return { k: 0, scale: 1, cxEff: 0.5, cyEff: 0.5 };
  }
  for (const c of clusters) {
    if (t < c.enterStart || t > c.exitEnd) continue;
    const kIn = smootherstep01((t - c.enterStart) / Math.max(0.05, c.enterEnd - c.enterStart));
    const kOut =
      1 - smootherstep01((t - c.exitStart) / Math.max(0.05, c.exitEnd - c.exitStart));
    const k = Math.min(1, Math.max(0, kIn * kOut));
    if (k <= 1e-7) break;

    const { tx, ty } = clusterTargetAt(c, t, cfg);
    const minC = 0.5 / cfg.zoom;
    const maxC = 1 - minC;
    const txClamped = Math.min(maxC, Math.max(minC, tx));
    const tyClamped = Math.min(maxC, Math.max(minC, ty));

    const left = (txClamped - minC) * k;
    const top = (tyClamped - minC) * k;
    const viewW = 1 - (1 - 1 / cfg.zoom) * k;
    const scale = 1 / viewW;
    return {
      k,
      scale,
      cxEff: left + viewW * 0.5,
      cyEff: top + viewW * 0.5,
    };
  }
  return { k: 0, scale: 1, cxEff: 0.5, cyEff: 0.5 };
}

/** Nội suy vị trí chuột O(log N) tại thời điểm tt (giây). */
function interpRawCursor(events: CursorEvent[], tt: number) {
  const n = events.length;
  if (n === 0) return { x: 0.5, y: 0.5 };
  const tMs = tt * 1000;
  if (tMs <= events[0].t) return { x: events[0].x, y: events[0].y };
  if (tMs >= events[n - 1].t) return { x: events[n - 1].x, y: events[n - 1].y };
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].t <= tMs) lo = mid;
    else hi = mid;
  }
  const a = events[lo];
  const b = events[hi];
  const span = Math.max(1, b.t - a.t);
  const f = (tMs - a.t) / span;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/** Làm mượt đường chuột + khóa điểm click (±75ms) đồng nhất `export.rs::cursor_at`. */
function cursorAt(events: CursorEvent[], clicks: CursorEvent[], t: number, smoothing: number) {
  if (!events.length) return { x: 0.5, y: 0.5 };
  let sx = 0;
  let sy = 0;
  if (smoothing <= 0.01) {
    const p = interpRawCursor(events, t);
    sx = p.x;
    sy = p.y;
  } else {
    const step = smoothing * 0.022;
    const weights = [0.34, 0.25, 0.19, 0.13, 0.09];
    let wTotal = 0;
    for (let i = 0; i < weights.length; i++) {
      const p = interpRawCursor(events, Math.max(0, t - i * step));
      sx += p.x * weights[i];
      sy += p.y * weights[i];
      wTotal += weights[i];
    }
    sx /= wTotal;
    sy /= wTotal;
  }
  const lockWin = 0.075;
  let bestClick: CursorEvent | null = null;
  let bestDist = lockWin;
  for (const c of clicks) {
    const d = Math.abs(t - c.t / 1000);
    if (d < bestDist) {
      bestDist = d;
      bestClick = c;
    }
  }
  if (bestClick) {
    const w = smootherstep01(1 - bestDist / lockWin);
    sx = sx + (bestClick.x - sx) * w;
    sy = sy + (bestClick.y - sy) * w;
  }
  return { x: sx, y: sy };
}

function fmtClock(s: number) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function fmtTimecode(s: number) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const tenth = Math.floor((s % 1) * 10);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${tenth}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [250, 204, 21];
}

/** Độ mờ con trỏ theo chế độ hiện chuột — đồng nhất với `export.rs::cursor_opacity_at`. */
function cursorOpacityAt(clicks: CursorEvent[], t: number, visibility: CursorVisibility): number {
  if (visibility === "always") return 1;
  const preWin = 0.35;
  const fadeIn = 0.15;
  const postWin = 0.8;
  const fadeOut = 0.25;
  let best = 0;
  for (const c of clicks) {
    const dt = t - c.t / 1000;
    if (dt < -preWin || dt > postWin) continue;
    let alpha = 1;
    if (dt < -preWin + fadeIn) {
      alpha = smootherstep01((dt + preWin) / fadeIn);
    } else if (dt > postWin - fadeOut) {
      alpha = 1 - smootherstep01((dt - (postWin - fadeOut)) / fadeOut);
    }
    if (alpha > best) best = alpha;
  }
  return best;
}

function CursorGraphic(props: { style: CursorStyle; highlightColor: string; sizePx: number }) {
  const { style, highlightColor, sizePx } = props;
  if (style === "windows") {
    return (
      <svg width={sizePx} height={sizePx} viewBox="0 0 32 32" aria-hidden="true">
        <path
          d="M4 2.5 L4 25 L9.3 19.9 L12.9 27.6 L15.9 26.2 L12.3 18.6 L19.8 18.6 Z"
          fill="#ffffff"
          stroke="#0e0f14"
          strokeWidth="2.35"
          strokeLinejoin="round"
          strokeLinecap="round"
          paintOrder="stroke fill"
        />
      </svg>
    );
  }
  if (style === "dot") {
    return (
      <svg width={sizePx} height={sizePx} viewBox="0 0 32 32" aria-hidden="true">
        <circle
          cx="16"
          cy="16"
          r="9.2"
          fill={highlightColor}
          stroke="#ffffff"
          strokeWidth="2.6"
        />
      </svg>
    );
  }
  if (style === "ring") {
    return (
      <svg width={sizePx} height={sizePx} viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="10.2" fill="none" stroke="rgba(14,15,20,0.72)" strokeWidth="5.2" />
        <circle cx="16" cy="16" r="10.2" fill="none" stroke={highlightColor} strokeWidth="2.8" />
      </svg>
    );
  }
  return (
    <svg width={sizePx} height={sizePx} viewBox="0 0 32 32" aria-hidden="true">
      <path
        d="M4 2.5 L4 25 L9.3 19.9 L12.9 27.6 L15.9 26.2 L12.3 18.6 L19.8 18.6 Z"
        fill="#0e0f12"
        stroke="#ffffff"
        strokeWidth="2.35"
        strokeLinejoin="round"
        strokeLinecap="round"
        paintOrder="stroke fill"
      />
    </svg>
  );
}

/** Thanh trượt tinh gọn kiểu Linear có thanh tiến trình tô màu theo tỉ lệ. */
function SliderRow(props: {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}) {
  const pct = ((props.value - props.min) / Math.max(1e-6, props.max - props.min)) * 100;
  return (
    <div className="ctrl-row">
      <div className="ctrl-head">
        <span>{props.label}</span>
        <span className="ctrl-val">{props.valueText}</span>
      </div>
      <input
        className="pro-slider"
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        style={{ ["--pct" as string]: `${pct}%` }}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </div>
  );
}

export default function App() {
  const [events, setEvents] = useState<CursorEvent[]>([]);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [videoUrl, setVideoUrl] = useState<string>("");
  const [videoPath, setVideoPath] = useState<string>("");
  const [status, setStatus] = useState<{ text: string; tone: "idle" | "ok" | "err" }>({
    text: "Sẵn sàng ghi màn hình hoặc nạp video để chỉnh sửa.",
    tone: "idle",
  });
  const [platform, setPlatform] = useState<PlatformInfo | null>(null);

  // Cấu hình camera mặc định: zoom vừa phải (1.65x), ổn định pan cao (75%), vào chậm 1.0s, ra chậm 1.35s, giữ 1.8s.
  const [zoom, setZoom] = useState(1.65);
  const [stability, setStability] = useState(0.75);
  const [zoomIn, setZoomIn] = useState(1.0);
  const [zoomOut, setZoomOut] = useState(1.35);
  const [hold, setHold] = useState(1.8);
  const [highlight, setHighlight] = useState(64);
  const [smoothing, setSmoothing] = useState(0.55);
  const [paddingPct, setPaddingPct] = useState(5.0);
  const [borderRadius, setBorderRadius] = useState(16);
  const [sourceAspect, setSourceAspect] = useState(16 / 10);
  const [exportAspect, setExportAspect] = useState<ExportAspect>("original");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("mp4");
  const [exportFps, setExportFps] = useState<ExportFps>(60);
  const [exportQuality, setExportQuality] = useState<ExportQuality>("balanced");
  const [cursorStyle, setCursorStyle] = useState<CursorStyle>("mac");
  const [cursorSize, setCursorSize] = useState(1.0);
  const [highlightColor, setHighlightColor] = useState("#facc15");
  const [cursorVisibility, setCursorVisibility] = useState<CursorVisibility>("always");
  const [textOverlays, setTextOverlays] = useState<TextOverlay[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [selectedMonitorId, setSelectedMonitorId] = useState<string>("");
  const [roi, setRoi] = useState<RoiRect | null>(null);
  const [roiModalOpen, setRoiModalOpen] = useState(false);
  const [draftRoi, setDraftRoi] = useState<RoiRect | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [bg, setBg] = useState(BG_PRESETS[0].css);
  const [selectedClick, setSelectedClick] = useState<CursorEvent | null>(null);
  const [busy, setBusy] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragModeRef = useRef<"none" | "scrub" | "trim-start" | "trim-end">("none");
  const roiSurfaceRef = useRef<HTMLDivElement>(null);
  const roiDragStartRef = useRef<{ x: number; y: number } | null>(null);

  const activeTrimEnd =
    duration > 0 ? Math.min(duration, trimEnd > 0 ? Math.max(0.2, trimEnd) : duration) : 0;
  const activeTrimStart =
    duration > 0 ? Math.max(0, Math.min(trimStart, Math.max(0, activeTrimEnd - 0.2))) : 0;
  const trimmedDuration = Math.max(0, activeTrimEnd - activeTrimStart);
  const isTrimmed =
    duration > 0 && (activeTrimStart > 0.05 || activeTrimEnd < duration - 0.05);

  const stageAspect =
    exportAspect === "16:9"
      ? 16 / 9
      : exportAspect === "9:16"
      ? 9 / 16
      : exportAspect === "1:1"
      ? 1
      : sourceAspect;

  const camCfg = useMemo<CameraConfig>(
    () => ({ zoom, zoomIn, zoomOut, hold, stability }),
    [zoom, zoomIn, zoomOut, hold, stability]
  );
  const sortedEvents = useMemo(() => [...events].sort((a, b) => a.t - b.t), [events]);
  const activeEvents = useMemo(() => {
    if (duration <= 0) return sortedEvents;
    return sortedEvents.filter((e) => {
      if (e.kind !== "click") return true;
      const ct = e.t / 1000;
      return ct >= activeTrimStart - 0.001 && ct <= activeTrimEnd + 0.001;
    });
  }, [sortedEvents, duration, activeTrimStart, activeTrimEnd]);
  const clusters = useMemo(() => buildClusters(activeEvents, camCfg), [activeEvents, camCfg]);
  const clicks = useMemo(() => sortedEvents.filter((e) => e.kind === "click"), [sortedEvents]);
  const activeClicks = useMemo(() => activeEvents.filter((e) => e.kind === "click"), [activeEvents]);

  useEffect(() => {
    invoke<PlatformInfo>("platform_info").then(setPlatform).catch(() => setPlatform(null));
    invoke<MonitorInfo[]>("list_monitors")
      .then((list) => {
        if (list.length > 0) {
          setMonitors(list);
          const primary = list.find((m) => m.primary) ?? list[0];
          setSelectedMonitorId((prev) => (prev && list.some((m) => m.id === prev) ? prev : primary.id));
        }
      })
      .catch(() => {
        const fallback: MonitorInfo = {
          id: "0",
          name: "Monitor 1",
          x: 0,
          y: 0,
          width: 1920,
          height: 1080,
          primary: true,
          scale: 1,
        };
        setMonitors([fallback]);
        setSelectedMonitorId("0");
      });
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    listen<ExportProgress>("export-progress", (ev) => {
      if (active) setExportProgress(ev.payload);
    })
      .then((fn) => {
        if (active) unlistenFn = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlistenFn) unlistenFn();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  // Keyboard shortcuts: Space play/pause, Backspace/Delete remove selected click, Escape close ROI modal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && roiModalOpen) {
        setRoiModalOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" && videoUrl) {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)) {
            seekTo(activeTrimStart);
          }
          return !p;
        });
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedClick) {
        e.preventDefault();
        setEvents((prev) => prev.filter((x) => x !== selectedClick));
        setSelectedClick(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoUrl, time, duration, selectedClick, activeTrimStart, activeTrimEnd, roiModalOpen]);

  // Đồng bộ playhead trực tiếp từ video.currentTime ở 60fps (tôn trọng trim in/out).
  useEffect(() => {
    if (!playing) {
      const v = videoRef.current;
      if (v && !v.paused) v.pause();
      return;
    }
    const v = videoRef.current;
    if (v && videoUrl) {
      const startPos =
        duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)
          ? activeTrimStart
          : time;
      if (Math.abs(v.currentTime - startPos) > 0.04) v.currentTime = startPos;
      v.play().catch(() => {});
      const tickVideo = () => {
        const curT = v.currentTime;
        const stopAt = duration > 0 ? activeTrimEnd : duration;
        if (v.ended || (stopAt > 0 && curT >= stopAt)) {
          setTime(stopAt);
          v.currentTime = stopAt;
          setPlaying(false);
          return;
        }
        setTime(curT);
        rafRef.current = requestAnimationFrame(tickVideo);
      };
      rafRef.current = requestAnimationFrame(tickVideo);
      return () => {
        cancelAnimationFrame(rafRef.current);
        v.pause();
      };
    }
    setPlaying(false);
  }, [playing, duration, videoUrl, activeTrimStart, activeTrimEnd]);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => setRecSecs((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  function seekTo(nextTime: number) {
    if (duration <= 0) return;
    const clamped = Math.min(duration, Math.max(0, nextTime));
    setTime(clamped);
    const v = videoRef.current;
    if (v && videoUrl) {
      v.currentTime = clamped;
    }
  }

  function timeFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el || duration <= 0) return 0;
    const r = el.getBoundingClientRect();
    const padLeft = 16 + 58; // padding-left (16px) + lane-label (58px)
    const padRight = 16;
    const usable = Math.max(1, r.width - padLeft - padRight);
    const ratio = Math.min(1, Math.max(0, (clientX - r.left - padLeft) / usable));
    return ratio * duration;
  }

  function applyTimelineDrag(clientX: number) {
    if (duration <= 0) return;
    const t = timeFromClientX(clientX);
    const mode = dragModeRef.current;
    if (mode === "trim-start") {
      const next = Math.min(activeTrimEnd - 0.3, Math.max(0, t));
      setTrimStart(next);
      seekTo(next);
    } else if (mode === "trim-end") {
      const next = Math.max(activeTrimStart + 0.3, Math.min(duration, t));
      setTrimEnd(next);
      seekTo(next);
    } else if (mode === "scrub") {
      seekTo(t);
    }
  }

  function resetTrimForDuration(dur: number) {
    setTrimStart(0);
    setTrimEnd(dur);
  }

  const cam = cameraAt(clusters, time, camCfg);
  const { scale, cxEff, cyEff, k } = cam;
  const cur = cursorAt(sortedEvents, activeClicks, time, smoothing);

  // Ripple preview: chỉ hiện khi dt >= 0, neo đúng điểm click trong đoạn cắt.
  const activeRipples =
    highlight > 0
      ? activeClicks
          .map((c, idx) => {
            const dt = time - c.t / 1000;
            if (dt < 0 || dt > RIPPLE_DURATION) return null;
            const p = dt / RIPPLE_DURATION;
            const ease = 1 - Math.pow(1 - p, 3);
            return {
              key: `${c.t}-${idx}`,
              x: c.x,
              y: c.y,
              size: (highlight * (0.35 + 1.0 * ease)) / scale,
              opacity: Math.pow(1 - p, 1.35),
            };
          })
          .filter((r): r is NonNullable<typeof r> => r !== null)
      : [];

  let pressScale = 1;
  for (const c of activeClicks) {
    const dt = time - c.t / 1000;
    if (dt >= 0 && dt <= CLICK_PRESS_DURATION) {
      const s = 1 - 0.16 * Math.sin((dt / CLICK_PRESS_DURATION) * Math.PI);
      if (s < pressScale) pressScale = s;
    }
  }

  const selectedMonitor: MonitorInfo = useMemo(() => {
    const found = monitors.find((m) => m.id === selectedMonitorId);
    if (found) return found;
    if (monitors.length > 0) return monitors[0];
    return {
      id: "0",
      name: "Monitor 1",
      x: 0,
      y: 0,
      width: platform?.screen_w || 1920,
      height: platform?.screen_h || 1080,
      primary: true,
      scale: 1,
    };
  }, [monitors, selectedMonitorId, platform]);

  const highlightRgb = useMemo(() => hexToRgb(highlightColor), [highlightColor]);
  const cursorOpacity = cursorOpacityAt(activeClicks, time, cursorVisibility);
  const isCenteredCursor = cursorStyle === "dot" || cursorStyle === "ring";
  const activeTextOverlays = useMemo(
    () => textOverlays.filter((ov) => time >= ov.start && time <= ov.end),
    [textOverlays, time]
  );
  const selectedTextOverlay = useMemo(
    () => textOverlays.find((ov) => ov.id === selectedTextId) ?? null,
    [textOverlays, selectedTextId]
  );

  function openRoiModal() {
    setDraftRoi(roi);
    setRoiModalOpen(true);
  }

  function updateRoiFromPointer(clientX: number, clientY: number) {
    const el = roiSurfaceRef.current;
    const start = roiDragStartRef.current;
    if (!el || !start) return;
    const rect = el.getBoundingClientRect();
    const cx = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    const cy = Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    const x = Math.min(start.x, cx);
    const y = Math.min(start.y, cy);
    const width = Math.abs(cx - start.x);
    const height = Math.abs(cy - start.y);
    if (width >= 0.03 && height >= 0.03) {
      setDraftRoi({ x, y, width, height });
    }
  }

  function addTextOverlay() {
    if (!videoUrl) return;
    const start = Number(time.toFixed(2));
    const maxEnd = duration > 0 ? duration : start + 3;
    const end = Number(Math.min(maxEnd, start + 3).toFixed(2));
    const safeEnd = end > start + 0.1 ? end : Number((start + 1).toFixed(2));
    const item: TextOverlay = {
      id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: "Caption text",
      start,
      end: safeEnd,
      x: 0.5,
      y: 0.86,
      font_size: 36,
      color: "#ffffff",
      bg: true,
    };
    setTextOverlays((prev) => [...prev, item].sort((a, b) => a.start - b.start));
    setSelectedTextId(item.id);
  }

  function updateTextOverlay(id: string, patch: Partial<TextOverlay>) {
    setTextOverlays((prev) =>
      prev.map((ov) => {
        if (ov.id !== id) return ov;
        const next = { ...ov, ...patch };
        if (next.start < 0) next.start = 0;
        if (next.end < next.start + 0.1) next.end = Number((next.start + 0.1).toFixed(2));
        return next;
      })
    );
  }

  function deleteTextOverlay(id: string) {
    setTextOverlays((prev) => prev.filter((ov) => ov.id !== id));
    if (selectedTextId === id) setSelectedTextId(null);
  }

  async function toggleRecord() {
    if (!recording) {
      setBusy("Starting recording…");
      try {
        await invoke("start_recording", {
          monitorId: selectedMonitorId || null,
          roi: roi ? { x: roi.x, y: roi.y, width: roi.width, height: roi.height } : null,
        });
        setPlaying(false);
        setRecording(true);
        setRecSecs(0);
        const areaDesc = roi
          ? `${Math.round(roi.width * selectedMonitor.width)}×${Math.round(roi.height * selectedMonitor.height)} area`
          : "Full screen";
        setStatus({
          text: `Recording ${selectedMonitor.name} (${areaDesc}) and tracking cursor/clicks in real time.`,
          tone: "idle",
        });
      } catch (e) {
        setStatus({
          text: "Could not start recording: " + String(e),
          tone: "err",
        });
      } finally {
        setBusy("");
      }
    } else {
      setBusy("Finalizing recording…");
      try {
        const r = await invoke<RecordResult>("stop_recording");
        setRecording(false);
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        setVideoPath(r.video_path);
        setVideoUrl(convertFileSrc(r.video_path));
        setEvents(r.events);
        setSelectedClick(null);
        const nextDur = Math.max(1, r.duration_ms / 1000);
        setDuration(nextDur);
        resetTrimForDuration(nextDur);
        setTime(0);
        const nClick = r.events.filter((e) => e.kind === "click").length;
        setStatus({
          text: `Saved recording (${nClick} clicks, ${r.events.length} cursor samples) — ${r.video_path}`,
          tone: "ok",
        });
      } catch (e) {
        setRecording(false);
        setStatus({ text: "Error stopping recording: " + String(e), tone: "err" });
      } finally {
        setBusy("");
      }
    }
  }

  function importVideo(f: File) {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(f);
    objectUrlRef.current = url;
    setVideoUrl(url);
    setVideoPath("");
    setEvents([]);
    setSelectedClick(null);
    setTrimStart(0);
    setTrimEnd(0);
    setTime(0);
    setPlaying(false);
    setStatus({
      text: `Đã nạp "${f.name}". Thêm mốc zoom trên timeline để xem trước hiệu ứng camera.`,
      tone: "ok",
    });
  }

  async function makeSample() {
    setBusy("Đang tạo clip kiểm thử bằng FFmpeg…");
    try {
      const p = await invoke<string>("create_sample_video");
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setVideoPath(p);
      setVideoUrl(convertFileSrc(p));
      setEvents(sampleEvents());
      setSelectedClick(null);
      setDuration(SAMPLE_DURATION);
      resetTrimForDuration(SAMPLE_DURATION);
      setTime(0);
      setPlaying(false);
      setStatus({ text: "Đã tạo clip kiểm thử 14s: " + p, tone: "ok" });
    } catch (e) {
      setStatus({ text: "Không tạo được clip kiểm thử: " + String(e), tone: "err" });
    } finally {
      setBusy("");
    }
  }

  async function exportVideo() {
    if (!videoPath) {
      setStatus({
        text: "Please record a screen or create a sample clip before exporting (browser-picked files have no native path).",
        tone: "err",
      });
      return;
    }
    const effectiveFps = exportFormat === "gif" ? 15 : exportFps;
    const fmtLabel =
      exportFormat === "gif"
        ? "GIF (15fps)"
        : `MP4 ${effectiveFps}fps (${exportQuality})`;
    const ratioLabel = exportAspect === "original" ? "Original" : exportAspect;
    setBusy(`Exporting ${fmtLabel} · ${ratioLabel}…`);
    setExportProgress({ percent: 0, frame: 0, total_frames: 0 });
    try {
      const out = await invoke<string>("export_video", {
        inputPath: videoPath,
        events: sortedEvents,
        zoom,
        hold,
        highlight: Math.round(highlight),
        smoothing,
        bg,
        zoomIn,
        zoomOut,
        paddingPct,
        borderRadius,
        stability,
        aspectRatio: exportAspect,
        format: exportFormat,
        trimStart: isTrimmed ? activeTrimStart : null,
        trimEnd: isTrimmed ? activeTrimEnd : null,
        fps: effectiveFps,
        quality: exportQuality,
        cursorStyle,
        cursorSize,
        highlightColor,
        cursorVisibility,
        textOverlays,
      });
      setStatus({ text: `Exported ${exportFormat.toUpperCase()}: ` + out, tone: "ok" });
    } catch (e) {
      setStatus({ text: "Export failed: " + String(e), tone: "err" });
    } finally {
      setBusy("");
      setExportProgress(null);
    }
  }

  function addZoomPoint() {
    if (!videoUrl || duration <= 0) return;
    const pt: CursorEvent = {
      t: Math.round(time * 1000),
      x: sortedEvents.length ? cur.x : 0.5,
      y: sortedEvents.length ? cur.y : 0.5,
      kind: "click",
    };
    setEvents((prev) => [...prev, pt].sort((a, b) => a.t - b.t));
    setSelectedClick(pt);
  }

  function deleteSelectedClick() {
    if (!selectedClick) return;
    setEvents((prev) => prev.filter((x) => x !== selectedClick));
    setSelectedClick(null);
  }

  const rulerTicks = useMemo(() => {
    const dur = Math.max(duration, 1);
    const step = dur <= 12 ? 2 : dur <= 30 ? 5 : dur <= 90 ? 10 : 20;
    const ticks: number[] = [];
    for (let s = 0; s <= dur; s += step) {
      ticks.push(s);
    }
    return ticks;
  }, [duration]);

  const backendLabel = platform
    ? `${platform.os === "macos" ? "macOS" : platform.os === "windows" ? "Windows" : platform.os} · ${
        platform.backend === "macos-screencapturekit"
          ? "ScreenCaptureKit"
          : platform.backend === "windows-graphics-capture"
          ? "WGC"
          : platform.arch
      }`
    : "Studio";

  return (
    <div className="studio">
      {/* TOP BAR */}
      <header className="topbar">
        <div className="tb-left">
          <div className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <rect x="3" y="4" width="18" height="14" rx="3.5" stroke="currentColor" strokeWidth="2" />
              <circle cx="12" cy="11" r="2.75" fill="currentColor" />
              <path d="M8.5 20.5h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
          <span className="brand-title">Smart Screen Recorder</span>
          <span className="sys-pill">
            <span className="dot ok" />
            {backendLabel}
          </span>
          {platform && (
            <span className="sys-pill">
              <span className={"dot " + (platform.ffmpeg ? "ok" : "warn")} />
              {platform.ffmpeg ? "FFmpeg" : "No FFmpeg"}
            </span>
          )}
        </div>

        <div className="tb-center">
          {monitors.length > 0 && (
            <select
              className="monitor-select"
              title="Select display to record"
              value={selectedMonitorId}
              disabled={recording || !!busy}
              onChange={(e) => {
                setSelectedMonitorId(e.target.value);
                setRoi(null);
              }}
            >
              {monitors.map((m, i) => (
                <option key={m.id} value={m.id}>
                  {m.name || `Monitor ${i + 1}`} · {m.width}×{m.height}
                  {m.primary ? " (Primary)" : ""}
                </option>
              ))}
            </select>
          )}
          <button
            className={"tb-btn" + (roi ? " area-active" : "")}
            onClick={openRoiModal}
            disabled={recording || !!busy}
            title="Select a screen region (ROI) to record"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 2v4H2" />
              <path d="M18 2v4h4" />
              <path d="M6 22v-4H2" />
              <path d="M18 22v-4h4" />
              <rect x="6" y="6" width="12" height="12" rx="1" strokeDasharray="3 2" />
            </svg>
            <span>Select area</span>
          </button>
          {roi && (
            <span className="roi-chip" title="Active capture area">
              <span>
                {Math.round(roi.width * selectedMonitor.width)}×
                {Math.round(roi.height * selectedMonitor.height)}
              </span>
              <button
                className="roi-chip-clear"
                title="Reset to Full screen"
                disabled={recording}
                onClick={() => setRoi(null)}
              >
                ×
              </button>
            </span>
          )}
          <button
            className={"rec-pill" + (recording ? " live" : "")}
            onClick={toggleRecord}
            disabled={!!busy}
          >
            <span className={"rec-led" + (recording ? " live" : "")} />
            <span>{recording ? `Stop · ${fmtClock(recSecs)}` : "Record"}</span>
          </button>
        </div>

        <div className="tb-right">
          <label className="tb-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span>Import</span>
            <input
              type="file"
              accept="video/*"
              hidden
              onChange={(e) => e.target.files?.[0] && importVideo(e.target.files[0])}
            />
          </label>

          <button
            className="tb-btn"
            title="Open recordings & exports folder"
            onClick={() =>
              invoke<string>("open_recordings_folder")
                .then((d) => setStatus({ text: "Folder: " + d, tone: "idle" }))
                .catch((e) => setStatus({ text: String(e), tone: "err" }))
            }
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span>Folder</span>
          </button>

          <button
            className="tb-btn primary"
            onClick={exportVideo}
            disabled={!!busy || !videoPath}
          >
            {busy ? (
              <span className="spinner" />
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            )}
            <span>{exportFormat === "gif" ? "Export GIF" : "Export MP4"}</span>
          </button>
        </div>
      </header>

      {/* WORKSPACE */}
      <div className="workspace">
        {/* LEFT COLUMN: STAGE + TIMELINE */}
        <section className="editor-col">
          <div className="canvas-area">
            <div className="canvas-inner">
              <div
                className="stage"
                style={{
                  background: bg,
                  ["--stage-ar" as string]: String(stageAspect),
                  padding: `${paddingPct}%`,
                }}
              >
                <div className="stage-pad">
                  <div
                    className="screen"
                    style={{
                      borderRadius: `${borderRadius}px`,
                      ["--src-ar" as string]: String(sourceAspect),
                    }}
                  >
                    {videoUrl ? (
                      <div
                        className="screen-viewport"
                        style={{
                          transform: `scale(${scale}) translate(${(0.5 - cxEff) * 100}%, ${(0.5 - cyEff) * 100}%)`,
                        }}
                      >
                        <video
                          ref={videoRef}
                          src={videoUrl}
                          muted
                          playsInline
                          onLoadedMetadata={(e) => {
                            const v = e.currentTarget;
                            if (v.duration && isFinite(v.duration)) {
                              setDuration(v.duration);
                              setTrimStart(0);
                              setTrimEnd(v.duration);
                            }
                            if (v.videoWidth && v.videoHeight) {
                              setSourceAspect(v.videoWidth / v.videoHeight);
                            }
                          }}
                        />
                    {activeRipples.map((rp) => {
                      const [rr, rg, rb] = highlightRgb;
                      return (
                        <div
                          key={rp.key}
                          className="ripple"
                          style={{
                            left: `${rp.x * 100}%`,
                            top: `${rp.y * 100}%`,
                            width: rp.size,
                            height: rp.size,
                            opacity: rp.opacity,
                            borderColor: highlightColor,
                            background: `radial-gradient(circle, rgba(${rr},${rg},${rb},0.28) 0%, rgba(${rr},${rg},${rb},0.08) 55%, rgba(${rr},${rg},${rb},0) 100%)`,
                            boxShadow: `0 0 0 3px rgba(${rr},${rg},${rb},0.22)`,
                          }}
                        />
                      );
                    })}
                    {sortedEvents.length > 0 && cursorOpacity > 0.004 && (
                      <div
                        className="cursor"
                        style={{
                          left: `${cur.x * 100}%`,
                          top: `${cur.y * 100}%`,
                          opacity: cursorOpacity,
                          transform: isCenteredCursor
                            ? `translate(-50%, -50%) scale(${(cursorSize * pressScale) / scale})`
                            : `translate(-12.5%, -7.8125%) scale(${(cursorSize * pressScale) / scale})`,
                          transformOrigin: isCenteredCursor ? "50% 50%" : "12.5% 7.8125%",
                        }}
                      >
                        <CursorGraphic
                          style={cursorStyle}
                          highlightColor={highlightColor}
                          sizePx={24}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="empty-stage">
                    {recording ? (
                      <div className="empty-card recording-card">
                        <div className="live-ring">
                          <span className="rec-led live" />
                        </div>
                        <h2>Đang ghi màn hình · {fmtClock(recSecs)}</h2>
                        <p>Mọi cú click và quỹ đạo chuột đang được ghi lại đồng bộ. Bấm dừng khi hoàn tất.</p>
                        <button className="hero-btn danger" onClick={toggleRecord} disabled={!!busy}>
                          Dừng quay và mở trình chỉnh sửa
                        </button>
                      </div>
                    ) : (
                      <div className="empty-card">
                        <div className="empty-icon">
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="3" width="20" height="14" rx="3" />
                            <line x1="8" y1="21" x2="16" y2="21" />
                            <line x1="12" y1="17" x2="12" y2="21" />
                          </svg>
                        </div>
                        <h2>Bắt đầu dự án quay màn hình mới</h2>
                        <p>
                          Ghi màn hình nguyên gốc độ nét cao, tự động phóng to và lia máy mượt mà theo từng cú click.
                        </p>
                        <div className="empty-actions">
                          <button className="hero-btn rec" onClick={toggleRecord} disabled={!!busy}>
                            <span className="rec-led" />
                            Bắt đầu quay màn hình
                          </button>
                          <label className="hero-btn ghost">
                            Mở video có sẵn
                            <input
                              type="file"
                              accept="video/*"
                              hidden
                              onChange={(e) => e.target.files?.[0] && importVideo(e.target.files[0])}
                            />
                          </label>
                        </div>
                        <button className="subtle-link" onClick={makeSample} disabled={!!busy}>
                          Hoặc tạo nhanh clip kiểm thử 14 giây bằng FFmpeg
                        </button>
                      </div>
                    )}
                  </div>
                )}
                    {videoUrl && activeTextOverlays.length > 0 && (
                      <div className="screen-overlays">
                        {activeTextOverlays.map((ov) => (
                          <div
                            key={ov.id}
                            className={"stage-text-item " + (ov.bg ? "with-bg" : "no-bg")}
                            style={{
                              left: `${ov.x * 100}%`,
                              top: `${ov.y * 100}%`,
                              color: ov.color,
                              fontSize: `${(ov.font_size / 1280) * 100}cqw`,
                            }}
                          >
                            {ov.text}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {videoUrl && k > 0.03 && (
                  <div className="hud-zoom">
                    <span className="hud-dot" />
                    {scale.toFixed(2)}×
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* TIMELINE DOCK */}
          <div className="timeline-dock">
            <div className="tl-toolbar">
              <div className="tl-transport">
                <button
                  className="icon-btn play-btn"
                  disabled={!videoUrl}
                  title="Phát / Tạm dừng (Space)"
                  onClick={() => {
                    if (!playing && duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)) {
                      seekTo(activeTrimStart);
                    }
                    setPlaying(!playing);
                  }}
                >
                  {playing ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                      <rect x="6" y="5" width="4.5" height="14" rx="1.2" />
                      <rect x="13.5" y="5" width="4.5" height="14" rx="1.2" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M7 5.2v13.6a1 1 0 0 0 1.52.85l10.6-6.8a1 1 0 0 0 0-1.7L8.52 4.35A1 1 0 0 0 7 5.2z" />
                    </svg>
                  )}
                </button>
                <button
                  className="icon-btn"
                  disabled={!videoUrl}
                  title="Về đầu đoạn cắt"
                  onClick={() => seekTo(activeTrimStart)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="19 20 9 12 19 4 19 20" />
                    <line x1="5" y1="19" x2="5" y2="5" />
                  </svg>
                </button>
                <span className="timecode">
                  <b>{fmtTimecode(time)}</b>
                  <span className="tc-sep">/</span>
                  <span>{fmtTimecode(duration)}</span>
                </span>
                {isTrimmed && (
                  <span className="meta-chip trim-chip">
                    Cắt: {fmtTimecode(activeTrimStart)}–{fmtTimecode(activeTrimEnd)} ({trimmedDuration.toFixed(1)}s)
                  </span>
                )}
              </div>

              <div className="tl-meta">
                <span className="meta-chip">{activeClicks.length} click</span>
                <span className="meta-chip">{clusters.length} cụm</span>
                <button
                  className="mini-btn"
                  disabled={!videoUrl || duration <= 0}
                  title="Đặt điểm cắt đầu tại vị trí thanh phát hiện tại"
                  onClick={() => {
                    const next = Math.min(activeTrimEnd - 0.3, Math.max(0, time));
                    setTrimStart(next);
                  }}
                >
                  Đặt đầu
                </button>
                <button
                  className="mini-btn"
                  disabled={!videoUrl || duration <= 0}
                  title="Đặt điểm cắt cuối tại vị trí thanh phát hiện tại"
                  onClick={() => {
                    const next = Math.max(activeTrimStart + 0.3, Math.min(duration, time));
                    setTrimEnd(next);
                  }}
                >
                  Đặt cuối
                </button>
                {isTrimmed && (
                  <button
                    className="mini-btn"
                    title="Khôi phục toàn bộ thời lượng video"
                    onClick={() => resetTrimForDuration(duration)}
                  >
                    Bỏ cắt
                  </button>
                )}
                <button
                  className="mini-btn"
                  disabled={!videoUrl}
                  onClick={addZoomPoint}
                >
                  + Zoom
                </button>
                <button
                  className="mini-btn"
                  disabled={!videoUrl}
                  onClick={addTextOverlay}
                  title="Add text overlay at current playhead (3s default)"
                >
                  + Add text
                </button>
                {selectedClick && (
                  <button className="mini-btn danger" onClick={deleteSelectedClick}>
                    Delete ({fmtTimecode(selectedClick.t / 1000)})
                  </button>
                )}
              </div>
            </div>

            <div
              ref={trackRef}
              className={"tl-body" + (!videoUrl ? " empty" : "")}
              onPointerDown={(e) => {
                if (!videoUrl || duration <= 0) return;
                dragModeRef.current = "scrub";
                e.currentTarget.setPointerCapture(e.pointerId);
                applyTimelineDrag(e.clientX);
              }}
              onPointerMove={(e) => {
                if (dragModeRef.current === "none") return;
                applyTimelineDrag(e.clientX);
              }}
              onPointerUp={() => {
                dragModeRef.current = "none";
              }}
            >
              {/* Ruler */}
              <div className="tl-ruler">
                {duration > 0 &&
                  rulerTicks.map((s) => (
                    <span
                      key={s}
                      className="tl-tick"
                      style={{ left: `${(s / duration) * 100}%` }}
                    >
                      {s}s
                    </span>
                  ))}
              </div>

              {/* Trim overlay & draggable handles */}
              {duration > 0 && (
                <div className="tl-trim-layer">
                  {activeTrimStart > 0.01 && (
                    <div
                      className="tl-trim-shade left"
                      style={{ width: `${(activeTrimStart / duration) * 100}%` }}
                    />
                  )}
                  {activeTrimEnd < duration - 0.01 && (
                    <div
                      className="tl-trim-shade right"
                      style={{
                        left: `${(activeTrimEnd / duration) * 100}%`,
                        width: `${((duration - activeTrimEnd) / duration) * 100}%`,
                      }}
                    />
                  )}
                  <div
                    className={"tl-trim-frame" + (isTrimmed ? " trimmed" : "")}
                    style={{
                      left: `${(activeTrimStart / duration) * 100}%`,
                      width: `${((activeTrimEnd - activeTrimStart) / duration) * 100}%`,
                    }}
                  >
                    <div
                      className="tl-trim-handle start"
                      title={`Kéo để cắt đầu (${fmtTimecode(activeTrimStart)})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        dragModeRef.current = "trim-start";
                        trackRef.current?.setPointerCapture(e.pointerId);
                      }}
                    />
                    <div
                      className="tl-trim-handle end"
                      title={`Kéo để cắt cuối (${fmtTimecode(activeTrimEnd)})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        dragModeRef.current = "trim-end";
                        trackRef.current?.setPointerCapture(e.pointerId);
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Lane 1: Zoom & Pan clusters */}
              <div className="tl-lane">
                <span className="lane-label">Camera</span>
                <div className="lane-track">
                  {duration <= 0 && (
                    <div className="lane-empty-hint">
                      Các cụm zoom &amp; pan tự động sẽ hiển thị tại đây sau khi quay hoặc nạp video
                    </div>
                  )}
                  {duration > 0 &&
                    clusters.map((cl) => {
                      const leftPct = (cl.enterStart / duration) * 100;
                      const widthPct = Math.max(
                        1.5,
                        ((Math.min(duration, cl.exitEnd) - cl.enterStart) / duration) * 100
                      );
                      const span = Math.max(0.05, cl.exitEnd - cl.enterStart);
                      const inFrac = ((cl.enterEnd - cl.enterStart) / span) * 100;
                      const outFrac = ((cl.exitEnd - cl.exitStart) / span) * 100;
                      return (
                        <div
                          key={cl.id}
                          className="tl-cluster"
                          title={`Cụm zoom ${cl.points.length} click · ${fmtTimecode(cl.enterStart)} – ${fmtTimecode(cl.exitEnd)}`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            ["--in" as string]: `${inFrac}%`,
                            ["--out" as string]: `${100 - outFrac}%`,
                          }}
                        >
                          <span>
                            {zoom.toFixed(2)}× {cl.points.length > 1 ? `· ${cl.points.length} điểm` : ""}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Lane 2: Click keyframes */}
              <div className="tl-lane compact">
                <span className="lane-label">Click</span>
                <div className="lane-track clicks-track">
                  {duration > 0 &&
                    clicks.map((c, i) => {
                      const isSel = selectedClick === c;
                      return (
                        <button
                          key={`${c.t}-${i}`}
                          className={"tl-keyframe" + (isSel ? " active" : "")}
                          title={`Click at ${fmtTimecode(c.t / 1000)} — select to inspect or press Delete`}
                          style={{ left: `${(c.t / 1000 / duration) * 100}%` }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedClick(isSel ? null : c);
                            seekTo(c.t / 1000);
                          }}
                        />
                      );
                    })}
                </div>
              </div>

              {/* Lane 3: Text overlays */}
              {textOverlays.length > 0 && (
                <div className="tl-lane compact" style={{ marginTop: 4 }}>
                  <span className="lane-label">Text</span>
                  <div className="lane-track">
                    {duration > 0 &&
                      textOverlays.map((ov) => {
                        const leftPct = Math.min(100, Math.max(0, (ov.start / duration) * 100));
                        const widthPct = Math.max(
                          2,
                          ((Math.min(duration, ov.end) - Math.max(0, ov.start)) / duration) * 100
                        );
                        const isSel = selectedTextId === ov.id;
                        return (
                          <div
                            key={ov.id}
                            className={"tl-text-bar" + (isSel ? " active" : "")}
                            title={`${ov.text} (${fmtTimecode(ov.start)} – ${fmtTimecode(ov.end)})`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedTextId(ov.id);
                              seekTo(ov.start);
                            }}
                          >
                            <span>{ov.text || "(empty)"}</span>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Playhead */}
              {duration > 0 && (
                <div
                  className="tl-playhead"
                  style={{
                    left: `calc(74px + (100% - 90px) * ${Math.min(1, Math.max(0, time / duration))})`,
                  }}
                >
                  <div className="tl-playhead-cap" />
                </div>
              )}
            </div>

            {exportProgress !== null && (
              <div className="export-progress-strip" role="progressbar" aria-valuenow={exportProgress.percent} aria-valuemin={0} aria-valuemax={100}>
                <div className="export-progress-head">
                  <span>Exporting… {exportProgress.percent}%</span>
                  {exportProgress.total_frames > 0 && (
                    <span className="export-progress-sub">
                      Frame {exportProgress.frame} / {exportProgress.total_frames}
                    </span>
                  )}
                </div>
                <div className="export-progress-track">
                  <div
                    className="export-progress-fill"
                    style={{ width: `${Math.min(100, Math.max(0, exportProgress.percent))}%` }}
                  />
                </div>
              </div>
            )}

            <div className="status-bar">
              <span className={"status-dot " + (busy ? "busy" : status.tone)} />
              <span className="status-text">{busy || status.text}</span>
            </div>
          </div>
        </section>

        {/* RIGHT INSPECTOR PANEL */}
        <aside className="inspector">
          <div className="insp-section">
            <div className="insp-title">Camera & Zoom</div>
            <SliderRow
              label="Độ sâu zoom"
              valueText={`${zoom.toFixed(2)}×`}
              min={1.2}
              max={2.6}
              step={0.05}
              value={zoom}
              onChange={setZoom}
            />
            <SliderRow
              label="Độ ổn định camera"
              valueText={`${Math.round(stability * 100)}% · an toàn ${Math.round((0.5 + 0.18 * stability) * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={stability}
              onChange={setStability}
            />
            <SliderRow
              label="Thời gian zoom vào"
              valueText={`${zoomIn.toFixed(2)}s`}
              min={0.4}
              max={1.8}
              step={0.05}
              value={zoomIn}
              onChange={setZoomIn}
            />
            <SliderRow
              label="Thời gian zoom ra"
              valueText={`${zoomOut.toFixed(2)}s`}
              min={0.5}
              max={2.4}
              step={0.05}
              value={zoomOut}
              onChange={setZoomOut}
            />
            <SliderRow
              label="Giữ sau cú click"
              valueText={`${hold.toFixed(1)}s`}
              min={0.6}
              max={3.5}
              step={0.1}
              value={hold}
              onChange={setHold}
            />
          </div>

          <div className="insp-section">
            <div className="insp-title">Cursor & Highlight</div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Cursor style</span>
                <span className="ctrl-val">
                  {CURSOR_STYLE_OPTIONS.find((o) => o.id === cursorStyle)?.label}
                </span>
              </div>
              <div className="seg-grid cols-4">
                {CURSOR_STYLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    className={"seg-btn" + (cursorStyle === opt.id ? " on" : "")}
                    onClick={() => setCursorStyle(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <SliderRow
              label="Cursor size"
              valueText={`${cursorSize.toFixed(2)}×`}
              min={0.75}
              max={2.0}
              step={0.05}
              value={cursorSize}
              onChange={setCursorSize}
            />
            <SliderRow
              label="Cursor smoothing"
              valueText={`${Math.round(smoothing * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={smoothing}
              onChange={setSmoothing}
            />
            <SliderRow
              label="Click ripple size"
              valueText={highlight === 0 ? "Off" : `${highlight}px`}
              min={0}
              max={110}
              step={2}
              value={highlight}
              onChange={setHighlight}
            />
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Highlight color</span>
                <span className="ctrl-val">{highlightColor.toUpperCase()}</span>
              </div>
              <div className="color-row">
                <input
                  type="color"
                  className="color-picker"
                  value={highlightColor}
                  onChange={(e) => setHighlightColor(e.target.value)}
                />
                <div className="color-presets">
                  {HIGHLIGHT_PRESETS.map((hex) => (
                    <button
                      key={hex}
                      className={"color-dot" + (highlightColor.toLowerCase() === hex ? " on" : "")}
                      style={{ background: hex }}
                      title={hex}
                      onClick={() => setHighlightColor(hex)}
                    />
                  ))}
                </div>
              </div>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={cursorVisibility === "click-only"}
                onChange={(e) =>
                  setCursorVisibility(e.target.checked ? "click-only" : "always")
                }
              />
              <span>Show cursor only on click</span>
            </label>
          </div>

          <div className="insp-section">
            <div className="insp-title-row">
              <div className="insp-title">Text Overlays</div>
              <button
                className="mini-btn"
                disabled={!videoUrl}
                onClick={addTextOverlay}
              >
                + Add text
              </button>
            </div>
            {textOverlays.length === 0 ? (
              <div className="empty-text-hint">
                Add captions timed to the playhead. They appear in both preview and export.
              </div>
            ) : (
              <div className="text-list">
                {textOverlays.map((ov) => (
                  <div
                    key={ov.id}
                    className={"text-item-row" + (selectedTextId === ov.id ? " on" : "")}
                    onClick={() => {
                      setSelectedTextId(ov.id);
                      seekTo(ov.start);
                    }}
                  >
                    <div className="text-item-meta">
                      <b>{ov.text || "(empty text)"}</b>
                      <span>
                        {fmtTimecode(ov.start)} – {fmtTimecode(ov.end)} · {ov.font_size}px
                      </span>
                    </div>
                    <button
                      className="roi-chip-clear"
                      title="Delete text overlay"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteTextOverlay(ov.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            {selectedTextOverlay && (
              <div className="text-editor-card">
                <input
                  className="text-input"
                  type="text"
                  value={selectedTextOverlay.text}
                  placeholder="Enter overlay text…"
                  onChange={(e) =>
                    updateTextOverlay(selectedTextOverlay.id, { text: e.target.value })
                  }
                />
                <div className="time-pair">
                  <label className="time-field">
                    <span>Start (s)</span>
                    <input
                      className="text-input"
                      type="number"
                      min={0}
                      max={duration > 0 ? duration : 9999}
                      step={0.1}
                      value={selectedTextOverlay.start}
                      onChange={(e) =>
                        updateTextOverlay(selectedTextOverlay.id, {
                          start: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  </label>
                  <label className="time-field">
                    <span>End (s)</span>
                    <input
                      className="text-input"
                      type="number"
                      min={0.1}
                      max={duration > 0 ? duration : 9999}
                      step={0.1}
                      value={selectedTextOverlay.end}
                      onChange={(e) =>
                        updateTextOverlay(selectedTextOverlay.id, {
                          end: Math.max(0.1, Number(e.target.value) || 0.1),
                        })
                      }
                    />
                  </label>
                </div>
                <div className="ctrl-row" style={{ marginBottom: 0 }}>
                  <div className="ctrl-head">
                    <span>Position</span>
                    <span className="ctrl-val">
                      {Math.round(selectedTextOverlay.x * 100)}%, {Math.round(selectedTextOverlay.y * 100)}%
                    </span>
                  </div>
                  <div className="pos-grid">
                    {TEXT_POS_PRESETS.map((p) => {
                      const active =
                        Math.abs(selectedTextOverlay.x - p.x) < 0.03 &&
                        Math.abs(selectedTextOverlay.y - p.y) < 0.03;
                      return (
                        <button
                          key={p.label}
                          className={"pos-btn" + (active ? " on" : "")}
                          onClick={() =>
                            updateTextOverlay(selectedTextOverlay.id, { x: p.x, y: p.y })
                          }
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <SliderRow
                  label="Position X"
                  valueText={`${Math.round(selectedTextOverlay.x * 100)}%`}
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={selectedTextOverlay.x}
                  onChange={(v) => updateTextOverlay(selectedTextOverlay.id, { x: v })}
                />
                <SliderRow
                  label="Position Y"
                  valueText={`${Math.round(selectedTextOverlay.y * 100)}%`}
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={selectedTextOverlay.y}
                  onChange={(v) => updateTextOverlay(selectedTextOverlay.id, { y: v })}
                />
                <SliderRow
                  label="Font size"
                  valueText={`${selectedTextOverlay.font_size}px`}
                  min={18}
                  max={72}
                  step={2}
                  value={selectedTextOverlay.font_size}
                  onChange={(v) => updateTextOverlay(selectedTextOverlay.id, { font_size: v })}
                />
                <div className="color-row" style={{ justifyContent: "space-between" }}>
                  <div className="color-row">
                    <input
                      type="color"
                      className="color-picker"
                      value={selectedTextOverlay.color}
                      onChange={(e) =>
                        updateTextOverlay(selectedTextOverlay.id, { color: e.target.value })
                      }
                    />
                    <span className="ctrl-val">{selectedTextOverlay.color.toUpperCase()}</span>
                  </div>
                  <label className="check-row" style={{ marginTop: 0 }}>
                    <input
                      type="checkbox"
                      checked={selectedTextOverlay.bg}
                      onChange={(e) =>
                        updateTextOverlay(selectedTextOverlay.id, { bg: e.target.checked })
                      }
                    />
                    <span>Backdrop</span>
                  </label>
                </div>
                <button
                  className="mini-btn danger"
                  onClick={() => deleteTextOverlay(selectedTextOverlay.id)}
                >
                  Delete text
                </button>
              </div>
            )}
          </div>

          <div className="insp-section">
            <div className="insp-title">Frame & Export</div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Aspect ratio</span>
                <span className="ctrl-val">
                  {exportAspect === "original" ? "Original" : exportAspect}
                </span>
              </div>
              <div className="seg-grid cols-4">
                {ASPECT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    className={"seg-btn" + (exportAspect === opt.id ? " on" : "")}
                    onClick={() => setExportAspect(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Format</span>
                <span className="ctrl-val">
                  {exportFormat === "gif" ? "GIF · 15fps" : `MP4 · ${exportFps}fps`}
                </span>
              </div>
              <div className="seg-grid cols-2">
                <button
                  className={"seg-btn" + (exportFormat === "mp4" ? " on" : "")}
                  onClick={() => setExportFormat("mp4")}
                >
                  MP4 (Video)
                </button>
                <button
                  className={"seg-btn" + (exportFormat === "gif" ? " on" : "")}
                  onClick={() => setExportFormat("gif")}
                >
                  GIF (Animated)
                </button>
              </div>
            </div>
            {exportFormat === "mp4" && (
              <>
                <div className="ctrl-row">
                  <div className="ctrl-head">
                    <span>FPS</span>
                    <span className="ctrl-val">{exportFps} fps</span>
                  </div>
                  <div className="seg-grid cols-3">
                    {FPS_OPTIONS.map((fpsVal) => (
                      <button
                        key={fpsVal}
                        className={"seg-btn" + (exportFps === fpsVal ? " on" : "")}
                        onClick={() => setExportFps(fpsVal)}
                      >
                        {fpsVal} fps
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ctrl-row">
                  <div className="ctrl-head">
                    <span>Quality</span>
                    <span className="ctrl-val">
                      {QUALITY_OPTIONS.find((q) => q.id === exportQuality)?.label}
                    </span>
                  </div>
                  <div className="seg-grid cols-3">
                    {QUALITY_OPTIONS.map((q) => (
                      <button
                        key={q.id}
                        className={"seg-btn" + (exportQuality === q.id ? " on" : "")}
                        onClick={() => setExportQuality(q.id)}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                  <div className="ctrl-hint">
                    {QUALITY_OPTIONS.find((q) => q.id === exportQuality)?.hint}
                  </div>
                </div>
              </>
            )}
            <div className="swatch-grid">
              {BG_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  title={preset.name}
                  className={"swatch" + (bg === preset.css ? " on" : "")}
                  style={{ background: preset.css }}
                  onClick={() => setBg(preset.css)}
                />
              ))}
            </div>
            <SliderRow
              label="Frame padding"
              valueText={`${paddingPct.toFixed(1)}%`}
              min={0}
              max={10}
              step={0.5}
              value={paddingPct}
              onChange={setPaddingPct}
            />
            <SliderRow
              label="Corner radius"
              valueText={`${borderRadius}px`}
              min={0}
              max={28}
              step={1}
              value={borderRadius}
              onChange={setBorderRadius}
            />
          </div>

          <div className="insp-section specs-card">
            <div className="spec-row">
              <span>Pan stabilization</span>
              <b>Dead zone · Hysteresis</b>
            </div>
            <div className="spec-row">
              <span>Output</span>
              <b>
                {exportFormat.toUpperCase()} {exportFormat === "gif" ? "15fps" : `${exportFps}fps · ${exportQuality}`} ·{" "}
                {exportAspect === "original" ? "Original" : exportAspect}
              </b>
            </div>
            <div className="spec-row">
              <span>Clip range</span>
              <b>
                {duration > 0
                  ? isTrimmed
                    ? `Trimmed (${trimmedDuration.toFixed(1)}s)`
                    : `Full (${duration.toFixed(1)}s)`
                  : "No video loaded"}
              </b>
            </div>
            <div className="spec-row">
              <span>Text overlays</span>
              <b>{textOverlays.length}</b>
            </div>
            <div className="spec-row">
              <span>Audio</span>
              <b>{exportFormat === "gif" ? "None (GIF)" : "Original (AAC)"}</b>
            </div>
          </div>
        </aside>
      </div>

      {/* ROI SELECTION OVERLAY */}
      {roiModalOpen && (
        <div className="roi-overlay">
          <div className="roi-header">
            <div className="roi-header-left">
              <h3>Select capture area</h3>
              <span className="sys-pill">
                {selectedMonitor.name} · {selectedMonitor.width}×{selectedMonitor.height}
                {selectedMonitor.primary ? " (Primary)" : ""}
              </span>
              {draftRoi && (
                <span className="roi-chip">
                  {Math.round(draftRoi.width * selectedMonitor.width)} ×{" "}
                  {Math.round(draftRoi.height * selectedMonitor.height)} px
                </span>
              )}
            </div>
            <div className="roi-header-actions">
              <button
                className="tb-btn"
                onClick={() => {
                  setDraftRoi(null);
                  setRoi(null);
                  setRoiModalOpen(false);
                }}
              >
                Full screen
              </button>
              <button className="tb-btn" onClick={() => setRoiModalOpen(false)}>
                Cancel
              </button>
              <button
                className="tb-btn primary"
                onClick={() => {
                  setRoi(draftRoi);
                  setRoiModalOpen(false);
                }}
              >
                {draftRoi ? "Apply area" : "Use full screen"}
              </button>
            </div>
          </div>

          <div className="roi-stage-wrap">
            <div
              ref={roiSurfaceRef}
              className="roi-monitor-surface"
              style={{
                ["--mon-ar" as string]: String(
                  selectedMonitor.width / Math.max(1, selectedMonitor.height)
                ),
              }}
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const sx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                const sy = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                roiDragStartRef.current = { x: sx, y: sy };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!roiDragStartRef.current) return;
                updateRoiFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={(e) => {
                if (!roiDragStartRef.current) return;
                updateRoiFromPointer(e.clientX, e.clientY);
                roiDragStartRef.current = null;
              }}
            >
              {!draftRoi && (
                <div className="roi-surface-hint">
                  <b>Click and drag to select capture area</b>
                  <span>
                    Simulated {selectedMonitor.name} ({selectedMonitor.width}×{selectedMonitor.height})
                  </span>
                </div>
              )}
              {draftRoi && (
                <div
                  className="roi-selection-box"
                  style={{
                    left: `${draftRoi.x * 100}%`,
                    top: `${draftRoi.y * 100}%`,
                    width: `${draftRoi.width * 100}%`,
                    height: `${draftRoi.height * 100}%`,
                  }}
                >
                  <div className="roi-selection-badge">
                    <span>
                      {Math.round(draftRoi.width * selectedMonitor.width)} ×{" "}
                      {Math.round(draftRoi.height * selectedMonitor.height)} px
                    </span>
                    <button
                      className="roi-chip-clear"
                      title="Clear area"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDraftRoi(null);
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* FLOATING RECORDING HUD */}
      {recording && (
        <div className="rec-hud">
          <span className="rec-led live" />
          <div className="rec-hud-info">
            <b>Đang ghi màn hình · {fmtClock(recSecs)}</b>
            <span>Đang đồng bộ vị trí chuột & cú click</span>
          </div>
          <button className="rec-hud-stop" onClick={toggleRecord} disabled={!!busy}>
            Dừng quay
          </button>
        </div>
      )}
    </div>
  );
}
