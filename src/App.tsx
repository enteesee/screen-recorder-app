import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog, ask as askDialog } from "@tauri-apps/plugin-dialog";
import {
  canonicalProject,
  normalizeProject,
  parseProject,
  projectNameFromPath,
  serializeProject,
  type ProjectFile,
} from "./project";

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
  anticipate: boolean;
  lead: number;
};
type ExportAspect = "original" | "16:9" | "9:16" | "1:1";
type ExportFormat = "mp4" | "gif";
type CursorStyle = "classic" | "white" | "accent" | "dot";
type Compression = "light" | "balanced" | "quality";
type MonitorInfo = {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
};
type Roi = { x: number; y: number; width: number; height: number };
type TextOverlay = {
  id: number;
  text: string;
  start: number;
  end: number;
  x: number;
  y: number;
  size: number;
  color: string;
  bgEnabled: boolean;
  bgColor: string;
  bgRadius: number;
  bold: boolean;
  italic: boolean;
};
const CURSOR_STYLES: { id: CursorStyle; label: string; fill: string; stroke: string }[] = [
  { id: "classic", label: "Cổ điển", fill: "#0e0f12", stroke: "#ffffff" },
  { id: "white", label: "Trắng", fill: "#ffffff", stroke: "#0e0f12" },
  { id: "accent", label: "Tím", fill: "#6366f1", stroke: "#ffffff" },
  { id: "dot", label: "Chấm", fill: "#f59e0b", stroke: "#ffffff" },
];
const COMPRESSIONS: { id: Compression; label: string; hint: string }[] = [
  { id: "light", label: "Nhẹ", hint: "CRF 28" },
  { id: "balanced", label: "Cân bằng", hint: "CRF 23" },
  { id: "quality", label: "Chất lượng", hint: "CRF 19" },
];
const ASPECT_OPTIONS: { id: ExportAspect; label: string }[] = [
  { id: "original", label: "Gốc" },
  { id: "16:9", label: "16:9" },
  { id: "9:16", label: "9:16" },
  { id: "1:1", label: "1:1" },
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
  {
    name: "Sakura Pink",
    css: "linear-gradient(135deg,#831843,#db2777 52%,#f472b6)",
  },
  {
    name: "Teal Lagoon",
    css: "linear-gradient(135deg,#042f2e,#0d9488 52%,#2dd4bf)",
  },
  {
    name: "Sunset Amber",
    css: "linear-gradient(135deg,#431407,#ea580c 52%,#fbbf24)",
  },
  {
    name: "Rose Gold",
    css: "linear-gradient(135deg,#4c0519,#be123c 52%,#fb7185)",
  },
  {
    name: "Mint Fresh",
    css: "linear-gradient(135deg,#022c22,#059669 52%,#6ee7b7)",
  },
  {
    name: "Graphite",
    css: "linear-gradient(135deg,#09090b,#27272a 55%,#52525b)",
  },
  {
    name: "Sky Light",
    css: "linear-gradient(135deg,#e0f2fe,#7dd3fc 52%,#38bdf8)",
  },
  {
    name: "Lavender Light",
    css: "linear-gradient(135deg,#ede9fe,#c4b5fd 52%,#a78bfa)",
  },
  {
    name: "Peach Light",
    css: "linear-gradient(135deg,#fff7ed,#fed7aa 52%,#fdba74)",
  },
  // Gradient mềm nhiều lớp kiểu hình nền macOS (tự phối màu, không dùng asset Apple).
  // Góc 135deg + stop % để export render khớp preview từng màu.
  { name: "Hoàng hôn tím", css: "linear-gradient(135deg,#2e1065 0%,#7c3aed 35%,#db2777 70%,#fb923c 100%)" },
  { name: "Biển sâu", css: "linear-gradient(135deg,#082f49 0%,#0369a1 38%,#0891b2 72%,#2dd4bf 100%)" },
  { name: "Rừng sương", css: "linear-gradient(135deg,#052e16 0%,#166534 38%,#059669 72%,#a7f3d0 100%)" },
  { name: "Bình minh hồng", css: "linear-gradient(135deg,#500724 0%,#be185d 35%,#f472b6 70%,#fde68a 100%)" },
  { name: "Thung lũng xanh", css: "linear-gradient(135deg,#172554 0%,#1d4ed8 38%,#38bdf8 72%,#bae6fd 100%)" },
  { name: "Sa mạc cát", css: "linear-gradient(135deg,#451a03 0%,#b45309 38%,#f59e0b 72%,#fde68a 100%)" },
  { name: "Đêm sao", css: "linear-gradient(135deg,#020617 0%,#1e293b 40%,#4338ca 75%,#7e22ce 100%)" },
  { name: "Hồ băng", css: "linear-gradient(135deg,#0c4a6e 0%,#0284c7 35%,#7dd3fc 70%,#e0f2fe 100%)" },
  { name: "Vườn xuân", css: "linear-gradient(135deg,#14532d 0%,#65a30d 38%,#facc15 75%,#fef9c3 100%)" },
  { name: "Núi lửa dịu", css: "linear-gradient(135deg,#450a0a 0%,#991b1b 38%,#ea580c 72%,#fbbf24 100%)" },
  { name: "Solid Indigo", css: "#4338ca" },
  { name: "Solid Black", css: "#000000" },
  { name: "Solid White", css: "#ffffff" },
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
    anticipate: cfg.anticipate,
    lead: Math.min(1.5, Math.max(0.3, cfg.lead)),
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

    // Đón đầu: pan gần như tới nơi trước click (85% hành trình), phần còn lại lắng nhẹ sau click.
    const idealStart = pt.t - panDur * (cfg.anticipate ? 0.85 : 0.48);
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
  const minRest = 0.25;
  const clusters: ZoomCluster[] = [];

  for (const c of events) {
    if (c.kind !== "click") continue;
    const ct = c.t / 1000;
    // Đón đầu: zoom vào [click - lead, click] — đầy zoom đúng lúc click, tâm trượt dần
    // về điểm click trong lúc zoom (kẹp ở đầu video nếu click quá sớm).
    // Tắt đón đầu: giữ hành vi cũ, bắt đầu trước click một đoạn ngắn rồi đầy sau click.
    const nextEnterStart = cfg.anticipate
      ? Math.max(0, ct - cfg.lead)
      : Math.max(0, ct - Math.min(0.55, cfg.zoomIn * 0.45));
    const nextEnterEnd = cfg.anticipate ? Math.max(ct, 0.05) : nextEnterStart + cfg.zoomIn;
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

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return `rgba(0,0,0,${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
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
  const [anticipate, setAnticipate] = useState(true);
  const [zoomLead, setZoomLead] = useState(0.7);
  const [highlight, setHighlight] = useState(64);
  const [smoothing, setSmoothing] = useState(0.55);
  const [paddingPct, setPaddingPct] = useState(5.0);
  const [borderRadius, setBorderRadius] = useState(16);
  const [sourceAspect, setSourceAspect] = useState(16 / 10);
  const [exportAspect, setExportAspect] = useState<ExportAspect>("original");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("mp4");
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [bg, setBg] = useState(BG_PRESETS[0].css);
  const [selectedClick, setSelectedClick] = useState<CursorEvent | null>(null);
  const [busy, setBusy] = useState("");
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [monitorIndex, setMonitorIndex] = useState(0);
  const [roiEnabled, setRoiEnabled] = useState(false);
  const [roi, setRoi] = useState<Roi>({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
  const [exportFps, setExportFps] = useState(30);
  const [compression, setCompression] = useState<Compression>("balanced");
  const [cursorStyle, setCursorStyle] = useState<CursorStyle>("classic");
  const [cursorSize, setCursorSize] = useState(1);
  const [highlightColor, setHighlightColor] = useState("#facc15");
  const [cursorVisibility, setCursorVisibility] = useState<"always" | "click">("always");
  const [textOverlays, setTextOverlays] = useState<TextOverlay[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<number | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [lastSavedCanonical, setLastSavedCanonical] = useState("");
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [showRecent, setShowRecent] = useState(false);
  // Ảnh/video overlay: chưa có UI (đợt sau), giữ nguyên qua lưu/mở để không mất dữ liệu.
  const [mediaOverlays, setMediaOverlays] = useState<unknown[]>([]);
  const draftReadyRef = useRef(false);
  const preserveTrimRef = useRef(false);
  const saveProjectRef = useRef<(saveAs: boolean) => Promise<void>>(async () => {});
  const openProjectRef = useRef<() => Promise<void>>(async () => {});
  const textDragRef = useRef<{
    id: number;
    grabDX: number;
    grabDY: number;
    elW: number;
    elH: number;
    rect: DOMRect;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragModeRef = useRef<"none" | "scrub" | "trim-start" | "trim-end">("none");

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
    () => ({ zoom, zoomIn, zoomOut, hold, stability, anticipate, lead: zoomLead }),
    [zoom, zoomIn, zoomOut, hold, stability, anticipate, zoomLead]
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

  // ── Project (.ssrproj): snapshot toàn bộ trạng thái editor ────────────────
  const currentProject = useMemo<ProjectFile>(
    () => ({
      version: 1,
      app: "Smart Screen Recorder",
      savedAt: new Date().toISOString(),
      videoPath,
      duration,
      sourceAspect,
      events: sortedEvents,
      editor: {
        zoom,
        stability,
        zoomIn,
        zoomOut,
        hold,
        anticipate,
        zoomLead,
        smoothing,
        highlight,
        cursorStyle,
        cursorSize,
        highlightColor,
        cursorVisibility,
        bg,
        paddingPct,
        borderRadius,
        exportAspect,
        exportFormat,
        exportFps,
        compression,
        trimStart,
        trimEnd,
        textOverlays,
        mediaOverlays,
        monitorIndex,
        roiEnabled,
        roi,
      },
    }),
    [
      videoPath, duration, sourceAspect, sortedEvents, zoom, stability, zoomIn, zoomOut,
      hold, anticipate, zoomLead, smoothing, highlight, cursorStyle, cursorSize,
      highlightColor, cursorVisibility, bg, paddingPct, borderRadius, exportAspect,
      exportFormat, exportFps, compression, trimStart, trimEnd, textOverlays,
      mediaOverlays, monitorIndex, roiEnabled, roi,
    ]
  );
  const currentCanonical = useMemo(() => canonicalProject(currentProject), [currentProject]);
  const hasProjectContent = !!videoPath || events.length > 0 || textOverlays.length > 0;
  const projectDirty = hasProjectContent && currentCanonical !== lastSavedCanonical;
  const projectName = projectPath ? projectNameFromPath(projectPath) : "Project mới";

  useEffect(() => {
    document.title = `${projectDirty ? "● " : ""}${projectName} — Smart Screen Recorder`;
  }, [projectDirty, projectName]);

  function applyProject(p: ProjectFile, path: string | null, markSaved: boolean) {
    const e = p.editor;
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    preserveTrimRef.current = true;
    setVideoPath(p.videoPath);
    setVideoUrl(p.videoPath ? convertFileSrc(p.videoPath) : "");
    setEvents(p.events);
    setDuration(p.duration);
    setSourceAspect(p.sourceAspect);
    setZoom(e.zoom);
    setStability(e.stability);
    setZoomIn(e.zoomIn);
    setZoomOut(e.zoomOut);
    setHold(e.hold);
    setAnticipate(e.anticipate);
    setZoomLead(e.zoomLead);
    setSmoothing(e.smoothing);
    setHighlight(e.highlight);
    setCursorStyle(
      (["classic", "white", "accent", "dot"].includes(e.cursorStyle)
        ? e.cursorStyle
        : "classic") as CursorStyle
    );
    setCursorSize(e.cursorSize);
    setHighlightColor(e.highlightColor);
    setCursorVisibility(e.cursorVisibility === "click" ? "click" : "always");
    setBg(e.bg);
    setPaddingPct(e.paddingPct);
    setBorderRadius(e.borderRadius);
    setExportAspect(
      (["original", "16:9", "9:16", "1:1"].includes(e.exportAspect)
        ? e.exportAspect
        : "original") as ExportAspect
    );
    setExportFormat(e.exportFormat === "gif" ? "gif" : "mp4");
    setExportFps(e.exportFps);
    setCompression(
      (["light", "balanced", "quality"].includes(e.compression)
        ? e.compression
        : "balanced") as Compression
    );
    setTrimStart(e.trimStart);
    setTrimEnd(e.trimEnd);
    setTextOverlays(e.textOverlays);
    setMediaOverlays(e.mediaOverlays);
    setMonitorIndex(e.monitorIndex);
    setRoiEnabled(e.roiEnabled);
    setRoi(e.roi);
    setSelectedClick(null);
    setSelectedTextId(null);
    setTime(0);
    setPlaying(false);
    setProjectPath(path);
    setLastSavedCanonical(markSaved ? canonicalProject(p) : "");
  }

  /** Video gốc thiếu/không có đường dẫn: mời người dùng chỉ lại file. Null = hủy. */
  async function ensureProjectVideo(p: ProjectFile): Promise<ProjectFile | null> {
    if (p.videoPath && (await invoke<boolean>("file_exists", { path: p.videoPath }))) return p;
    const picked = await openDialog({
      title: p.videoPath
        ? "Không thấy video gốc — hãy chọn lại file video"
        : "Project chưa có video — hãy chọn file video",
      multiple: false,
      filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "avi"] }],
    });
    if (!picked || Array.isArray(picked)) return null;
    return { ...p, videoPath: picked };
  }

  async function confirmDiscardUnsaved(): Promise<boolean> {
    if (!projectDirty) return true;
    try {
      return await askDialog(
        "Project đang có thay đổi chưa lưu. Bỏ các thay đổi này và tiếp tục?",
        {
          title: "Chưa lưu project",
          kind: "warning",
          okLabel: "Bỏ thay đổi",
          cancelLabel: "Ở lại",
        }
      );
    } catch {
      return true;
    }
  }

  async function saveProject(saveAs: boolean) {
    try {
      let path = saveAs ? null : projectPath;
      if (!path) {
        const picked = await saveDialog({
          title: "Lưu project",
          defaultPath: `${projectName}.ssrproj`,
          filters: [{ name: "Smart Screen Recorder Project", extensions: ["ssrproj"] }],
        });
        if (!picked) return;
        path = /\.ssrproj$/i.test(picked) ? picked : `${picked}.ssrproj`;
      }
      const snapshot: ProjectFile = { ...currentProject, savedAt: new Date().toISOString() };
      await invoke("write_text_file", { path, contents: serializeProject(snapshot) });
      setProjectPath(path);
      setLastSavedCanonical(canonicalProject(snapshot));
      invoke<string[]>("add_recent_project", { path }).then(setRecentProjects).catch(() => {});
      setStatus({
        text: snapshot.videoPath
          ? `Đã lưu project: ${path}`
          : `Đã lưu project (chưa gắn video gốc): ${path}`,
        tone: "ok",
      });
    } catch (e) {
      setStatus({ text: "Lưu project thất bại: " + String(e), tone: "err" });
    }
  }

  async function openProjectFromPath(path: string) {
    const text = await invoke<string>("read_text_file", { path });
    const parsed = parseProject(text);
    const withVideo = await ensureProjectVideo(parsed);
    if (!withVideo) {
      setStatus({
        text: "Đã hủy mở project vì chưa chọn lại file video gốc.",
        tone: "err",
      });
      return;
    }
    applyProject(withVideo, path, withVideo.videoPath === parsed.videoPath);
    invoke<string[]>("add_recent_project", { path }).then(setRecentProjects).catch(() => {});
    setStatus({ text: `Đã mở project: ${path}`, tone: "ok" });
  }

  async function openProject() {
    try {
      if (!(await confirmDiscardUnsaved())) return;
      const picked = await openDialog({
        title: "Mở project",
        multiple: false,
        filters: [{ name: "Smart Screen Recorder Project", extensions: ["ssrproj", "json"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      await openProjectFromPath(picked);
    } catch (e) {
      setStatus({ text: "Mở project thất bại: " + String(e), tone: "err" });
    }
  }

  saveProjectRef.current = saveProject;
  openProjectRef.current = openProject;

  // Ctrl+S lưu project / Ctrl+Shift+S lưu thành / Ctrl+O mở — toàn app,
  // kể cả khi đang focus ô nhập hay panel (bắt ở capture phase).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        e.stopPropagation();
        void saveProjectRef.current(e.shiftKey);
      } else if (key === "o") {
        e.preventDefault();
        e.stopPropagation();
        void openProjectRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Khởi động: nạp project gần đây + mời khôi phục draft phiên trước.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const recent = await invoke<string[]>("get_recent_projects");
        if (!cancelled) setRecentProjects(recent);
        const draftText = await invoke<string | null>("load_draft");
        if (cancelled || !draftText) return;
        const wrapper = JSON.parse(draftText) as { projectPath?: string | null; project?: unknown };
        const draft = normalizeProject(wrapper.project);
        if (!draft.videoPath && draft.events.length === 0 && draft.editor.textOverlays.length === 0) {
          return;
        }
        const restore = await askDialog(
          "Có phiên chỉnh sửa trước chưa lưu thành project. Khôi phục lại không?",
          {
            title: "Khôi phục phiên trước",
            kind: "info",
            okLabel: "Khôi phục",
            cancelLabel: "Bỏ qua",
          }
        );
        if (cancelled) return;
        if (!restore) {
          await invoke("clear_draft").catch(() => {});
          return;
        }
        const withVideo = await ensureProjectVideo(draft);
        // Hủy chọn video vẫn khôi phục cài đặt/chữ để không mất việc.
        applyProject(withVideo ?? { ...draft, videoPath: "" }, wrapper.projectPath ?? null, false);
        setStatus({
          text: withVideo
            ? "Đã khôi phục phiên chỉnh sửa trước. Bấm Ctrl+S để lưu project."
            : "Đã khôi phục cài đặt phiên trước nhưng chưa có video gốc.",
          tone: "ok",
        });
      } catch {
        /* Draft hỏng/không đọc được: bỏ qua, không chặn khởi động. */
      } finally {
        draftReadyRef.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave draft (debounce) để đóng/treo app không mất phiên chỉnh sửa.
  useEffect(() => {
    if (!draftReadyRef.current || recording || !hasProjectContent) return;
    const id = setTimeout(() => {
      invoke("save_draft", {
        contents: JSON.stringify({ projectPath, project: currentProject }),
      }).catch(() => {});
    }, 1200);
    return () => clearTimeout(id);
  }, [currentProject, projectPath, recording, hasProjectContent]);

  useEffect(() => {
    invoke<PlatformInfo>("platform_info").then(setPlatform).catch(() => setPlatform(null));
    invoke<MonitorInfo[]>("list_monitors")
      .then((list) => {
        setMonitors(list);
        const primary = list.find((m) => m.primary);
        if (primary) setMonitorIndex(primary.index);
      })
      .catch(() => setMonitors([]));
    const unlisten = listen<number>("export-progress", (e) => {
      setExportProgress(Math.min(100, Math.max(0, e.payload)));
    });
    const unlistenRoi = listen<{ monitor_index: number; roi: Roi }>("roi-selected", (e) => {
      setMonitorIndex(e.payload.monitor_index);
      setRoi(e.payload.roi);
      setRoiEnabled(true);
      setStatus({ text: "Đã khoanh vùng quay trên màn hình. Bấm quay để ghi đúng vùng này.", tone: "ok" });
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
      unlistenRoi.then((fn) => fn()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  // Phím tắt chuyên nghiệp: Space để phát/tạm dừng, Backspace/Delete để xóa mốc click đang chọn.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space" && videoUrl) {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)) {
            seekTo(activeTrimStart);
          }
          return !p;
        });
      } else if ((e.key === "t" || e.key === "T") && videoUrl) {
        e.preventDefault();
        addTextOverlay();
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedClick) {
        e.preventDefault();
        setEvents((prev) => prev.filter((x) => x !== selectedClick));
        setSelectedClick(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoUrl, time, duration, selectedClick, activeTrimStart, activeTrimEnd]);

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

  const cursorVisible =
    cursorVisibility === "always" ||
    activeClicks.some((c) => {
      const dt = time - c.t / 1000;
      return dt >= -0.2 && dt <= 0.9;
    });
  const cursorStyleDef = CURSOR_STYLES.find((s) => s.id === cursorStyle) ?? CURSOR_STYLES[0];
  const selectedMonitor = monitors.find((m) => m.index === monitorIndex) ?? monitors[0];

  function addTextOverlay() {
    const start = Math.max(0, Math.min(time, Math.max(0, duration - 0.5)));
    const item: TextOverlay = {
      id: Date.now(),
      text: "Chữ mới",
      start,
      end: Math.min(duration > 0 ? duration : start + 3, start + 3),
      x: 0.5,
      y: 0.85,
      size: 36,
      color: "#ffffff",
      bgEnabled: true,
      bgColor: "#000000",
      bgRadius: 0.3,
      bold: true,
      italic: false,
    };
    setTextOverlays((prev) => [...prev, item].sort((a, b) => a.start - b.start));
    setSelectedTextId(item.id);
  }
  function patchText(id: number, patch: Partial<TextOverlay>) {
    setTextOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }

  async function toggleRecord() {
    if (!recording) {
      if (!(await confirmDiscardUnsaved())) return;
      setBusy("Đang khởi động phiên ghi…");
      try {
        await invoke("start_recording", {
          monitorIndex: monitors.length ? monitorIndex : null,
          roi: roiEnabled ? roi : null,
        });
        setPlaying(false);
        setRecording(true);
        setRecSecs(0);
        setStatus({
          text: "Đang ghi màn hình và theo dõi thao tác chuột theo thời gian thực.",
          tone: "idle",
        });
      } catch (e) {
        setStatus({
          text: "Không thể bắt đầu quay: " + String(e),
          tone: "err",
        });
      } finally {
        setBusy("");
      }
    } else {
      setBusy("Đang hoàn tất tệp ghi hình…");
      try {
        const r = await invoke<RecordResult>("stop_recording");
        setRecording(false);
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        setProjectPath(null);
        setLastSavedCanonical("");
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
          text: `Đã lưu bản ghi (${nClick} cú click, ${r.events.length} mẫu chuột) — ${r.video_path}`,
          tone: "ok",
        });
      } catch (e) {
        setRecording(false);
        setStatus({ text: "Lỗi khi dừng quay: " + String(e), tone: "err" });
      } finally {
        setBusy("");
      }
    }
  }

  async function importVideo(f: File) {
    if (!(await confirmDiscardUnsaved())) return;
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(f);
    objectUrlRef.current = url;
    setProjectPath(null);
    setLastSavedCanonical("");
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
    if (!(await confirmDiscardUnsaved())) return;
    setBusy("Đang tạo clip kiểm thử bằng FFmpeg…");
    try {
      const p = await invoke<string>("create_sample_video");
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setProjectPath(null);
      setLastSavedCanonical("");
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
        text: "Hãy quay màn hình trước khi xuất (video nạp từ trình chọn tệp trình duyệt không có đường dẫn gốc).",
        tone: "err",
      });
      return;
    }
    const fmtLabel = `${exportFormat.toUpperCase()} ${exportFormat === "gif" ? Math.min(exportFps, 30) : exportFps}fps · ${COMPRESSIONS.find((c) => c.id === compression)?.label}`;
    const ratioLabel = exportAspect === "original" ? "tỉ lệ gốc" : exportAspect;
    setExportProgress(0);
    setBusy(`Đang kết xuất ${fmtLabel} · ${ratioLabel}…`);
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
        anticipate,
        zoomLead,
        aspectRatio: exportAspect,
        format: exportFormat,
        trimStart: isTrimmed ? activeTrimStart : null,
        trimEnd: isTrimmed ? activeTrimEnd : null,
        fps: exportFps,
        compression,
        cursorStyle,
        cursorSize,
        highlightColor,
        cursorVisibility,
        textOverlays: textOverlays.map(({ id: _id, ...rest }) => rest),
      });
      setStatus({ text: `Xuất ${exportFormat.toUpperCase()} hoàn tất: ` + out, tone: "ok" });
    } catch (e) {
      setStatus({ text: String(e).includes("Đã hủy") ? "Đã hủy xuất video." : "Xuất tệp thất bại: " + String(e), tone: "err" });
    } finally {
      setBusy("");
      setTimeout(() => setExportProgress(null), 1200);
    }
  }

  async function cancelExport() {
    setStatus({ text: "Đang hủy xuất…", tone: "err" });
    try {
      await invoke("cancel_export");
    } catch {
      /* lệnh hủy không có gì để báo thêm */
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
          <span
            className="project-pill"
            title={projectPath ?? "Chưa lưu project — bấm Ctrl+S để lưu"}
          >
            {projectDirty && <span className="dirty-dot" title="Có thay đổi chưa lưu" />}
            <span className="project-name">{projectName}</span>
            {projectDirty && <span className="dirty-label">chưa lưu</span>}
          </span>
          <span className="sys-pill">
            <span className="dot ok" />
            {backendLabel}
          </span>
          {platform && (
            <span className="sys-pill">
              <span className={"dot " + (platform.ffmpeg ? "ok" : "warn")} />
              {platform.ffmpeg ? "FFmpeg" : "Thiếu FFmpeg"}
            </span>
          )}
        </div>

        <div className="tb-center">
          <button
            className={"rec-pill" + (recording ? " live" : "")}
            onClick={toggleRecord}
            disabled={!!busy}
          >
            <span className={"rec-led" + (recording ? " live" : "")} />
            <span>{recording ? `Dừng quay · ${fmtClock(recSecs)}` : "Quay màn hình"}</span>
          </button>
        </div>

        <div className="tb-right">
          <button
            className="tb-btn"
            title="Mở project đã lưu (Ctrl+O)"
            onClick={() => void openProject()}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span>Mở project</span>
          </button>
          <button
            className="tb-btn"
            title="Lưu project (Ctrl+S) · Lưu thành file khác (Ctrl+Shift+S)"
            onClick={() => void saveProject(false)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
              <polyline points="17 21 17 13 7 13 7 21" />
              <polyline points="7 3 7 8 15 8" />
            </svg>
            <span>Lưu project{projectDirty ? " ●" : ""}</span>
          </button>
          {recentProjects.length > 0 && (
            <div className="recent-wrap">
              <button
                className="tb-btn"
                title="Project mở gần đây"
                onClick={() => setShowRecent((v) => !v)}
              >
                <span>Gần đây</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {showRecent && (
                <div className="recent-menu">
                  {recentProjects.map((path) => (
                    <button
                      key={path}
                      className="recent-item"
                      title={path}
                      onClick={async () => {
                        setShowRecent(false);
                        try {
                          if (!(await confirmDiscardUnsaved())) return;
                          await openProjectFromPath(path);
                        } catch (e) {
                          setStatus({ text: "Mở project thất bại: " + String(e), tone: "err" });
                        }
                      }}
                    >
                      <b>{projectNameFromPath(path)}</b>
                      <span>{path}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <label className="tb-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span>Nạp video</span>
            <input
              type="file"
              accept="video/*"
              hidden
              onChange={(e) => e.target.files?.[0] && importVideo(e.target.files[0])}
            />
          </label>

          <button
            className="tb-btn"
            title="Mở thư mục chứa video đã quay và xuất"
            onClick={() =>
              invoke<string>("open_recordings_folder")
                .then((d) => setStatus({ text: "Thư mục lưu trữ: " + d, tone: "idle" }))
                .catch((e) => setStatus({ text: String(e), tone: "err" }))
            }
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span>Thư mục</span>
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
            <span>{exportFormat === "gif" ? "Xuất GIF" : "Xuất MP4"}</span>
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
                              // Mở project/khôi phục draft: giữ nguyên trim đã lưu,
                              // metadata nạp lại không được ghi đè điểm cắt.
                              if (preserveTrimRef.current) {
                                preserveTrimRef.current = false;
                              } else {
                                setTrimStart(0);
                                setTrimEnd(v.duration);
                              }
                            }
                            if (v.videoWidth && v.videoHeight) {
                              setSourceAspect(v.videoWidth / v.videoHeight);
                            }
                          }}
                        />
                    {activeRipples.map((rp) => (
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
                          boxShadow: `0 0 0 3px ${highlightColor}33`,
                        }}
                      />
                    ))}
                    {sortedEvents.length > 0 && cursorVisible && (
                      <div
                        className="cursor"
                        style={{
                          left: `${cur.x * 100}%`,
                          top: `${cur.y * 100}%`,
                          transform: `translate(-12.5%, -7.8125%) scale(${(pressScale * cursorSize) / scale})`,
                          transformOrigin: "12.5% 7.8125%",
                        }}
                      >
                        <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
                          {cursorStyle === "dot" ? (
                            <circle cx="10" cy="10" r="6.5" fill={cursorStyleDef.fill} stroke={cursorStyleDef.stroke} strokeWidth="2.35" />
                          ) : (
                            <path
                              d="M4 2.5 L4 25 L9.3 19.9 L12.9 27.6 L15.9 26.2 L12.3 18.6 L19.8 18.6 Z"
                              fill={cursorStyleDef.fill}
                              stroke={cursorStyleDef.stroke}
                              strokeWidth="2.35"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                              paintOrder="stroke fill"
                            />
                          )}
                        </svg>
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
                  </div>
                </div>
                {videoUrl && (
                  <div className="text-layer">
                    {textOverlays
                      .filter((o) => time >= o.start && time <= o.end && o.text.trim())
                      .map((o) => (
                        <div
                          key={o.id}
                          className={"text-overlay" + (selectedTextId === o.id ? " selected" : "")}
                          title="Kéo để đổi vị trí chữ"
                          style={{
                            left: `${o.x * 100}%`,
                            top: `${o.y * 100}%`,
                            // Khớp export drawtext x=(w-text_w)*x, y=(h-text_h)*y
                            transform: `translate(${-o.x * 100}%, ${-o.y * 100}%)`,
                            color: o.color,
                            fontSize: `${(o.size / 12.8).toFixed(2)}cqw`,
                            fontWeight: o.bold ? 700 : 400,
                            fontStyle: o.italic ? "italic" : "normal",
                            background: o.bgEnabled ? hexToRgba(o.bgColor, 0.45) : "transparent",
                            borderRadius: `${o.bgRadius}em`,
                          }}
                          onPointerDown={(e) => {
                            e.preventDefault();
                            setSelectedTextId(o.id);
                            const el = e.currentTarget;
                            const elRect = el.getBoundingClientRect();
                            const layer = el.parentElement!.getBoundingClientRect();
                            textDragRef.current = {
                              id: o.id,
                              grabDX: e.clientX - elRect.left,
                              grabDY: e.clientY - elRect.top,
                              elW: elRect.width,
                              elH: elRect.height,
                              rect: layer,
                            };
                            el.setPointerCapture(e.pointerId);
                          }}
                          onPointerMove={(e) => {
                            const d = textDragRef.current;
                            if (!d || d.id !== o.id) return;
                            const freeW = Math.max(1, d.rect.width - d.elW);
                            const freeH = Math.max(1, d.rect.height - d.elH);
                            patchText(o.id, {
                              x: Math.min(1, Math.max(0, (e.clientX - d.grabDX - d.rect.left) / freeW)),
                              y: Math.min(1, Math.max(0, (e.clientY - d.grabDY - d.rect.top) / freeH)),
                            });
                          }}
                          onPointerUp={() => {
                            textDragRef.current = null;
                          }}
                          onPointerCancel={() => {
                            textDragRef.current = null;
                          }}
                        >
                          {o.text}
                        </div>
                      ))}
                  </div>
                )}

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
                  + Mốc zoom
                </button>
                {selectedClick && (
                  <button className="mini-btn danger" onClick={deleteSelectedClick}>
                    Xóa ({fmtTimecode(selectedClick.t / 1000)})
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
                          title={`Click tại ${fmtTimecode(c.t / 1000)} — chọn để xem hoặc bấm Delete để xóa`}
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
              <div className="tl-lane compact">
                <span className="lane-label">Chữ</span>
                <div className="lane-track">
                  {duration > 0 &&
                    textOverlays.map((o) => (
                      <button
                        key={o.id}
                        className={"tl-text-block" + (selectedTextId === o.id ? " active" : "")}
                        title={`${o.text} · ${fmtTimecode(o.start)} – ${fmtTimecode(o.end)}`}
                        style={{
                          left: `${(o.start / duration) * 100}%`,
                          width: `${Math.max(2, ((o.end - o.start) / duration) * 100)}%`,
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedTextId(o.id);
                          seekTo(o.start);
                        }}
                      >
                        {o.text}
                      </button>
                    ))}
                </div>
              </div>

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

            <div className="status-bar">
              <span className={"status-dot " + (busy ? "busy" : status.tone)} />
              <span className="status-text">
                {exportProgress !== null && busy
                  ? `Đang xuất… ${Math.round(exportProgress)}%`
                  : busy || status.text}
              </span>
              {exportProgress !== null && (
                <div className="export-progress" role="progressbar" aria-valuenow={Math.round(exportProgress)}>
                  <div style={{ width: `${exportProgress}%` }} />
                </div>
              )}
              {exportProgress !== null && busy && (
                <button className="mini-btn danger" onClick={cancelExport}>
                  Hủy xuất
                </button>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT INSPECTOR PANEL */}
        <aside className="inspector">
          <div className="insp-section">
            <div className="insp-title">Màn hình & Vùng quay</div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Màn hình quay</span>
                <span className="ctrl-val">
                  {selectedMonitor
                    ? `${Math.round(selectedMonitor.width)}×${Math.round(selectedMonitor.height)}`
                    : "—"}
                </span>
              </div>
              <select
                className="pro-select"
                value={monitorIndex}
                disabled={recording || monitors.length === 0}
                onChange={(e) => setMonitorIndex(Number(e.target.value))}
              >
                {monitors.length === 0 && <option value={0}>Màn hình chính</option>}
                {monitors.map((m) => (
                  <option key={m.index} value={m.index}>
                    {m.name} · {Math.round(m.width)}×{Math.round(m.height)}
                    {m.primary ? " (chính)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={roiEnabled}
                disabled={recording}
                onChange={(e) => setRoiEnabled(e.target.checked)}
              />
              <span>Chỉ quay vùng khoanh (ROI)</span>
            </label>
            {roiEnabled && (
              <>
                <button
                  className="roi-overlay-btn"
                  disabled={recording}
                  onClick={async () => {
                    try {
                      await invoke("open_roi_overlay", {
                        monitorIndex: monitors.length ? monitorIndex : 0,
                        roi,
                      });
                    } catch (e) {
                      setStatus({ text: "Không mở được cửa sổ khoanh vùng: " + String(e), tone: "err" });
                    }
                  }}
                >
                  Khoanh vùng trên màn hình
                </button>
                <p className="hint-text">
                  Cửa sổ khoanh vùng hiện phủ kín màn hình đã chọn — kéo chuột trực tiếp
                  trên màn hình thật, Enter xác nhận, Esc hủy.
                </p>
                <div className="roi-presets">
                  <button className="mini-btn" onClick={() => setRoi({ x: 0, y: 0, width: 1, height: 1 })}>
                    Toàn màn
                  </button>
                  <button className="mini-btn" onClick={() => setRoi({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 })}>
                    Giữa 80%
                  </button>
                  <span className="ctrl-val">
                    {selectedMonitor
                      ? `${Math.round(roi.width * selectedMonitor.width * selectedMonitor.scale)}×${Math.round(roi.height * selectedMonitor.height * selectedMonitor.scale)} px`
                      : `${Math.round(roi.width * 100)}%×${Math.round(roi.height * 100)}%`}
                  </span>
                </div>
              </>
            )}
          </div>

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
            <label className="check-row">
              <input
                type="checkbox"
                checked={anticipate}
                onChange={(e) => setAnticipate(e.target.checked)}
              />
              <span>Zoom đón đầu trước click</span>
            </label>
            {anticipate ? (
              <SliderRow
                label="Đón đầu trước click"
                valueText={`${zoomLead.toFixed(2)}s`}
                min={0.3}
                max={1.5}
                step={0.05}
                value={zoomLead}
                onChange={setZoomLead}
              />
            ) : (
              <SliderRow
                label="Thời gian zoom vào"
                valueText={`${zoomIn.toFixed(2)}s`}
                min={0.4}
                max={1.8}
                step={0.05}
                value={zoomIn}
                onChange={setZoomIn}
              />
            )}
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
            <div className="insp-title">Con trỏ & Highlight</div>
            <SliderRow
              label="Làm mượt quỹ đạo chuột"
              valueText={`${Math.round(smoothing * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={smoothing}
              onChange={setSmoothing}
            />
            <SliderRow
              label="Vòng highlight click"
              valueText={highlight === 0 ? "Tắt" : `${highlight}px`}
              min={0}
              max={110}
              step={2}
              value={highlight}
              onChange={setHighlight}
            />
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Kiểu con trỏ</span>
                <span className="ctrl-val">{cursorStyleDef.label}</span>
              </div>
              <div className="seg-grid cols-4">
                {CURSOR_STYLES.map((s) => (
                  <button
                    key={s.id}
                    className={"seg-btn" + (cursorStyle === s.id ? " on" : "")}
                    onClick={() => setCursorStyle(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            <SliderRow
              label="Cỡ con trỏ"
              valueText={`${Math.round(cursorSize * 100)}%`}
              min={0.6}
              max={2}
              step={0.1}
              value={cursorSize}
              onChange={setCursorSize}
            />
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Màu highlight</span>
                <span className="ctrl-val">{highlightColor}</span>
              </div>
              <div className="color-row">
                {["#facc15", "#6366f1", "#10b981", "#ef4444", "#38bdf8", "#ffffff"].map((c) => (
                  <button
                    key={c}
                    className={"color-swatch" + (highlightColor === c ? " on" : "")}
                    style={{ background: c }}
                    onClick={() => setHighlightColor(c)}
                    aria-label={c}
                  />
                ))}
                <input
                  type="color"
                  className="color-input"
                  value={highlightColor}
                  onChange={(e) => setHighlightColor(e.target.value)}
                />
              </div>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={cursorVisibility === "click"}
                onChange={(e) => setCursorVisibility(e.target.checked ? "click" : "always")}
              />
              <span>Chỉ hiện chuột khi click</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={cursorVisibility === "always"}
                onChange={(e) => setCursorVisibility(e.target.checked ? "always" : "click")}
              />
              <span>Hiện chuột mọi lúc</span>
            </label>
          </div>

          <div className="insp-section">
            <div className="insp-title">Chữ theo thời điểm</div>
            <button className="mini-btn" disabled={!videoUrl} onClick={addTextOverlay}>
              + Thêm chữ tại {fmtTimecode(time)} (phím T)
            </button>
            {textOverlays.length === 0 && (
              <p className="hint-text">Chưa có đoạn chữ nào. Thêm chữ rồi chỉnh mốc bắt đầu/kết thúc, vị trí, cỡ và màu.</p>
            )}
            {textOverlays.length > 0 && (
              <p className="hint-text">Kéo chữ trực tiếp trên khung hình để đổi vị trí.</p>
            )}
            {[...textOverlays]
              .sort((a, b) => a.start - b.start)
              .map((o) => {
                const expanded = selectedTextId === o.id;
                return (
                  <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                    <button
                      className="text-row"
                      title={expanded ? "Bấm để thu gọn" : "Bấm để sửa đoạn chữ này"}
                      onClick={() => {
                        if (expanded) {
                          setSelectedTextId(null);
                        } else {
                          setSelectedTextId(o.id);
                          seekTo(o.start);
                        }
                      }}
                    >
                      <span
                        className="text-row-pill"
                        style={{
                          color: o.color,
                          fontWeight: o.bold ? 700 : 400,
                          fontStyle: o.italic ? "italic" : "normal",
                          background: o.bgEnabled ? hexToRgba(o.bgColor, 0.45) : "transparent",
                          borderRadius: `${o.bgRadius}em`,
                        }}
                      >
                        {o.text.trim() || "(chữ trống)"}
                      </span>
                      <span className="text-row-time">
                        {fmtTimecode(o.start)}–{fmtTimecode(o.end)}
                      </span>
                      <svg
                        className={"text-row-chev" + (expanded ? " open" : "")}
                        width="12" height="12" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {expanded && (
                      <div className="text-detail">
                        <div className="text-card-head">
                          <input
                            className="pro-input"
                            value={o.text}
                            placeholder="Nội dung chữ"
                            onChange={(e) => patchText(o.id, { text: e.target.value })}
                          />
                          <button
                            className="mini-btn danger"
                            title="Xóa đoạn chữ này"
                            onClick={() => {
                              setTextOverlays((prev) => prev.filter((x) => x.id !== o.id));
                              setSelectedTextId(null);
                            }}
                          >
                            Xóa
                          </button>
                        </div>
                        <div className="text-times">
                          <label>
                            Từ (s)
                            <input
                              type="number"
                              className="pro-input small"
                              min={0}
                              step={0.1}
                              value={Number(o.start.toFixed(1))}
                              onChange={(e) => patchText(o.id, { start: Math.max(0, Number(e.target.value) || 0) })}
                            />
                          </label>
                          <label>
                            Đến (s)
                            <input
                              type="number"
                              className="pro-input small"
                              min={0}
                              step={0.1}
                              value={Number(o.end.toFixed(1))}
                              onChange={(e) => patchText(o.id, { end: Math.max(o.start + 0.1, Number(e.target.value) || 0) })}
                            />
                          </label>
                          <label>
                            Màu chữ
                            <input
                              type="color"
                              className="color-input"
                              value={o.color}
                              onChange={(e) => patchText(o.id, { color: e.target.value })}
                            />
                          </label>
                        </div>
                        <div className="text-style-row">
                          <button
                            className={"style-toggle" + (o.bold ? " on" : "")}
                            title="Chữ đậm"
                            onClick={() => patchText(o.id, { bold: !o.bold })}
                          >
                            <b>B</b>
                          </button>
                          <button
                            className={"style-toggle" + (o.italic ? " on" : "")}
                            title="Chữ nghiêng"
                            onClick={() => patchText(o.id, { italic: !o.italic })}
                          >
                            <i>I</i>
                          </button>
                          <label className="check-row compact">
                            <input
                              type="checkbox"
                              checked={o.bgEnabled}
                              onChange={(e) => patchText(o.id, { bgEnabled: e.target.checked })}
                            />
                            <span>Nền chữ</span>
                          </label>
                          {o.bgEnabled && (
                            <input
                              type="color"
                              className="color-input"
                              title="Màu nền chữ"
                              value={o.bgColor}
                              onChange={(e) => patchText(o.id, { bgColor: e.target.value })}
                            />
                          )}
                        </div>
                        {o.bgEnabled && (
                          <SliderRow label="Bo góc nền" valueText={`${o.bgRadius.toFixed(2)}em`} min={0} max={0.8} step={0.05} value={o.bgRadius} onChange={(v) => patchText(o.id, { bgRadius: v })} />
                        )}
                        <SliderRow label="Cỡ chữ" valueText={`${Math.round(o.size)}px`} min={16} max={72} step={2} value={o.size} onChange={(v) => patchText(o.id, { size: v })} />
                        <SliderRow label="Vị trí ngang" valueText={`${Math.round(o.x * 100)}%`} min={0} max={1} step={0.01} value={o.x} onChange={(v) => patchText(o.id, { x: v })} />
                        <SliderRow label="Vị trí dọc" valueText={`${Math.round(o.y * 100)}%`} min={0} max={1} step={0.01} value={o.y} onChange={(v) => patchText(o.id, { y: v })} />
                      </div>
                    )}
                  </div>
                );
              })}
          </div>

          <div className="insp-section">
            <div className="insp-title">Khung hình & Xuất tệp</div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Tỉ lệ khung xuất</span>
                <span className="ctrl-val">
                  {exportAspect === "original" ? "Gốc" : exportAspect}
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
                <span>Định dạng xuất</span>
                <span className="ctrl-val">
                  {exportFormat === "gif" ? `GIF · ${Math.min(exportFps, 30)}fps` : `MP4 · ${exportFps}fps`}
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
                  GIF (Ảnh động)
                </button>
              </div>
            </div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>FPS xuất</span>
                <span className="ctrl-val">{exportFps}fps{exportFormat === "gif" && exportFps > 30 ? " (GIF tối đa 30)" : ""}</span>
              </div>
              <div className="seg-grid cols-4">
                {[15, 24, 30, 60].map((f) => (
                  <button
                    key={f}
                    className={"seg-btn" + (exportFps === f ? " on" : "")}
                    onClick={() => setExportFps(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Nén / chất lượng</span>
                <span className="ctrl-val">{COMPRESSIONS.find((c) => c.id === compression)?.hint}</span>
              </div>
              <div className="seg-grid cols-2" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
                {COMPRESSIONS.map((c) => (
                  <button
                    key={c.id}
                    className={"seg-btn" + (compression === c.id ? " on" : "")}
                    onClick={() => setCompression(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            {exportProgress !== null && (
              <div className="ctrl-row">
                <div className="ctrl-head">
                  <span>Tiến trình xuất</span>
                  <span className="ctrl-val">{Math.round(exportProgress)}%</span>
                </div>
                <div className="export-progress big">
                  <div style={{ width: `${exportProgress}%` }} />
                </div>
                {busy && (
                  <button className="mini-btn danger" onClick={cancelExport} style={{ marginTop: 8 }}>
                    Hủy xuất
                  </button>
                )}
              </div>
            )}
            <div className="ctrl-head">
              <span>Nền khung</span>
              <span className="ctrl-val">{BG_PRESETS.find((p) => p.css === bg)?.name ?? ""}</span>
            </div>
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
              label="Lề khung"
              valueText={`${paddingPct.toFixed(1)}%`}
              min={0}
              max={10}
              step={0.5}
              value={paddingPct}
              onChange={setPaddingPct}
            />
            <SliderRow
              label="Bo góc màn hình"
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
              <span>Ổn định pan</span>
              <b>Dead zone · Hysteresis</b>
            </div>
            <div className="spec-row">
              <span>Định dạng & tỉ lệ</span>
              <b>
                {exportFormat.toUpperCase()} {exportFormat === "gif" ? Math.min(exportFps, 30) : exportFps}fps ·{" "}
                {exportAspect === "original" ? "Gốc" : exportAspect}
              </b>
            </div>
            <div className="spec-row">
              <span>Đoạn xuất</span>
              <b>
                {duration > 0
                  ? isTrimmed
                    ? `Đã cắt (${trimmedDuration.toFixed(1)}s)`
                    : `Toàn bộ (${duration.toFixed(1)}s)`
                  : "Chưa nạp video"}
              </b>
            </div>
            <div className="spec-row">
              <span>Âm thanh</span>
              <b>{exportFormat === "gif" ? "Không (GIF)" : "Giữ nguyên (AAC)"}</b>
            </div>
          </div>
        </aside>
      </div>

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
