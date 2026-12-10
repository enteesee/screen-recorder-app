import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog, ask as askDialog } from "@tauri-apps/plugin-dialog";
import {
  canonicalProject,
  clampSpeed,
  cutAt,
  effectiveSpeedAt,
  formatCoordPercent,
  keptSegments,
  normalizeCutRanges,
  normalizeProject,
  normalizeSpeedSegments,
  outputDuration,
  parseCoordPercent,
  parseProject,
  projectNameFromPath,
  serializeProject,
  sourceToOutputClamped,
  updateEventPosition,
  type ProjectBlurRegion,
  type ProjectHighlightRegion,
  type ProjectCutRange,
  type ProjectEditorState,
  type ProjectFile,
  type ProjectMediaOverlay,
  type ProjectSpeedSegment,
} from "./project";
import bgOceanAmber from "./assets/backgrounds/ocean-amber.png";
import bgSunsetCoral from "./assets/backgrounds/sunset-coral.png";
import bgForestMist from "./assets/backgrounds/forest-mist.png";
import bgVioletDream from "./assets/backgrounds/violet-dream.png";
import bgDesertSand from "./assets/backgrounds/desert-sand.png";
import bgMidnightAurora from "./assets/backgrounds/midnight-aurora.png";

type CursorEvent = { t: number; x: number; y: number; kind: string; key?: string };
type CutRange = ProjectCutRange;
type SpeedSegment = ProjectSpeedSegment;
const SPEED_PRESETS = [0.5, 1, 1.5, 2, 4];
type BlurRegion = ProjectBlurRegion;
type HighlightRegion = ProjectHighlightRegion;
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
type Compression = "light" | "balanced" | "quality" | "custom";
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
type MediaOverlay = ProjectMediaOverlay;
const CURSOR_STYLES: { id: CursorStyle; label: string; fill: string; stroke: string }[] = [
  { id: "classic", label: "Cổ điển", fill: "#0e0f12", stroke: "#ffffff" },
  { id: "white", label: "Trắng", fill: "#ffffff", stroke: "#0e0f12" },
  { id: "accent", label: "Tím", fill: "#6366f1", stroke: "#ffffff" },
  { id: "dot", label: "Chấm", fill: "#f59e0b", stroke: "#ffffff" },
];
const COMPRESSIONS: { id: Compression; label: string; hint: string }[] = [
  { id: "light", label: "Nhẹ", hint: "CRF 28" },
  { id: "balanced", label: "Cân bằng", hint: "CRF 23" },
  { id: "quality", label: "Chất lượng", hint: "CRF 17" },
  { id: "custom", label: "Tùy chỉnh", hint: "CRF tự chọn" },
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

type WovenBgPreset = { id: string; name: string; src: string };
/** Nền dải màu uốn lượn dựng thủ tục (2560×1440 PNG), nhúng giống hệt trong preview và bản xuất. */
const WOVEN_BG_PRESETS: WovenBgPreset[] = [
  { id: "ocean-amber", name: "Biển ngọc cam", src: bgOceanAmber },
  { id: "sunset-coral", name: "Hoàng hôn", src: bgSunsetCoral },
  { id: "forest-mist", name: "Rừng", src: bgForestMist },
  { id: "violet-dream", name: "Tím mộng", src: bgVioletDream },
  { id: "desert-sand", name: "Cát sa mạc", src: bgDesertSand },
  { id: "midnight-aurora", name: "Đêm", src: bgMidnightAurora },
];

type LookPreset = {
  name: string;
  bg: string;
  paddingPct: number;
  borderRadius: number;
  zoom: number;
  cursorStyle: CursorStyle;
  cursorSize: number;
  highlightColor: string;
};
const bgCss = (name: string) => BG_PRESETS.find((p) => p.name === name)?.css ?? BG_PRESETS[0].css;
/** 6 phong cách một chạm: nền (gồm gradient kiểu macOS) + lề/bo góc/zoom/con trỏ. */
const LOOK_PRESETS: LookPreset[] = [
  { name: "Hoàng hôn", bg: bgCss("Hoàng hôn tím"), paddingPct: 5, borderRadius: 16, zoom: 1.65, cursorStyle: "classic", cursorSize: 1, highlightColor: "#facc15" },
  { name: "Biển sâu", bg: bgCss("Biển sâu"), paddingPct: 6, borderRadius: 20, zoom: 1.8, cursorStyle: "white", cursorSize: 1.1, highlightColor: "#38bdf8" },
  { name: "Rừng sương", bg: bgCss("Rừng sương"), paddingPct: 4, borderRadius: 14, zoom: 1.5, cursorStyle: "classic", cursorSize: 1, highlightColor: "#10b981" },
  { name: "Đêm sao", bg: bgCss("Đêm sao"), paddingPct: 7, borderRadius: 24, zoom: 2.0, cursorStyle: "accent", cursorSize: 1.2, highlightColor: "#6366f1" },
  { name: "Bình minh", bg: bgCss("Bình minh hồng"), paddingPct: 5, borderRadius: 18, zoom: 1.65, cursorStyle: "white", cursorSize: 1, highlightColor: "#ef4444" },
  { name: "Tối giản", bg: bgCss("Obsidian"), paddingPct: 3, borderRadius: 10, zoom: 1.35, cursorStyle: "dot", cursorSize: 0.9, highlightColor: "#ffffff" },
];

type ExportResolution = "720" | "1080" | "1440" | "source";
type ExportPreset = {
  id: string;
  name: string;
  aspect: ExportAspect;
  format: ExportFormat;
  fps: number;
  compression: Compression;
  resolution: ExportResolution;
};
/** Preset xuất một chạm (quick-win từ nghiên cứu tool mạnh). */
const EXPORT_PRESETS: ExportPreset[] = [
  { id: "noi-bo-nhe", name: "Nội bộ nhẹ", aspect: "original", format: "mp4", fps: 24, compression: "light", resolution: "720" },
  { id: "noi-bo-net", name: "Nội bộ nét", aspect: "original", format: "mp4", fps: 30, compression: "quality", resolution: "1080" },
  { id: "gif", name: "GIF nhẹ", aspect: "original", format: "gif", fps: 15, compression: "light", resolution: "720" },
];
function storedExportPreset(): ExportPreset | null {
  try {
    const id = localStorage.getItem("ssr.exportPreset");
    return EXPORT_PRESETS.find((p) => p.id === id) ?? null;
  } catch {
    return null;
  }
}

const MEDIA_IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif"];
const MEDIA_VIDEO_EXTS = ["mp4", "mov"];
const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function extOf(path: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(path.trim());
  return m ? m[1].toLowerCase() : "";
}
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Đo kích thước gốc (+ thời lượng video) bằng phần tử HTML qua convertFileSrc. */
function probeMedia(
  path: string,
  kind: "image" | "video"
): Promise<{ naturalW: number; naturalH: number; sourceDuration: number }> {
  return new Promise((resolve) => {
    const fallback = { naturalW: 1280, naturalH: 720, sourceDuration: 0 };
    const timer = setTimeout(() => resolve(fallback), 8000);
    const done = (v: typeof fallback) => {
      clearTimeout(timer);
      resolve(v);
    };
    const src = convertFileSrc(path);
    if (kind === "image") {
      const img = new Image();
      img.onload = () =>
        done({ naturalW: img.naturalWidth || 1280, naturalH: img.naturalHeight || 720, sourceDuration: 0 });
      img.onerror = () => done(fallback);
      img.src = src;
    } else {
      const v = document.createElement("video");
      v.muted = true;
      v.preload = "metadata";
      v.onloadedmetadata = () =>
        done({
          naturalW: v.videoWidth || 1280,
          naturalH: v.videoHeight || 720,
          sourceDuration: Number.isFinite(v.duration) ? v.duration : 0,
        });
      v.onerror = () => done(fallback);
      v.src = src;
    }
  });
}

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
/** Vùng nổi bật đang đóng băng hình tại t (start <= t < end), nếu có. */
function freezeRegionAt(regions: HighlightRegion[], t: number): HighlightRegion | null {
  return regions.find((r) => r.freezeFrame && r.end > r.start && t >= r.start && t < r.end) ?? null;
}

/** Alpha fade vùng nổi bật: vào 180ms ease-out, ra 150ms ease-in (khớp export). */
function highlightFadeAlpha(o: HighlightRegion, t: number): number {
  if (t < o.start || t > o.end || o.end <= o.start) return 0;
  const dur = o.end - o.start;
  const fadeIn = Math.min(0.18, dur / 2);
  const fadeOut = Math.min(0.15, dur / 2);
  let alpha = 1;
  if (fadeIn > 0 && t < o.start + fadeIn) {
    const q = Math.min(1, Math.max(0, (t - o.start) / fadeIn));
    alpha = Math.min(alpha, 1 - Math.pow(1 - q, 3));
  }
  if (fadeOut > 0 && t > o.end - fadeOut) {
    const q = Math.min(1, Math.max(0, (t - (o.end - fadeOut)) / fadeOut));
    alpha = Math.min(alpha, 1 - Math.pow(q, 3));
  }
  return Math.min(1, Math.max(0, alpha));
}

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
  // Giao diện sáng/tối: mặc định theo hệ thống, nhớ lựa chọn qua localStorage.
  const [themePref, setThemePref] = useState<"system" | "light" | "dark">(() => {
    try {
      const v = localStorage.getItem("ssr.theme");
      return v === "light" || v === "dark" || v === "system" ? v : "system";
    } catch {
      return "system";
    }
  });
  const [systemDark, setSystemDark] = useState<boolean>(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const resolvedTheme = themePref === "system" ? (systemDark ? "dark" : "light") : themePref;
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    try {
      localStorage.setItem("ssr.theme", themePref);
    } catch { /* bỏ qua */ }
  }, [themePref, resolvedTheme]);

  // Cấu hình camera mặc định: zoom vừa phải (1.65x), ổn định pan cao (75%), vào chậm 1.0s, ra chậm 1.35s, giữ 1.8s.
  const [zoom, setZoom] = useState(1.65);
  const [stability, setStability] = useState(0.75);
  const [zoomIn, setZoomIn] = useState(1.0);
  const [zoomOut, setZoomOut] = useState(1.35);
  const [hold, setHold] = useState(1.8);
  const [anticipate, setAnticipate] = useState(true);
  const [zoomLead, setZoomLead] = useState(0.7);
  // Tick "Zoom theo chuột" ở cài đặt quay: tắt = quay/chiếu màn bình thường,
  // không sinh cụm zoom ở preview lẫn bản xuất. Nhớ lựa chọn qua localStorage.
  const [mouseZoomEnabled, setMouseZoomEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("ssr.mouseZoom");
      return v === null ? true : v === "1";
    } catch {
      return true;
    }
  });
  const [highlight, setHighlight] = useState(64);
  const [smoothing, setSmoothing] = useState(0.55);
  const [paddingPct, setPaddingPct] = useState(5.0);
  const [borderRadius, setBorderRadius] = useState(16);
  const [sourceAspect, setSourceAspect] = useState(16 / 10);
  const [exportPresetId, setExportPresetId] = useState<string | null>(
    () => storedExportPreset()?.id ?? null
  );
  const [exportAspect, setExportAspect] = useState<ExportAspect>(
    () => storedExportPreset()?.aspect ?? "original"
  );
  const [exportFormat, setExportFormat] = useState<ExportFormat>(
    () => storedExportPreset()?.format ?? "mp4"
  );
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [bg, setBg] = useState(BG_PRESETS[0].css);
  const [selectedClick, setSelectedClick] = useState<CursorEvent | null>(null);
  const selectedClickRef = useRef<CursorEvent | null>(null);
  selectedClickRef.current = selectedClick;
  const [clickXText, setClickXText] = useState("");
  const [clickYText, setClickYText] = useState("");
  const editingClickAxisRef = useRef<"x" | "y" | null>(null);
  const [busy, setBusy] = useState("");
  const [countdownEnabled, setCountdownEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("ssr.recordCountdown");
      return v === null ? true : v === "1";
    } catch {
      return true;
    }
  });
  const [countdown, setCountdown] = useState<number | null>(null);
  const [countdownStage, setCountdownStage] = useState<"idle" | "counting" | "handoff">("idle");
  const countdownTokenRef = useRef(0);
  const countdownTimerRef = useRef<number | null>(null);
  const countdownActiveRef = useRef(false);
  const countdownStartedAtRef = useRef(0);
  const recordActionPendingRef = useRef(false);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [monitorIndex, setMonitorIndex] = useState(0);
  const [roiEnabled, setRoiEnabled] = useState(false);
  const [roi, setRoi] = useState<Roi>({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
  const [exportFps, setExportFps] = useState(() => storedExportPreset()?.fps ?? 30);
  const [exportResolution, setExportResolution] = useState<ExportResolution>(() => {
    try {
      const v = localStorage.getItem("ssr.exportResolution");
      if (v === "720" || v === "1080" || v === "1440" || v === "source") return v;
    } catch { /* bỏ qua */ }
    return "source";
  });
  const [compression, setCompression] = useState<Compression>(
    () => storedExportPreset()?.compression ?? "balanced"
  );
  const [lastExportPath, setLastExportPath] = useState("");
  const [cursorStyle, setCursorStyle] = useState<CursorStyle>("classic");
  const [cursorSize, setCursorSize] = useState(1);
  const [highlightColor, setHighlightColor] = useState("#facc15");
  const [cursorVisibility, setCursorVisibility] = useState<"always" | "click">("always");
  const [cursorHideIdle, setCursorHideIdle] = useState(false);
  const [tlZoom, setTlZoom] = useState(1);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [textOverlays, setTextOverlays] = useState<TextOverlay[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<number | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [lastSavedCanonical, setLastSavedCanonical] = useState("");
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [leftTab, setLeftTab] = useState<"style" | "add" | "objects" | "record">(() => {
    try {
      const v = localStorage.getItem("ssr.leftTab");
      if (v === "style" || v === "add" || v === "objects" || v === "record") return v;
    } catch { /* bỏ qua */ }
    return "style";
  });
  const [leftCollapsed, setLeftCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ssr.leftCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const [leftW, setLeftW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("ssr.leftW"));
      return Number.isFinite(v) && v > 0 ? v : 248;
    } catch {
      return 248;
    }
  });
  const [rightTab, setRightTab] = useState<"overview" | "camera" | "cursor" | "export">("overview");
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ssr.rightCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const [rightContextDismissed, setRightContextDismissed] = useState(false);
  const [objGroups, setObjGroups] = useState({
    text: true,
    media: true,
    blur: true,
    highlight: true,
    cut: true,
    speed: true,
  });
  const [historyMeta, setHistoryMeta] = useState({ past: 0, future: 0 });
  const [mediaOverlays, setMediaOverlays] = useState<MediaOverlay[]>([]);
  const [selectedMediaId, setSelectedMediaId] = useState<number | null>(null);
  const [cutRanges, setCutRanges] = useState<CutRange[]>([]);
  const [splitPoints, setSplitPoints] = useState<number[]>([]);
  const [globalSpeed, setGlobalSpeed] = useState(1);
  const [speedSegments, setSpeedSegments] = useState<SpeedSegment[]>([]);
  const [selectedSpeedId, setSelectedSpeedId] = useState<number | null>(null);
  const [blurRegions, setBlurRegions] = useState<BlurRegion[]>([]);
  const [selectedBlurId, setSelectedBlurId] = useState<number | null>(null);
  const [highlightRegions, setHighlightRegions] = useState<HighlightRegion[]>([]);
  const [selectedHighlightId, setSelectedHighlightId] = useState<number | null>(null);
  // Chế độ khoanh vùng nổi bật trực tiếp trên preview (kéo chuột vẽ hình chữ nhật).
  const [drawingHighlight, setDrawingHighlight] = useState(false);
  const [highlightDraft, setHighlightDraft] = useState<{
    x: number; y: number; w: number; h: number;
  } | null>(null);
  const [crfValue, setCrfValue] = useState(23);
  const [bgImagePath, setBgImagePath] = useState("");
  const [bgPresetId, setBgPresetId] = useState("");
  const [shadowEnabled, setShadowEnabled] = useState(true);
  const [shadowStrength, setShadowStrength] = useState(0.52);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [encoderPreset, setEncoderPreset] = useState("veryfast");
  const [rateMode, setRateMode] = useState<"crf" | "bitrate">("crf");
  const [bitrateMbps, setBitrateMbps] = useState(12);
  const [keystrokesEnabled, setKeystrokesEnabled] = useState(true);
  const [keystrokeSize, setKeystrokeSize] = useState(30);
  // Đoạn đang chọn để xóa ripple (I/O, Shift+kéo, hoặc bấm đoạn trên lane Cắt).
  const [selRange, setSelRange] = useState<{ start: number; end: number } | null>(null);
  const [missingMediaIds, setMissingMediaIds] = useState<number[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [snapGuides, setSnapGuides] = useState<{ v: number | null; h: number | null }>({
    v: null,
    h: null,
  });
  // Kích thước panel kéo giãn được, nhớ qua localStorage.
  const [timelineH, setTimelineH] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("ssr.timelineH"));
      return Number.isFinite(v) && v > 0 ? v : 204;
    } catch {
      return 204;
    }
  });
  const [inspectorW, setInspectorW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("ssr.inspectorW"));
      return Number.isFinite(v) && v > 0 ? v : 300;
    } catch {
      return 300;
    }
  });
  const moreMenuRef = useRef<HTMLDivElement>(null);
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

  const mediaVideoRefs = useRef(new Map<number, HTMLVideoElement>());
  const mediaDragRef = useRef<{
    id: number;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: MediaOverlay;
    rect: DOMRect;
  } | null>(null);
  const dividerDragRef = useRef<{
    kind: "timeline" | "inspector" | "left";
    startPos: number;
    startSize: number;
  } | null>(null);
  const dropHandlerRef = useRef<(paths: string[]) => void>(() => {});
  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const tlBodyRef = useRef<HTMLDivElement>(null);
  const dragModeRef = useRef<"none" | "scrub" | "trim-start" | "trim-end" | "select">("none");
  const selectAnchorRef = useRef(0);
  const highlightDragRef = useRef<{
    id: number;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: HighlightRegion;
    rect: DOMRect;
  } | null>(null);
  const highlightDrawRef = useRef<{ x: number; y: number } | null>(null);
  const highlightRegionsRef = useRef<HighlightRegion[]>([]);
  highlightRegionsRef.current = highlightRegions;
  const speedRef = useRef({ globalSpeed: 1, speedSegments: [] as SpeedSegment[] });
  speedRef.current = { globalSpeed, speedSegments };
  const blurDragRef = useRef<{
    id: number;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: BlurRegion;
    rect: DOMRect;
  } | null>(null);

  const activeTrimEnd =
    duration > 0 ? Math.min(duration, trimEnd > 0 ? Math.max(0.2, trimEnd) : duration) : 0;
  const activeTrimStart =
    duration > 0 ? Math.max(0, Math.min(trimStart, Math.max(0, activeTrimEnd - 0.2))) : 0;
  const trimmedDuration = Math.max(0, activeTrimEnd - activeTrimStart);
  const isTrimmed =
    duration > 0 && (activeTrimStart > 0.05 || activeTrimEnd < duration - 0.05);
  const outDuration =
    duration > 0
      ? outputDuration(activeTrimStart, activeTrimEnd, cutRanges, globalSpeed, speedSegments)
      : 0;
  const hasSpeed = Math.abs(globalSpeed - 1) > 0.001 || speedSegments.length > 0;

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
      return (
        ct >= activeTrimStart - 0.001 &&
        ct <= activeTrimEnd + 0.001 &&
        !cutAt(ct, cutRanges)
      );
    });
  }, [sortedEvents, duration, activeTrimStart, activeTrimEnd, cutRanges]);
  const clusters = useMemo(
    () => (mouseZoomEnabled ? buildClusters(activeEvents, camCfg) : []),
    [activeEvents, camCfg, mouseZoomEnabled]
  );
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
        mouseZoomEnabled,
        smoothing,
        highlight,
        cursorStyle,
        cursorSize,
        highlightColor,
        cursorVisibility,
        cursorHideIdle,
        bg,
        paddingPct,
        borderRadius,
        exportAspect,
        exportFormat,
        exportFps,
        compression,
        exportResolution,
        crfValue,
        bgImagePath,
        bgPresetId,
        shadowEnabled,
        shadowStrength,
        encoderPreset,
        rateMode,
        bitrateMbps,
        trimStart,
        trimEnd,
        cutRanges,
        splitPoints,
        globalSpeed,
        speedSegments,
        blurRegions,
        highlightRegions,
        keystrokesEnabled,
        keystrokeSize,
        textOverlays,
        mediaOverlays,
        monitorIndex,
        roiEnabled,
        roi,
      },
    }),
    [
      videoPath, duration, sourceAspect, sortedEvents, zoom, stability, zoomIn, zoomOut,
      hold, anticipate, zoomLead, mouseZoomEnabled, smoothing, highlight, cursorStyle, cursorSize,
      highlightColor, cursorVisibility, cursorHideIdle, bg, paddingPct, borderRadius, exportAspect,
      exportFormat, exportFps, compression, exportResolution, crfValue, bgImagePath, bgPresetId,
      shadowEnabled, shadowStrength, encoderPreset, rateMode, bitrateMbps,
      trimStart, trimEnd, cutRanges,
      splitPoints, globalSpeed, speedSegments, blurRegions, highlightRegions, keystrokesEnabled, keystrokeSize, textOverlays,
      mediaOverlays, monitorIndex, roiEnabled, roi,
    ]
  );
  const currentCanonical = useMemo(() => canonicalProject(currentProject), [currentProject]);
  const hasProjectContent =
    !!videoPath ||
    events.length > 0 ||
    textOverlays.length > 0 ||
    mediaOverlays.length > 0 ||
    cutRanges.length > 0 ||
    speedSegments.length > 0 ||
    Math.abs(globalSpeed - 1) > 0.001 ||
    blurRegions.length > 0 ||
    highlightRegions.length > 0;
  const projectDirty = hasProjectContent && currentCanonical !== lastSavedCanonical;
  const projectName = projectPath ? projectNameFromPath(projectPath) : "Project mới";

  useEffect(() => {
    document.title = `${projectDirty ? "● " : ""}${projectName} — Smart Screen Recorder`;
  }, [projectDirty, projectName]);

  // ── Undo/redo: snapshot toàn bộ editor (cài đặt + chữ + ảnh/video + trim) ──
  const editorJson = useMemo(() => JSON.stringify(currentProject.editor), [currentProject]);
  const editorJsonRef = useRef(editorJson);
  editorJsonRef.current = editorJson;
  const historyRef = useRef<{
    past: string[];
    future: string[];
    last: string | null;
    baselineNext: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }>({ past: [], future: [], last: null, baselineNext: true, timer: null });

  function syncHistoryMeta() {
    const h = historyRef.current;
    const pending = !h.baselineNext && h.last !== null && editorJsonRef.current !== h.last ? 1 : 0;
    setHistoryMeta({ past: h.past.length + pending, future: h.future.length });
  }
  function resetHistoryBaseline() {
    const h = historyRef.current;
    if (h.timer) clearTimeout(h.timer);
    h.timer = null;
    h.past = [];
    h.future = [];
    h.last = null;
    h.baselineNext = true;
    setHistoryMeta({ past: 0, future: 0 });
  }
  function flushHistory() {
    const h = historyRef.current;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    const cur = editorJsonRef.current;
    if (h.baselineNext || h.last === null) {
      h.last = cur;
      h.baselineNext = false;
      setHistoryMeta({ past: h.past.length, future: h.future.length });
      return;
    }
    if (cur !== h.last) {
      h.past.push(h.last);
      if (h.past.length > 50) h.past.splice(0, h.past.length - 50);
      h.last = cur;
      h.future = [];
    }
    setHistoryMeta({ past: h.past.length, future: h.future.length });
  }
  useEffect(() => {
    const h = historyRef.current;
    if (h.baselineNext || h.last === null) {
      h.last = editorJson;
      h.baselineNext = false;
      setHistoryMeta({ past: h.past.length, future: h.future.length });
      return;
    }
    if (editorJson === h.last) return;
    if (h.timer) clearTimeout(h.timer);
    syncHistoryMeta();
    // Gộp các thay đổi liên tục (kéo slider/chữ) thành 1 bước undo sau 400ms yên.
    h.timer = setTimeout(() => flushHistory(), 400);
    return () => {
      if (h.timer) clearTimeout(h.timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorJson]);

  function applyEditorSnapshot(e: ProjectEditorState) {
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
    setCursorHideIdle(e.cursorHideIdle);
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
      (["light", "balanced", "quality", "custom"].includes(e.compression)
        ? e.compression
        : "balanced") as Compression
    );
    setExportResolution(
      (["720", "1080", "1440", "source"].includes(e.exportResolution)
        ? e.exportResolution
        : "source") as ExportResolution
    );
    setCrfValue(e.crfValue);
    setBgImagePath(e.bgImagePath);
    setBgPresetId(e.bgPresetId);
    setShadowEnabled(e.shadowEnabled);
    setShadowStrength(e.shadowStrength);
    setEncoderPreset(e.encoderPreset);
    setRateMode(e.rateMode === "bitrate" ? "bitrate" : "crf");
    setBitrateMbps(e.bitrateMbps);
    setTrimStart(e.trimStart);
    setTrimEnd(e.trimEnd);
    setCutRanges(e.cutRanges);
    setSplitPoints(e.splitPoints);
    setGlobalSpeed(e.globalSpeed);
    setSpeedSegments(e.speedSegments);
    setBlurRegions(e.blurRegions);
    setHighlightRegions(e.highlightRegions);
    setMouseZoomEnabled(e.mouseZoomEnabled);
    setKeystrokesEnabled(e.keystrokesEnabled);
    setKeystrokeSize(e.keystrokeSize);
    setTextOverlays(e.textOverlays);
    setMediaOverlays(e.mediaOverlays);
    setMonitorIndex(e.monitorIndex);
    setRoiEnabled(e.roiEnabled);
    setRoi(e.roi);
  }
  function undoEditor() {
    flushHistory();
    const h = historyRef.current;
    const prev = h.past.pop();
    if (prev === undefined || h.last === null) return;
    h.future.push(h.last);
    h.last = prev;
    setHistoryMeta({ past: h.past.length, future: h.future.length });
    applyEditorSnapshot(JSON.parse(prev) as ProjectEditorState);
  }
  function redoEditor() {
    flushHistory();
    const h = historyRef.current;
    const next = h.future.pop();
    if (next === undefined || h.last === null) return;
    h.past.push(h.last);
    h.last = next;
    setHistoryMeta({ past: h.past.length, future: h.future.length });
    applyEditorSnapshot(JSON.parse(next) as ProjectEditorState);
  }
  const undoRef = useRef(undoEditor);
  undoRef.current = undoEditor;
  const redoRef = useRef(redoEditor);
  redoRef.current = redoEditor;

  // ── Chọn đối tượng gọn gàng (loại trừ lẫn nhau để Inspector theo ngữ cảnh rõ ràng) ──
  function clearObjectSelection() {
    setSelectedTextId(null);
    setSelectedMediaId(null);
    setSelectedBlurId(null);
    setSelectedHighlightId(null);
    setSelectedSpeedId(null);
    setSelectedClick(null);
  }
  function selectText(id: number | null) {
    setSelectedTextId(id);
    if (id !== null) {
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedSpeedId(null);
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }
  function selectMedia(id: number | null) {
    setSelectedMediaId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedSpeedId(null);
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }
  function selectBlur(id: number | null) {
    setSelectedBlurId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedHighlightId(null);
      setSelectedSpeedId(null);
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }
  function selectHighlight(id: number | null) {
    setSelectedHighlightId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedSpeedId(null);
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }
  function selectSpeed(id: number | null) {
    setSelectedSpeedId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }
  function selectClick(c: CursorEvent | null) {
    editingClickAxisRef.current = null;
    selectedClickRef.current = c;
    setSelectedClick(c);
    if (c !== null) {
      setClickXText(formatCoordPercent(c.x));
      setClickYText(formatCoordPercent(c.y));
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedSpeedId(null);
      setRightContextDismissed(false);
      setRightCollapsed(false);
    }
  }
  useEffect(() => {
    if (!selectedClick) {
      editingClickAxisRef.current = null;
      setClickXText("");
      setClickYText("");
      return;
    }
    if (editingClickAxisRef.current !== "x") {
      setClickXText(formatCoordPercent(selectedClick.x));
    }
    if (editingClickAxisRef.current !== "y") {
      setClickYText(formatCoordPercent(selectedClick.y));
    }
  }, [selectedClick]);
  function selectRange(range: { start: number; end: number } | null) {
    setSelRange(range);
    if (range !== null) {
      setSelectedClick(null);
      setRightContextDismissed(false);
    }
  }

  // Đóng menu "…" khi bấm ra ngoài.
  useEffect(() => {
    if (!showMoreMenu) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [showMoreMenu]);

  // ── Panel kéo giãn: kẹp theo cửa sổ + nhớ localStorage ───────────────────
  const RAIL_W = 56;
  const MIN_CENTER_W = 400;
  const clampTimelineH = (v: number) =>
    clampNum(v, 112, Math.max(112, Math.floor(window.innerHeight * 0.42)));
  const clampLeftW = (v: number, rCollapsed = rightCollapsed, rW = inspectorW) => {
    const rightNeed = rCollapsed ? 0 : rW + 6;
    const maxW = Math.max(200, Math.min(340, window.innerWidth - RAIL_W - rightNeed - MIN_CENTER_W - 6));
    return clampNum(v, 200, maxW);
  };
  const clampInspectorW = (v: number, lCollapsed = leftCollapsed, lW = leftW) => {
    const leftNeed = lCollapsed ? 0 : lW + 6;
    const maxW = Math.max(240, Math.min(460, window.innerWidth - RAIL_W - leftNeed - MIN_CENTER_W - 6));
    return clampNum(v, 240, maxW);
  };
  useEffect(() => {
    try {
      localStorage.setItem("ssr.timelineH", String(Math.round(timelineH)));
    } catch { /* bỏ qua */ }
  }, [timelineH]);
  useEffect(() => {
    try {
      localStorage.setItem("ssr.inspectorW", String(Math.round(inspectorW)));
    } catch { /* bỏ qua */ }
  }, [inspectorW]);
  useEffect(() => {
    try {
      localStorage.setItem("ssr.leftW", String(Math.round(leftW)));
    } catch { /* bỏ qua */ }
  }, [leftW]);
  useEffect(() => {
    try {
      localStorage.setItem("ssr.leftCollapsed", leftCollapsed ? "1" : "0");
    } catch { /* bỏ qua */ }
  }, [leftCollapsed]);
  useEffect(() => {
    try {
      localStorage.setItem("ssr.leftTab", leftTab);
    } catch { /* bỏ qua */ }
  }, [leftTab]);
  useEffect(() => {
    try {
      localStorage.setItem("ssr.rightCollapsed", rightCollapsed ? "1" : "0");
    } catch { /* bỏ qua */ }
  }, [rightCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem("ssr.recordCountdown", countdownEnabled ? "1" : "0");
    } catch { /* bỏ qua */ }
  }, [countdownEnabled]);

  useEffect(() => {
    try {
      localStorage.setItem("ssr.mouseZoom", mouseZoomEnabled ? "1" : "0");
    } catch { /* bỏ qua */ }
  }, [mouseZoomEnabled]);

  function clearCountdownTimer() {
    if (countdownTimerRef.current !== null) {
      window.clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }

  function cancelCountdown(silent = false) {
    if (!countdownActiveRef.current && countdown === null && countdownStage === "idle") return;
    countdownTokenRef.current += 1;
    countdownActiveRef.current = false;
    clearCountdownTimer();
    setCountdown(null);
    setCountdownStage("idle");
    if (!silent) {
      setStatus({ text: "Đã hủy đếm ngược quay màn hình.", tone: "idle" });
    }
  }

  useEffect(() => {
    return () => {
      countdownTokenRef.current += 1;
      countdownActiveRef.current = false;
      clearCountdownTimer();
    };
  }, []);

  useEffect(() => {
    if (countdownStage === "idle") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelCountdown();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdownStage]);
  const leftWRef = useRef(leftW);
  leftWRef.current = leftW;
  const inspectorWRef = useRef(inspectorW);
  inspectorWRef.current = inspectorW;
  useEffect(() => {
    const onResize = () => {
      setTimelineH((v) => clampTimelineH(v));
      const budget = Math.max(0, window.innerWidth - RAIL_W - MIN_CENTER_W - (leftCollapsed ? 0 : 6) - (rightCollapsed ? 0 : 6));
      let nextL = leftWRef.current;
      let nextR = inspectorWRef.current;
      if (!leftCollapsed && !rightCollapsed) {
        const maxL = Math.max(200, Math.min(340, Math.floor(budget * 0.46)));
        nextL = clampNum(nextL, 200, maxL);
        const maxR = Math.max(240, Math.min(460, budget - nextL));
        nextR = clampNum(nextR, 240, maxR);
      } else if (!leftCollapsed) {
        nextL = clampNum(nextL, 200, Math.max(200, Math.min(340, budget)));
      } else if (!rightCollapsed) {
        nextR = clampNum(nextR, 240, Math.max(240, Math.min(460, budget)));
      }
      if (nextL !== leftWRef.current) setLeftW(nextL);
      if (nextR !== inspectorWRef.current) setInspectorW(nextR);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftCollapsed, rightCollapsed]);
  function dividerHandlers(kind: "timeline" | "inspector" | "left") {
    return {
      onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        dividerDragRef.current = {
          kind,
          startPos: kind === "timeline" ? e.clientY : e.clientX,
          startSize: kind === "timeline" ? timelineH : kind === "left" ? leftW : inspectorW,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = dividerDragRef.current;
        if (!d || d.kind !== kind) return;
        if (kind === "timeline") {
          // Kéo lên = timeline cao hơn.
          setTimelineH(clampTimelineH(d.startSize - (e.clientY - d.startPos)));
        } else if (kind === "left") {
          // Kéo sang phải = sidebar trái rộng hơn.
          setLeftW(clampLeftW(d.startSize + (e.clientX - d.startPos)));
        } else {
          // Kéo sang trái = inspector phải rộng hơn.
          setInspectorW(clampInspectorW(d.startSize - (e.clientX - d.startPos)));
        }
      },
      onPointerUp: () => {
        dividerDragRef.current = null;
      },
      onPointerCancel: () => {
        dividerDragRef.current = null;
      },
      onDoubleClick: () => {
        if (kind === "timeline") setTimelineH(clampTimelineH(204));
        else if (kind === "left") setLeftW(clampLeftW(248));
        else setInspectorW(clampInspectorW(300));
      },
    };
  }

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
    setCursorHideIdle(e.cursorHideIdle);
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
      (["light", "balanced", "quality", "custom"].includes(e.compression)
        ? e.compression
        : "balanced") as Compression
    );
    setExportResolution(
      (["720", "1080", "1440", "source"].includes(e.exportResolution)
        ? e.exportResolution
        : "source") as ExportResolution
    );
    setCrfValue(e.crfValue);
    setBgImagePath(e.bgImagePath);
    setBgPresetId(e.bgPresetId);
    setShadowEnabled(e.shadowEnabled);
    setShadowStrength(e.shadowStrength);
    setEncoderPreset(e.encoderPreset);
    setRateMode(e.rateMode === "bitrate" ? "bitrate" : "crf");
    setBitrateMbps(e.bitrateMbps);
    setTrimStart(e.trimStart);
    setTrimEnd(e.trimEnd);
    setCutRanges(e.cutRanges);
    setSplitPoints(e.splitPoints);
    setGlobalSpeed(e.globalSpeed);
    setSpeedSegments(e.speedSegments);
    setBlurRegions(e.blurRegions);
    setHighlightRegions(e.highlightRegions);
    setMouseZoomEnabled(e.mouseZoomEnabled);
    setKeystrokesEnabled(e.keystrokesEnabled);
    setKeystrokeSize(e.keystrokeSize);
    setTextOverlays(e.textOverlays);
    setMediaOverlays(e.mediaOverlays);
    setMonitorIndex(e.monitorIndex);
    setRoiEnabled(e.roiEnabled);
    setRoi(e.roi);
    setSelectedClick(null);
    setSelectedTextId(null);
    setSelectedMediaId(null);
    setSelectedBlurId(null);
    setSelectedSpeedId(null);
    setSelRange(null);
    resetHistoryBaseline();
    void checkMediaFiles(e.mediaOverlays);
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
      } else if (key === "b") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
        e.preventDefault();
        e.stopPropagation();
        splitAtPlayheadRef.current();
      } else if (key === "z" || key === "y") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
        e.preventDefault();
        e.stopPropagation();
        if (key === "y" || e.shiftKey) redoRef.current();
        else undoRef.current();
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
    let unlisten: Promise<() => void> | null = null;
    let unlistenRoi: Promise<() => void> | null = null;
    try {
      unlisten = listen<number>("export-progress", (e) => {
        setExportProgress(Math.min(100, Math.max(0, e.payload)));
      });
      unlistenRoi = listen<{ monitor_index: number; roi: Roi }>("roi-selected", (e) => {
        setMonitorIndex(e.payload.monitor_index);
        setRoi(e.payload.roi);
        setRoiEnabled(true);
        setStatus({ text: "Đã khoanh vùng quay trên màn hình. Bấm quay để ghi đúng vùng này.", tone: "ok" });
      });
    } catch {
      /* Ngoài Tauri (dev trình duyệt): không có event backend. */
    }
    return () => {
      unlisten?.then((fn) => fn()).catch(() => {});
      unlistenRoi?.then((fn) => fn()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  // Phím tắt pro: Space/K phát-dừng, J/L tua ∓2s (giữ lặp nhanh dần),
  // ←/→ 1s, Shift+←/→ 5s, T thêm chữ, ? bảng phím tắt, Esc đóng.
  const seekRepeatRef = useRef<{ key: string; count: number; last: number }>({
    key: "",
    count: 0,
    last: 0,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey) return;
      if (e.altKey && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const key = e.key.toLowerCase();
      const togglePlay = () => {
        setPlaying((p) => {
          if (!p && duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)) {
            seekTo(activeTrimStart);
          }
          return !p;
        });
      };
      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if (e.key === "Escape") {
        setShowShortcuts(false);
        setShowMoreMenu(false);
      } else if ((e.code === "Space" || key === "k") && videoUrl) {
        e.preventDefault();
        if (!e.repeat) togglePlay();
      } else if ((key === "j" || key === "l") && videoUrl && duration > 0) {
        e.preventDefault();
        const now = performance.now();
        const r = seekRepeatRef.current;
        if (r.key === key && now - r.last < 450) r.count += 1;
        else r.count = 0;
        r.key = key;
        r.last = now;
        const step = 2 * Math.min(4, 1 + r.count * 0.5);
        seekTo(time + (key === "l" ? step : -step));
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && videoUrl && duration > 0) {
        e.preventDefault();
        // ←/→ từng frame (1/30s), Shift 1s, Alt 5s.
        const step = e.altKey ? 5 : e.shiftKey ? 1 : 1 / 30;
        seekTo(time + (e.key === "ArrowRight" ? step : -step));
      } else if (key === "i" && videoUrl && duration > 0) {
        // I/O đánh dấu đoạn chọn để xóa ripple (trim đầu/cuối kéo tay cầm).
        e.preventDefault();
        setSelRange((prev) => ({
          start: Math.min(time, prev && prev.end > time ? prev.end - 0.05 : duration),
          end: prev && prev.end > time ? prev.end : Math.min(duration, time + 1),
        }));
        setSelectedClick(null);
        setRightContextDismissed(false);
      } else if (key === "o" && videoUrl && duration > 0) {
        e.preventDefault();
        setSelRange((prev) => ({
          start: prev && prev.start < time ? prev.start : Math.max(0, time - 1),
          end: Math.max(time, prev && prev.start < time ? prev.start + 0.05 : 0),
        }));
        setSelectedClick(null);
        setRightContextDismissed(false);
      } else if (key === "x" && selRange) {
        e.preventDefault();
        deleteSelectedSegmentRef.current();
      } else if (key === "t" && videoUrl) {
        e.preventDefault();
        addTextOverlay();
      } else if ((e.key === "Backspace" || e.key === "Delete") && selRange) {
        e.preventDefault();
        deleteSelectedSegmentRef.current();
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedClick) {
        e.preventDefault();
        setEvents((prev) => prev.filter((x) => x !== selectedClick));
        setSelectedClick(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoUrl, time, duration, selectedClick, activeTrimStart, activeTrimEnd, selRange]);

  // Ctrl+scroll trên timeline: zoom trục thời gian (cuộn ngang khi phóng to).
  useEffect(() => {
    const el = tlBodyRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setTlZoom((z) => clampNum(z * Math.exp(-e.deltaY * 0.0015), 1, 10));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Đồng bộ playhead trực tiếp từ video.currentTime ở 60fps (tôn trọng trim in/out).
  useEffect(() => {
    if (!playing) {
      const v = videoRef.current;
      if (v && !v.paused) v.pause();
      return;
    }
    const v = videoRef.current;
    if (v && videoUrl) {
      const startCut = cutAt(time, cutRanges);
      const startPos =
        duration > 0 && (time < activeTrimStart || time >= activeTrimEnd - 0.03)
          ? activeTrimStart
          : startCut
          ? Math.min(activeTrimEnd, startCut.end + 0.001)
          : time;
      // Đồng hồ ảo: bình thường bám video.currentTime; khi vùng nổi bật đóng
      // băng hình thì video dừng tại start của vùng còn playhead vẫn chạy tiếp
      // theo tốc độ hiệu dụng, hết vùng video nhảy tới playhead và phát tiếp.
      let virtualT = startPos;
      let lastPerf = performance.now();
      const startFreeze = freezeRegionAt(highlightRegionsRef.current, startPos);
      if (startFreeze) {
        v.pause();
        if (Math.abs(v.currentTime - startFreeze.start) > 0.04) v.currentTime = startFreeze.start;
      } else {
        if (Math.abs(v.currentTime - startPos) > 0.04) v.currentTime = startPos;
        v.play().catch(() => {});
      }
      const tickVideo = () => {
        const now = performance.now();
        const dt = Math.min(0.25, Math.max(0, (now - lastPerf) / 1000));
        lastPerf = now;
        const freeze = freezeRegionAt(highlightRegionsRef.current, virtualT);
        let curT: number;
        if (freeze) {
          if (!v.paused) v.pause();
          if (Math.abs(v.currentTime - freeze.start) > 0.04) v.currentTime = freeze.start;
          const sp = speedRef.current;
          virtualT += dt * effectiveSpeedAt(virtualT, sp.globalSpeed, sp.speedSegments);
          curT = virtualT;
        } else {
          if (v.paused && !v.ended) {
            if (Math.abs(v.currentTime - virtualT) > 0.04) v.currentTime = virtualT;
            v.play().catch(() => {});
          }
          curT = v.currentTime;
          virtualT = curT;
        }
        // Phát qua đoạn cắt ripple: nhảy thẳng tới cuối đoạn cắt.
        const cut = cutAt(curT, cutRanges);
        if (cut && cut.end < activeTrimEnd) {
          virtualT = cut.end + 0.001;
          curT = virtualT;
          const f2 = freezeRegionAt(highlightRegionsRef.current, curT);
          v.currentTime = f2 ? f2.start : curT;
          if (!f2 && v.paused) v.play().catch(() => {});
        }
        const stopAt = duration > 0 ? activeTrimEnd : duration;
        if ((!freeze && v.ended) || (stopAt > 0 && curT >= stopAt)) {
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
  }, [playing, duration, videoUrl, activeTrimStart, activeTrimEnd, cutRanges]);

  // Đang dừng mà bật/tắt đóng băng hình: khung hình hiện đúng frame đóng băng
  // (hoặc frame tại playhead khi tắt) ngay, không chờ seek/phát.
  useEffect(() => {
    if (playing) return;
    const v = videoRef.current;
    if (!v || !videoUrl) return;
    const freeze = freezeRegionAt(highlightRegions, time);
    const target = freeze ? freeze.start : time;
    if (Math.abs(v.currentTime - target) > 0.04) v.currentTime = target;
    // Chỉ chạy khi danh sách vùng/trạng thái phát đổi; seek đã tự đặt frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightRegions, playing, videoUrl]);

  // Preview: playbackRate = tốc độ hiệu dụng tại playhead (đoạn riêng thắng
  // toàn cục), cập nhật liên tục khi playhead qua biên đoạn tốc độ.
  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = effectiveSpeedAt(time, globalSpeed, speedSegments);
  }, [time, globalSpeed, speedSegments, videoUrl]);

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
      const freeze = freezeRegionAt(highlightRegionsRef.current, clamped);
      v.currentTime = freeze ? freeze.start : clamped;
    }
  }

  const LANE_LABEL_W = 68;
  function timeFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el || duration <= 0) return 0;
    const r = el.getBoundingClientRect();
    // trackRef nằm trên .tl-inner (đã ở bên trong padding của .tl-body),
    // nên chỉ trừ đúng cột nhãn lane bên trái (LANE_LABEL_W).
    const usable = Math.max(1, r.width - LANE_LABEL_W);
    const ratio = Math.min(1, Math.max(0, (clientX - r.left - LANE_LABEL_W) / usable));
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
    } else if (mode === "select") {
      const a = selectAnchorRef.current;
      setSelRange({ start: Math.min(a, t), end: Math.max(a, t) });
      seekTo(t);
    } else if (mode === "scrub") {
      seekTo(t);
    }
  }

  function resetTrimForDuration(dur: number) {
    setTrimStart(0);
    setTrimEnd(dur);
  }

  // Đóng băng hình: camera + con trỏ + ripple đứng yên tại start của vùng,
  // khớp export (scene_t); chữ/media/viền vẫn theo playhead thật.
  const activeFreeze = freezeRegionAt(highlightRegions, time);
  const sceneTime = activeFreeze ? activeFreeze.start : time;
  const cam = cameraAt(clusters, sceneTime, camCfg);
  const { scale, cxEff, cyEff, k } = cam;
  const cur = cursorAt(sortedEvents, activeClicks, sceneTime, smoothing);

  // Ripple preview: chỉ hiện khi dt >= 0, neo đúng điểm click trong đoạn cắt.
  const activeRipples =
    highlight > 0
      ? activeClicks
          .map((c, idx) => {
            const dt = sceneTime - c.t / 1000;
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
    const dt = sceneTime - c.t / 1000;
    if (dt >= 0 && dt <= CLICK_PRESS_DURATION) {
      const s = 1 - 0.16 * Math.sin((dt / CLICK_PRESS_DURATION) * Math.PI);
      if (s < pressScale) pressScale = s;
    }
  }

  const cursorIdle = (() => {
    if (!cursorHideIdle || sceneTime <= 1.2) return false;
    if (activeClicks.some((c) => Math.abs(sceneTime - c.t / 1000) <= 1.2)) return false;
    // Lần cuối chuột còn di chuyển (vị trí khác hiện tại) cách đây bao lâu?
    let lo = 0;
    let hi = sortedEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedEvents[mid].t / 1000 <= sceneTime) lo = mid + 1;
      else hi = mid;
    }
    let steps = 0;
    for (let i = lo - 1; i >= 0 && steps < 4000; i -= 1, steps += 1) {
      const e = sortedEvents[i];
      if (Math.hypot(e.x - cur.x, e.y - cur.y) > 0.0015) {
        return sceneTime - e.t / 1000 > 1.2;
      }
    }
    return true;
  })();
  const cursorVisible =
    cursorVisibility === "always" ||
    activeClicks.some((c) => {
      const dt = sceneTime - c.t / 1000;
      return dt >= -0.2 && dt <= 0.9;
    });
  const cursorStyleDef = CURSOR_STYLES.find((s) => s.id === cursorStyle) ?? CURSOR_STYLES[0];
  const selectedMonitor = monitors.find((m) => m.index === monitorIndex) ?? monitors[0];

  // ── Cắt đoạn ripple + tách đoạn ─────────────────────────────────────────
  function splitAtPlayhead() {
    if (!videoUrl || duration <= 0) return;
    const t = Math.round(time * 1000) / 1000;
    if (t <= activeTrimStart + 0.05 || t >= activeTrimEnd - 0.05) return;
    if (cutAt(t, cutRanges)) return;
    setSplitPoints((prev) =>
      prev.some((p) => Math.abs(p - t) <= 0.05) ? prev : [...prev, t].sort((a, b) => a - b)
    );
    setStatus({ text: `Đã tách đoạn tại ${fmtTimecode(t)} (Ctrl+B). Bấm đoạn trên lane Cắt rồi xóa nếu cần.`, tone: "ok" });
  }
  const splitAtPlayheadRef = useRef(splitAtPlayhead);
  splitAtPlayheadRef.current = splitAtPlayhead;

  function deleteSelectedSegment() {
    if (!selRange || selRange.end - selRange.start <= 0.05) return;
    const range: CutRange = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start: Math.max(activeTrimStart, selRange.start),
      end: Math.min(activeTrimEnd, selRange.end),
    };
    if (range.end - range.start <= 0.05) return;
    // Không cho cắt hết sạch video.
    if (outputDuration(activeTrimStart, activeTrimEnd, [...cutRanges, range]) < 0.3) {
      setStatus({ text: "Không thể cắt hết toàn bộ video — giữ lại ít nhất 0.3 giây.", tone: "err" });
      return;
    }
    setCutRanges((prev) => normalizeCutRanges([...prev, range]));
    setSelRange(null);
    seekTo(Math.min(activeTrimEnd, range.end + 0.001));
    setStatus({
      text: `Đã xóa đoạn ${fmtTimecode(range.start)}–${fmtTimecode(range.end)} (ripple). Ctrl+Z để hoàn tác.`,
      tone: "ok",
    });
  }
  const deleteSelectedSegmentRef = useRef(deleteSelectedSegment);
  deleteSelectedSegmentRef.current = deleteSelectedSegment;

  /** Đoạn còn giữ chứa t, chia thêm bởi điểm tách — bấm lane Cắt để chọn. */
  function segmentAt(t: number): { start: number; end: number } | null {
    const segs = keptSegments(activeTrimStart, activeTrimEnd, cutRanges);
    const seg = segs.find((sg) => t >= sg.start && t <= sg.end);
    if (!seg) return null;
    let start = seg.start;
    let end = seg.end;
    for (const p of splitPoints) {
      if (p > seg.start && p < seg.end) {
        if (p <= t) start = Math.max(start, p);
        else end = Math.min(end, p);
      }
    }
    return { start, end };
  }

  // ── Tốc độ: toàn cục + đoạn riêng (ghi đè toàn cục) ─────────────────────
  function applySpeedToSelection(speed: number) {
    if (!selRange || selRange.end - selRange.start <= 0.05) return;
    const seg: SpeedSegment = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start: Math.max(activeTrimStart, selRange.start),
      end: Math.min(activeTrimEnd, selRange.end),
      speed: clampSpeed(speed),
    };
    if (seg.end - seg.start <= 0.05) return;
    // Đoạn mới thắng phần chồng nhau: normalize cắt/tách đoạn cũ quanh nó.
    const next = normalizeSpeedSegments([...speedSegments, seg]);
    setSpeedSegments(next);
    const mid = (seg.start + seg.end) / 2;
    selectSpeed(next.find((o) => mid >= o.start && mid < o.end)?.id ?? seg.id);
    setStatus({
      text: `Đã đặt tốc độ ${seg.speed}× cho đoạn ${fmtTimecode(seg.start)}–${fmtTimecode(seg.end)}. Ctrl+Z để hoàn tác.`,
      tone: "ok",
    });
  }
  function patchSpeedSegment(id: number, patch: Partial<SpeedSegment>) {
    setSpeedSegments((prev) =>
      normalizeSpeedSegments(
        prev.map((o) =>
          o.id === id
            ? {
                ...o,
                ...patch,
                start: Math.max(0, patch.start ?? o.start),
                end: Math.max(0, patch.end ?? o.end),
                speed: clampSpeed(patch.speed ?? o.speed),
              }
            : o
        )
      )
    );
  }

  // ── Vùng mờ dữ liệu nhạy cảm ─────────────────────────────────────────────
  function patchBlur(id: number, patch: Partial<BlurRegion>) {
    setBlurRegions((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }
  function addBlurRegion() {
    if (!videoUrl) return;
    const start = Math.max(0, Math.min(time, Math.max(0, duration - 0.5)));
    const item: BlurRegion = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start,
      end: Math.min(duration > 0 ? duration : start + 3, start + 3),
      x: 0.35,
      y: 0.42,
      w: 0.3,
      h: 0.16,
      strength: 16,
      mode: "blur",
    };
    setBlurRegions((prev) => [...prev, item].sort((a, b) => a.start - b.start));
    selectBlur(item.id);
    setStatus({ text: "Đã thêm vùng mờ — kéo trên khung hình để đặt đúng chỗ dữ liệu nhạy cảm.", tone: "ok" });
  }

  // ── Vùng nổi bật: vùng chọn giữ nét, nền ngoài vùng mờ/tối + viền màu ────
  function patchHighlight(id: number, patch: Partial<HighlightRegion>) {
    setHighlightRegions((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }
  function addHighlightRegion(rect?: { x: number; y: number; w: number; h: number }) {
    if (!videoUrl) return;
    const start = Math.max(0, Math.min(time, Math.max(0, duration - 0.5)));
    const item: HighlightRegion = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start,
      end: Math.min(duration > 0 ? duration : start + 3, start + 3),
      x: rect?.x ?? 0.25,
      y: rect?.y ?? 0.25,
      w: rect?.w ?? 0.5,
      h: rect?.h ?? 0.45,
      blurEnabled: false,
      blurStrength: 12,
      dimEnabled: true,
      dimColor: "#000000",
      dimOpacity: 0.55,
      borderColor: "#35a7ff",
      borderWidth: 2,
      borderRadius: 6,
      borderStyle: "solid",
      freezeFrame: false,
    };
    setHighlightRegions((prev) => [...prev, item].sort((a, b) => a.start - b.start));
    selectHighlight(item.id);
    setStatus({
      text: "Đã thêm vùng nổi bật — kéo để di chuyển, kéo góc để đổi cỡ, chỉnh viền/nền ở panel.",
      tone: "ok",
    });
  }
  function startDrawingHighlight() {
    if (!videoUrl) return;
    setDrawingHighlight(true);
    setHighlightDraft(null);
    highlightDrawRef.current = null;
    setStatus({
      text: "Kéo chuột trên khung hình để khoanh vùng muốn làm nổi bật.",
      tone: "idle",
    });
  }

  // Keycap phím tắt đang hiện tại playhead (hiện 1.4s sau khi bấm).
  const activeKeycap = (() => {
    if (!keystrokesEnabled) return null;
    let label: string | null = null;
    for (const e of sortedEvents) {
      if (e.kind !== "key" || !e.key) continue;
      const t = e.t / 1000;
      if (t > time) break;
      if (time - t <= 1.4) label = e.key;
    }
    return label;
  })();
  const keyEventCount = sortedEvents.filter((e) => e.kind === "key").length;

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
    selectText(item.id);
  }
  function patchText(id: number, patch: Partial<TextOverlay>) {
    setTextOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }

  // ── Ảnh/video chèn (media overlay) ────────────────────────────────────────
  function patchMedia(id: number, patch: Partial<MediaOverlay>) {
    setMediaOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }

  /** Kiểm tra file overlay còn tồn tại sau khi mở project; thiếu thì báo + cho chọn lại. */
  async function checkMediaFiles(overlays: MediaOverlay[]) {
    if (!overlays.length) {
      setMissingMediaIds([]);
      return;
    }
    const missing: number[] = [];
    for (const o of overlays) {
      try {
        if (!(await invoke<boolean>("file_exists", { path: o.path }))) missing.push(o.id);
      } catch {
        missing.push(o.id);
      }
    }
    setMissingMediaIds(missing);
    if (missing.length) {
      setStatus({
        text: `${missing.length} file ảnh/video chèn không còn ở đường dẫn cũ — mở tab "Đối tượng" → "Ảnh/video" và bấm "Chọn lại file".`,
        tone: "err",
      });
    }
  }

  async function addMediaOverlayFromPath(path: string): Promise<boolean> {
    const ext = extOf(path);
    const kind = MEDIA_VIDEO_EXTS.includes(ext)
      ? "video"
      : MEDIA_IMAGE_EXTS.includes(ext)
      ? "image"
      : null;
    if (!kind) return false;
    if (!videoUrl) {
      setStatus({ text: "Hãy quay hoặc nạp video chính trước khi chèn ảnh/video.", tone: "err" });
      return false;
    }
    const probe = await probeMedia(path, kind);
    const aspect = probe.naturalW > 0 && probe.naturalH > 0 ? probe.naturalW / probe.naturalH : 16 / 9;
    let w = 0.35;
    let h = (w * stageAspect) / aspect;
    if (h > 0.9) {
      h = 0.9;
      w = (h * aspect) / stageAspect;
    }
    const start = duration > 0 ? clampNum(time, 0, Math.max(0, duration - 0.1)) : Math.max(0, time);
    const span = kind === "video" && probe.sourceDuration > 0 ? probe.sourceDuration : 3;
    const end = duration > 0 ? Math.min(duration, start + span) : start + span;
    const item: MediaOverlay = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      kind,
      path,
      name: baseName(path),
      start,
      end: Math.max(start + 0.1, end),
      x: (1 - w) / 2,
      y: (1 - h) / 2,
      w,
      h,
      radius: 16,
      opacity: 1,
      shadow: true,
      volume: 0.8,
      muted: true,
      loop: false,
      trimStart: 0,
      naturalW: probe.naturalW,
      naturalH: probe.naturalH,
      sourceDuration: probe.sourceDuration,
    };
    setMediaOverlays((prev) => [...prev, item]);
    selectMedia(item.id);
    setStatus({ text: `Đã chèn ${kind === "video" ? "video" : "ảnh"} "${item.name}" tại ${fmtTimecode(start)}.`, tone: "ok" });
    return true;
  }

  async function addMediaOverlay() {
    try {
      const picked = await openDialog({
        title: "Chèn ảnh/video",
        multiple: true,
        filters: [
          { name: "Ảnh/video", extensions: [...MEDIA_IMAGE_EXTS, ...MEDIA_VIDEO_EXTS] },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      for (const path of paths) await addMediaOverlayFromPath(path);
    } catch (e) {
      setStatus({ text: "Không chèn được file: " + String(e), tone: "err" });
    }
  }

  async function relocateMedia(o: MediaOverlay) {
    try {
      const picked = await openDialog({
        title: `Chọn lại file cho "${o.name}"`,
        multiple: false,
        filters: [
          {
            name: o.kind === "video" ? "Video" : "Ảnh",
            extensions: o.kind === "video" ? MEDIA_VIDEO_EXTS : MEDIA_IMAGE_EXTS,
          },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const probe = await probeMedia(picked, o.kind);
      patchMedia(o.id, {
        path: picked,
        name: baseName(picked),
        naturalW: probe.naturalW,
        naturalH: probe.naturalH,
        sourceDuration: probe.sourceDuration,
      });
      setMissingMediaIds((prev) => prev.filter((id) => id !== o.id));
      setStatus({ text: `Đã gắn lại file "${baseName(picked)}".`, tone: "ok" });
    } catch (e) {
      setStatus({ text: "Không chọn lại được file: " + String(e), tone: "err" });
    }
  }

  function duplicateMedia(o: MediaOverlay) {
    const copy: MediaOverlay = {
      ...o,
      id: Date.now() + Math.floor(Math.random() * 1000),
      x: clampNum(o.x + 0.03, 0, Math.max(0, 1 - o.w)),
      y: clampNum(o.y + 0.03, 0, Math.max(0, 1 - o.h)),
    };
    setMediaOverlays((prev) => {
      const idx = prev.findIndex((x) => x.id === o.id);
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    selectMedia(copy.id);
  }

  /** Lớp trên = đứng sau trong mảng (vẽ sau). dir=+1 đưa lên, -1 đưa xuống. */
  function moveMediaLayer(id: number, dir: 1 | -1) {
    setMediaOverlays((prev) => {
      const idx = prev.findIndex((x) => x.id === id);
      const swap = idx + dir;
      if (idx < 0 || swap < 0 || swap >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next;
    });
  }

  function applyLookPreset(preset: LookPreset) {
    setBg(preset.bg);
    setBgPresetId("");
    setBgImagePath("");
    setPaddingPct(preset.paddingPct);
    setBorderRadius(preset.borderRadius);
    setZoom(preset.zoom);
    setCursorStyle(preset.cursorStyle);
    setCursorSize(preset.cursorSize);
    setHighlightColor(preset.highlightColor);
    setStatus({ text: `Đã áp phong cách "${preset.name}".`, tone: "ok" });
  }

  function applyExportPreset(preset: ExportPreset) {
    setExportPresetId(preset.id);
    setExportAspect(preset.aspect);
    setExportFormat(preset.format);
    setExportFps(preset.fps);
    setCompression(preset.compression);
    // Preset KHÔNG ghi đè độ phân giải người dùng đã chọn.
    try {
      localStorage.setItem("ssr.exportPreset", preset.id);
    } catch { /* bỏ qua */ }
    setStatus({ text: `Đã chọn preset xuất "${preset.name}".`, tone: "ok" });
  }

  async function loadMainVideoPath(path: string) {
    if (!(await confirmDiscardUnsaved())) return;
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    preserveTrimRef.current = false;
    resetHistoryBaseline();
    setProjectPath(null);
    setLastSavedCanonical("");
    setVideoPath(path);
    setVideoUrl(convertFileSrc(path));
    setEvents([]);
    setTextOverlays([]);
    setMediaOverlays([]);
    setCutRanges([]);
    setSplitPoints([]);
    setGlobalSpeed(1);
    setSpeedSegments([]);
    setSelectedSpeedId(null);
    setBlurRegions([]);
    setHighlightRegions([]);
    setSelRange(null);
    setSelectedBlurId(null);
    setMissingMediaIds([]);
    setSelectedClick(null);
    setSelectedTextId(null);
    setSelectedMediaId(null);
    setTrimStart(0);
    setTrimEnd(0);
    setTime(0);
    setPlaying(false);
    setStatus({ text: `Đã nạp video "${baseName(path)}".`, tone: "ok" });
  }

  /** Kéo-thả file vào cửa sổ: .ssrproj mở project, ảnh chèn overlay,
   *  video chèn overlay nếu đã có video chính, chưa có thì làm video chính. */
  async function handleDroppedPaths(paths: string[]) {
    let hasMain = !!videoUrl;
    for (const path of paths) {
      const ext = extOf(path);
      try {
        if (ext === "ssrproj" || ext === "json") {
          if (!(await confirmDiscardUnsaved())) return;
          await openProjectFromPath(path);
          hasMain = true;
        } else if (MEDIA_IMAGE_EXTS.includes(ext)) {
          await addMediaOverlayFromPath(path);
        } else if (MEDIA_VIDEO_EXTS.includes(ext) || ["mkv", "webm", "avi"].includes(ext)) {
          if (hasMain && MEDIA_VIDEO_EXTS.includes(ext)) {
            await addMediaOverlayFromPath(path);
          } else if (!hasMain) {
            await loadMainVideoPath(path);
            hasMain = true;
          } else {
            setStatus({ text: `Định dạng .${ext} chưa chèn overlay được (chỉ mp4/mov).`, tone: "err" });
          }
        } else {
          setStatus({ text: `Không hỗ trợ file "${baseName(path)}".`, tone: "err" });
        }
      } catch (e) {
        setStatus({ text: "Không mở được file kéo thả: " + String(e), tone: "err" });
      }
    }
  }
  dropHandlerRef.current = (paths) => void handleDroppedPaths(paths);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    try {
      getCurrentWindow()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragOver(true);
        } else if (payload.type === "leave") {
          setDragOver(false);
        } else if (payload.type === "drop") {
          setDragOver(false);
          dropHandlerRef.current(payload.paths);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
        .catch(() => {
          /* Ngoài Tauri (dev trình duyệt): không có kéo-thả đường dẫn thật. */
        });
    } catch {
      /* Ngoài Tauri: getCurrentWindow ném đồng bộ. */
    }
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Đồng bộ video overlay với playhead chính (phát/tua/lặp/âm lượng).
  useEffect(() => {
    for (const o of mediaOverlays) {
      if (o.kind !== "video") continue;
      const el = mediaVideoRefs.current.get(o.id);
      if (!el) continue;
      el.muted = o.muted;
      el.volume = clampNum(o.volume, 0, 1);
      const visible = time >= o.start && time <= o.end;
      if (!visible) {
        if (!el.paused) el.pause();
        continue;
      }
      // Video chèn chạy theo thời gian BẢN XUẤT (rate 1): cửa sổ hiện được
      // remap bởi cắt/tốc độ, còn nội dung chèn không bị tua nhanh theo.
      el.playbackRate = 1;
      const outElapsed =
        sourceToOutputClamped(time, activeTrimStart, activeTrimEnd, cutRanges, globalSpeed, speedSegments) -
        sourceToOutputClamped(o.start, activeTrimStart, activeTrimEnd, cutRanges, globalSpeed, speedSegments);
      let target = o.trimStart + Math.max(0, outElapsed);
      if (o.loop && o.sourceDuration > o.trimStart) {
        const span = o.sourceDuration - o.trimStart;
        target = o.trimStart + (Math.max(0, outElapsed) % span);
      } else if (o.sourceDuration > 0) {
        target = Math.min(target, Math.max(0, o.sourceDuration - 0.05));
      }
      const drift = Math.abs(el.currentTime - target);
      if (drift > (playing ? 0.35 : 0.04)) {
        try {
          el.currentTime = target;
        } catch { /* metadata chưa sẵn */ }
      }
      if (playing) {
        if (el.paused) el.play().catch(() => {});
      } else if (!el.paused) {
        el.pause();
      }
    }
  }, [time, playing, mediaOverlays, activeTrimStart, activeTrimEnd, cutRanges, globalSpeed, speedSegments]);

  async function beginActualRecording(params: {
    monitorIndex: number | null;
    roi: Roi | null;
    recordKeystrokes: boolean;
  }) {
    setBusy("Đang khởi động phiên ghi…");
    try {
      await invoke("start_recording", params);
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
  }

  async function toggleRecord() {
    if (busy || recordActionPendingRef.current) return;
    if (countdownActiveRef.current) {
      // Chống bấm đúp vô tình hủy ngay vừa lúc khởi động đếm ngược.
      if (performance.now() - countdownStartedAtRef.current < 250) return;
      cancelCountdown();
      return;
    }
    if (!recording) {
      recordActionPendingRef.current = true;
      let ok = false;
      try {
        ok = await confirmDiscardUnsaved();
      } finally {
        recordActionPendingRef.current = false;
      }
      if (!ok) return;

      const recParams = {
        monitorIndex: monitors.length ? monitorIndex : null,
        roi: roiEnabled ? roi : null,
        recordKeystrokes: keystrokesEnabled,
      };

      if (!countdownEnabled) {
        await beginActualRecording(recParams);
        return;
      }

      // Đếm ngược 3-2-1: chỉ gọi start_recording SAU KHI ẩn overlay hoàn toàn + trễ ~150ms
      // để overlay không bao giờ lọt vào video và mốc thời gian sự kiện chuột bắt đầu từ 0.
      setPlaying(false);
      const token = ++countdownTokenRef.current;
      countdownActiveRef.current = true;
      countdownStartedAtRef.current = performance.now();
      setCountdownStage("counting");
      setCountdown(3);
      setStatus({
        text: "Chuẩn bị quay màn hình… Nhấn Esc hoặc Hủy để dừng đếm ngược.",
        tone: "idle",
      });

      const step = (n: number) => {
        if (countdownTokenRef.current !== token) return;
        if (n > 1) {
          setCountdown(n - 1);
          countdownTimerRef.current = window.setTimeout(() => step(n - 1), 1000);
        } else {
          setCountdown(null);
          setCountdownStage("handoff");
          countdownTimerRef.current = window.setTimeout(() => {
            countdownTimerRef.current = null;
            if (countdownTokenRef.current !== token) return;
            countdownActiveRef.current = false;
            setCountdownStage("idle");
            void beginActualRecording(recParams);
          }, 150);
        }
      };
      countdownTimerRef.current = window.setTimeout(() => step(3), 1000);
    } else {
      setBusy("Đang hoàn tất tệp ghi hình…");
      try {
        const r = await invoke<RecordResult>("stop_recording");
        setRecording(false);
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        resetHistoryBaseline();
        setProjectPath(null);
        setLastSavedCanonical("");
        setVideoPath(r.video_path);
        setVideoUrl(convertFileSrc(r.video_path));
        setEvents(r.events);
        setTextOverlays([]);
        setMediaOverlays([]);
        setCutRanges([]);
        setSplitPoints([]);
        setGlobalSpeed(1);
        setSpeedSegments([]);
        setSelectedSpeedId(null);
        setBlurRegions([]);
        setHighlightRegions([]);
        setSelRange(null);
        setSelectedBlurId(null);
        setSelectedTextId(null);
        setSelectedMediaId(null);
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

  /** Nạp video chính qua hộp thoại native để lấy ĐƯỜNG DẪN THẬT.
   *  Trước đây dùng <input type=file> của trình duyệt: File không có path gốc
   *  nên videoPath bị đặt "" và nút Xuất disabled vĩnh viễn (!!busy || !videoPath). */
  async function pickMainVideo() {
    try {
      const picked = await openDialog({
        title: "Nạp video từ máy",
        multiple: false,
        filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "avi"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      await loadMainVideoPath(picked);
    } catch (e) {
      setStatus({ text: "Không nạp được video: " + String(e), tone: "err" });
    }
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
      resetHistoryBaseline();
      setProjectPath(null);
      setLastSavedCanonical("");
      setVideoPath(p);
      setVideoUrl(convertFileSrc(p));
      setEvents(sampleEvents());
      setTextOverlays([]);
      setMediaOverlays([]);
      setCutRanges([]);
      setSplitPoints([]);
      setGlobalSpeed(1);
      setSpeedSegments([]);
      setSelectedSpeedId(null);
      setBlurRegions([]);
      setHighlightRegions([]);
      setSelRange(null);
      setSelectedBlurId(null);
      setSelectedTextId(null);
      setSelectedMediaId(null);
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
        text: "Hãy quay hoặc nạp video trước khi xuất.",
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
        cursorHideIdle,
        textOverlays: textOverlays.map(({ id: _id, ...rest }) => rest),
        mediaOverlays,
        cutRanges,
        globalSpeed,
        speedSegments,
        blurRegions,
        highlightRegions,
        mouseZoomEnabled,
        keystrokesEnabled,
        keystrokeSize,
        resolution: exportResolution,
        crfCustom: compression === "custom" ? crfValue : null,
        bgImagePath: bgImagePath || null,
        bgPresetId: bgPresetId || null,
        shadowEnabled,
        shadowStrength,
        encoderPreset,
        rateMode,
        bitrateMbps,
      });
      setLastExportPath(out);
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
      x: sortedEvents.length ? clampNum(cur.x, 0, 1) : 0.5,
      y: sortedEvents.length ? clampNum(cur.y, 0, 1) : 0.5,
      kind: "click",
    };
    setEvents((prev) => [...prev, pt].sort((a, b) => a.t - b.t));
    selectClick(pt);
  }

  function patchSelectedClick(patch: { x?: number; y?: number }) {
    const target = selectedClickRef.current;
    if (!target) return;
    const { updated } = updateEventPosition([target], target, patch);
    if (updated === target) return;
    selectedClickRef.current = updated;
    setEvents((prev) => prev.map((ev) => (ev === target ? updated : ev)));
    setSelectedClick(updated);
  }

  function deleteSelectedClick() {
    const target = selectedClickRef.current ?? selectedClick;
    if (!target) return;
    setEvents((prev) => prev.filter((x) => x !== target));
    selectedClickRef.current = null;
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

  const selectedText = textOverlays.find((o) => o.id === selectedTextId) ?? null;
  const selectedMediaEntry = (() => {
    if (selectedMediaId === null) return null;
    const idx = mediaOverlays.findIndex((o) => o.id === selectedMediaId);
    return idx >= 0 ? { o: mediaOverlays[idx], layerIdx: idx } : null;
  })();
  const selectedBlur = blurRegions.find((o) => o.id === selectedBlurId) ?? null;
  const selectedHighlight =
    highlightRegions.find((o) => o.id === selectedHighlightId) ?? null;
  const selectedSpeed = speedSegments.find((o) => o.id === selectedSpeedId) ?? null;
  const totalObjects =
    textOverlays.length +
    mediaOverlays.length +
    blurRegions.length +
    highlightRegions.length +
    cutRanges.length +
    speedSegments.length;

  const objectsPanelOpen = !leftCollapsed && leftTab === "objects";
  const activeContextKind:
    | "text" | "media" | "blur" | "highlight" | "speed" | "click" | "range" | null =
    selectedText
      ? "text"
      : selectedMediaEntry
      ? "media"
      : selectedBlur
      ? "blur"
      : selectedHighlight
      ? "highlight"
      : selectedSpeed
      ? "speed"
      : selectedClick
      ? "click"
      : selRange
      ? "range"
      : null;
  const showRightContext =
    activeContextKind !== null &&
    !rightContextDismissed &&
    !(
      objectsPanelOpen &&
      (activeContextKind === "text" ||
        activeContextKind === "media" ||
        activeContextKind === "blur" ||
        activeContextKind === "highlight" ||
        activeContextKind === "speed")
    );

  const activeContextLabel =
    activeContextKind === "text"
      ? `Chữ: ${selectedText?.text.trim() || "(trống)"}`
      : activeContextKind === "media"
      ? `${selectedMediaEntry?.o.kind === "video" ? "Video" : "Ảnh"}: ${selectedMediaEntry?.o.name ?? ""}`
      : activeContextKind === "blur"
      ? `Vùng mờ (${selectedBlur?.mode === "pixelate" ? "Pixelate" : "Blur"})`
      : activeContextKind === "highlight"
      ? "Vùng nổi bật"
      : activeContextKind === "speed"
      ? `Đoạn tốc độ ${selectedSpeed?.speed ?? 1}×`
      : activeContextKind === "click"
      ? `Mốc click ${fmtTimecode((selectedClick?.t ?? 0) / 1000)}`
      : activeContextKind === "range" && selRange
      ? `Đoạn chọn ${fmtTimecode(selRange.start)}–${fmtTimecode(selRange.end)}`
      : "";

  const activeWovenBg = useMemo(
    () => (bgPresetId ? WOVEN_BG_PRESETS.find((p) => p.id === bgPresetId) ?? null : null),
    [bgPresetId]
  );

  const stageBgCss = bgImagePath
    ? `url(${convertFileSrc(bgImagePath)}) center / cover no-repeat`
    : activeWovenBg
    ? `url(${activeWovenBg.src}) center / cover no-repeat`
    : bg;

  const activeBgLabel = bgImagePath
    ? `Ảnh: ${baseName(bgImagePath)}`
    : activeWovenBg
    ? activeWovenBg.name
    : BG_PRESETS.find((p) => p.css === bg)?.name ?? bg;

  const workspaceCols = [
    `${RAIL_W}px`,
    ...(leftCollapsed ? [] : [`${leftW}px`, "6px"]),
    "minmax(0, 1fr)",
    ...(rightCollapsed ? [] : ["6px", `${inspectorW}px`]),
  ].join(" ");

  function openLeftTab(tab: "style" | "add" | "objects" | "record") {
    if (leftTab === tab && !leftCollapsed) {
      setLeftCollapsed(true);
    } else {
      setLeftTab(tab);
      setLeftCollapsed(false);
    }
  }

  function openRightTab(tab: "overview" | "camera" | "cursor" | "export") {
    setRightTab(tab);
    setRightContextDismissed(true);
    setRightCollapsed(false);
  }

  function renderTextDetail(o: TextOverlay) {
    return (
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
              selectText(null);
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
              onChange={(e) =>
                patchText(o.id, { end: Math.max(o.start + 0.1, Number(e.target.value) || 0) })
              }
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
          <SliderRow
            label="Bo góc nền"
            valueText={`${o.bgRadius.toFixed(2)}em`}
            min={0}
            max={0.8}
            step={0.05}
            value={o.bgRadius}
            onChange={(v) => patchText(o.id, { bgRadius: v })}
          />
        )}
        <SliderRow
          label="Cỡ chữ"
          valueText={`${Math.round(o.size)}px`}
          min={16}
          max={72}
          step={2}
          value={o.size}
          onChange={(v) => patchText(o.id, { size: v })}
        />
        <SliderRow
          label="Vị trí ngang"
          valueText={`${Math.round(o.x * 100)}%`}
          min={0}
          max={1}
          step={0.01}
          value={o.x}
          onChange={(v) => patchText(o.id, { x: v })}
        />
        <SliderRow
          label="Vị trí dọc"
          valueText={`${Math.round(o.y * 100)}%`}
          min={0}
          max={1}
          step={0.01}
          value={o.y}
          onChange={(v) => patchText(o.id, { y: v })}
        />
      </div>
    );
  }

  function renderMediaDetail(o: MediaOverlay, layerIdx: number) {
    const missing = missingMediaIds.includes(o.id);
    return (
      <div className="text-detail">
        {missing && (
          <p className="hint-text media-missing-note" style={{ marginTop: 0 }}>
            File không còn ở đường dẫn cũ. Bấm "Chọn lại file" để gắn lại.
          </p>
        )}
        <div className="text-times">
          <label>
            Từ (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) => patchMedia(o.id, { start: Math.max(0, Number(e.target.value) || 0) })}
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
              onChange={(e) =>
                patchMedia(o.id, { end: Math.max(o.start + 0.1, Number(e.target.value) || 0) })
              }
            />
          </label>
        </div>
        <SliderRow
          label="Độ mờ"
          valueText={`${Math.round(o.opacity * 100)}%`}
          min={0.05}
          max={1}
          step={0.01}
          value={o.opacity}
          onChange={(v) => patchMedia(o.id, { opacity: v })}
        />
        <SliderRow
          label="Bo góc"
          valueText={`${Math.round(o.radius)}px`}
          min={0}
          max={64}
          step={1}
          value={o.radius}
          onChange={(v) => patchMedia(o.id, { radius: v })}
        />
        <div className="media-toggle-row">
          <label className="check-row compact">
            <input
              type="checkbox"
              checked={o.shadow}
              onChange={(e) => patchMedia(o.id, { shadow: e.target.checked })}
            />
            <span>Đổ bóng</span>
          </label>
          {o.kind === "video" && (
            <>
              <label className="check-row compact">
                <input
                  type="checkbox"
                  checked={o.muted}
                  onChange={(e) => patchMedia(o.id, { muted: e.target.checked })}
                />
                <span>Tắt tiếng</span>
              </label>
              <label className="check-row compact">
                <input
                  type="checkbox"
                  checked={o.loop}
                  onChange={(e) => patchMedia(o.id, { loop: e.target.checked })}
                />
                <span>Lặp</span>
              </label>
            </>
          )}
        </div>
        {o.kind === "video" && (
          <>
            <SliderRow
              label="Âm lượng"
              valueText={`${Math.round(o.volume * 100)}%`}
              min={0}
              max={1}
              step={0.01}
              value={o.volume}
              onChange={(v) => patchMedia(o.id, { volume: v })}
            />
            <div className="text-times">
              <label>
                Cắt đầu video phụ (s)
                <input
                  type="number"
                  className="pro-input small"
                  min={0}
                  step={0.1}
                  value={Number(o.trimStart.toFixed(1))}
                  onChange={(e) =>
                    patchMedia(o.id, {
                      trimStart: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </label>
            </div>
          </>
        )}
        <div className="media-actions">
          <button
            className="mini-btn"
            title="Đưa lên lớp trên"
            disabled={layerIdx >= mediaOverlays.length - 1}
            onClick={() => moveMediaLayer(o.id, 1)}
          >
            Lớp ↑
          </button>
          <button
            className="mini-btn"
            title="Đưa xuống lớp dưới"
            disabled={layerIdx <= 0}
            onClick={() => moveMediaLayer(o.id, -1)}
          >
            Lớp ↓
          </button>
          <button className="mini-btn" onClick={() => duplicateMedia(o)}>
            Nhân đôi
          </button>
          <button
            className="mini-btn"
            title={o.path}
            onClick={() => void relocateMedia(o)}
          >
            Chọn lại file
          </button>
          <button
            className="mini-btn danger"
            onClick={() => {
              setMediaOverlays((prev) => prev.filter((x) => x.id !== o.id));
              setMissingMediaIds((prev) => prev.filter((id) => id !== o.id));
              selectMedia(null);
            }}
          >
            Xóa
          </button>
        </div>
      </div>
    );
  }

  function renderBlurDetail(o: BlurRegion) {
    return (
      <div className="text-detail">
        <div className="text-times">
          <label>
            Từ (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) => patchBlur(o.id, { start: Math.max(0, Number(e.target.value) || 0) })}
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
              onChange={(e) =>
                patchBlur(o.id, { end: Math.max(o.start + 0.1, Number(e.target.value) || 0) })
              }
            />
          </label>
        </div>
        <div className="seg-grid cols-2">
          <button
            className={"seg-btn" + (o.mode === "blur" ? " on" : "")}
            onClick={() => patchBlur(o.id, { mode: "blur" })}
          >
            Blur
          </button>
          <button
            className={"seg-btn" + (o.mode === "pixelate" ? " on" : "")}
            onClick={() => patchBlur(o.id, { mode: "pixelate" })}
          >
            Pixelate
          </button>
        </div>
        <SliderRow
          label="Cường độ mờ"
          valueText={String(Math.round(o.strength))}
          min={2}
          max={40}
          step={1}
          value={o.strength}
          onChange={(v) => patchBlur(o.id, { strength: v })}
        />
        <button
          className="mini-btn danger"
          onClick={() => {
            setBlurRegions((prev) => prev.filter((x) => x.id !== o.id));
            selectBlur(null);
          }}
        >
          Xóa vùng mờ
        </button>
      </div>
    );
  }


  function renderHighlightDetail(o: HighlightRegion) {
    return (
      <div className="text-detail">
        <div className="text-times">
          <label>
            Từ (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) => patchHighlight(o.id, { start: Math.max(0, Number(e.target.value) || 0) })}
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
              onChange={(e) =>
                patchHighlight(o.id, { end: Math.max(o.start + 0.1, Number(e.target.value) || 0) })
              }
            />
          </label>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={o.freezeFrame}
            onChange={(e) => patchHighlight(o.id, { freezeFrame: e.target.checked })}
          />
          <span>Đóng băng hình khi vùng hiện</span>
        </label>
        <p className="hint-text">
          {o.freezeFrame
            ? "Hình dừng tại thời điểm bắt đầu vùng; chữ/chèn vẫn chạy theo timeline."
            : "Video chạy tiếp trong lúc vùng hiện (mặc định)."}
        </p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={o.blurEnabled}
            onChange={(e) => patchHighlight(o.id, { blurEnabled: e.target.checked })}
          />
          <span>Làm mờ nền ngoài vùng</span>
        </label>
        {o.blurEnabled && (
          <SliderRow
            label="Cường độ mờ nền"
            valueText={String(Math.round(o.blurStrength))}
            min={2}
            max={40}
            step={1}
            value={o.blurStrength}
            onChange={(v) => patchHighlight(o.id, { blurStrength: v })}
          />
        )}
        <label className="check-row">
          <input
            type="checkbox"
            checked={o.dimEnabled}
            onChange={(e) => patchHighlight(o.id, { dimEnabled: e.target.checked })}
          />
          <span>Phủ tối nền ngoài vùng (dim)</span>
        </label>
        <div className="text-times">
          {o.dimEnabled && (
            <label>
              Màu nền
              <input
                type="color"
                className="color-input"
                value={o.dimColor}
                onChange={(e) => patchHighlight(o.id, { dimColor: e.target.value })}
              />
            </label>
          )}
          <label>
            Màu viền
            <input
              type="color"
              className="color-input"
              value={o.borderColor}
              onChange={(e) => patchHighlight(o.id, { borderColor: e.target.value })}
            />
          </label>
        </div>
        {o.dimEnabled && (
          <SliderRow
            label="Độ đậm màu nền"
            valueText={`${Math.round(o.dimOpacity * 100)}%`}
            min={0}
            max={0.85}
            step={0.05}
            value={o.dimOpacity}
            onChange={(v) => patchHighlight(o.id, { dimOpacity: v })}
          />
        )}
        <SliderRow
          label="Độ dày viền"
          valueText={o.borderWidth === 0 ? "Không viền" : `${Math.round(o.borderWidth)}px`}
          min={0}
          max={16}
          step={1}
          value={o.borderWidth}
          onChange={(v) => patchHighlight(o.id, { borderWidth: v })}
        />
        <SliderRow
          label="Bo góc vùng"
          valueText={`${Math.round(o.borderRadius)}px`}
          min={0}
          max={24}
          step={1}
          value={o.borderRadius}
          onChange={(v) => patchHighlight(o.id, { borderRadius: v })}
        />
        {(o.w * 1280 < 24 || (o.h * 1280) / Math.max(0.2, sourceAspect) < 24) && (
          <p className="hint-text">Vùng đang rất nhỏ (dưới 24×24px) — khó nhìn rõ nội dung.</p>
        )}
        {o.w * o.h > 0.9 && o.w < 0.999 && (
          <p className="hint-text">Vùng chiếm hơn 90% khung hình — highlight gần như không cần thiết.</p>
        )}
        {o.x <= 0.001 && o.y <= 0.001 && o.w >= 0.999 && o.h >= 0.999 && (
          <p className="hint-text">Vùng bằng toàn màn hình: dim/blur nền không có tác dụng.</p>
        )}
        <div className="seg-grid cols-2">
          <button
            className={"seg-btn" + (o.borderStyle === "solid" ? " on" : "")}
            onClick={() => patchHighlight(o.id, { borderStyle: "solid" })}
          >
            Viền liền
          </button>
          <button
            className={"seg-btn" + (o.borderStyle === "dashed" ? " on" : "")}
            onClick={() => patchHighlight(o.id, { borderStyle: "dashed" })}
          >
            Nét đứt
          </button>
        </div>
        <div className="media-actions">
          <button
            className="mini-btn"
            onClick={() => {
              const copy: HighlightRegion = {
                ...o,
                id: Date.now() + Math.floor(Math.random() * 1000),
                start: o.end,
                end: Math.min(duration > 0 ? duration : o.end + 3, o.end + 3),
              };
              if (copy.end - copy.start < 0.1) return;
              setHighlightRegions((prev) => [...prev, copy].sort((a, b) => a.start - b.start));
              selectHighlight(copy.id);
              seekTo(copy.start);
            }}
          >
            Nhân đôi tiếp nối
          </button>
          <button
            className="mini-btn danger"
            onClick={() => {
              setHighlightRegions((prev) => prev.filter((x) => x.id !== o.id));
              selectHighlight(null);
            }}
          >
            Xóa vùng nổi bật
          </button>
        </div>
      </div>
    );
  }

  function renderSpeedDetail(o: SpeedSegment) {
    return (
      <div className="text-detail">
        <div className="text-times">
          <label>
            Từ (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) =>
                patchSpeedSegment(o.id, { start: Math.max(0, Number(e.target.value) || 0) })
              }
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
              onChange={(e) =>
                patchSpeedSegment(o.id, {
                  end: Math.max(o.start + 0.1, Number(e.target.value) || 0),
                })
              }
            />
          </label>
          <label>
            Tốc độ (×)
            <input
              type="number"
              className="pro-input small"
              min={0.5}
              max={4}
              step={0.05}
              value={o.speed}
              onChange={(e) =>
                patchSpeedSegment(o.id, { speed: clampSpeed(Number(e.target.value) || 1) })
              }
            />
          </label>
        </div>
        <div className="seg-grid cols-4">
          {[0.5, 1.5, 2, 4].map((v) => (
            <button
              key={v}
              className={"seg-btn" + (Math.abs(o.speed - v) < 0.001 ? " on" : "")}
              onClick={() => patchSpeedSegment(o.id, { speed: v })}
            >
              {v}×
            </button>
          ))}
        </div>
        <button
          className="mini-btn danger"
          onClick={() => {
            setSpeedSegments((prev) => prev.filter((x) => x.id !== o.id));
            selectSpeed(null);
          }}
        >
          Xóa đoạn tốc độ
        </button>
      </div>
    );
  }

  return (
    <div className="studio">
      {/* TOP BAR (gọn, thoáng kiểu OpenScreen) */}
      <header className="topbar">
        <div className="tb-left">
          <div className="brand-mark" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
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
          </span>
        </div>

        <div className="tb-center">
          <button
            className={
              "rec-pill" +
              (recording ? " live" : countdownStage !== "idle" ? " counting" : "")
            }
            onClick={toggleRecord}
            disabled={!!busy || countdownStage === "handoff"}
          >
            <span
              className={
                "rec-led" +
                (recording ? " live" : countdownStage !== "idle" ? " counting" : "")
              }
            />
            <span>
              {recording
                ? `Dừng quay · ${fmtClock(recSecs)}`
                : countdown !== null
                ? `Hủy đếm ngược · ${countdown}`
                : countdownStage === "handoff"
                ? "Đang bắt đầu…"
                : "Quay màn hình"}
            </span>
          </button>
        </div>

        <div className="tb-right">
          <div className="tb-group" role="group" aria-label="Lịch sử chỉnh sửa">
            <button
              className="tb-icon-btn"
              title="Hoàn tác (Ctrl+Z)"
              aria-label="Hoàn tác"
              disabled={historyMeta.past === 0}
              onClick={undoEditor}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 7v6h6" />
                <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
              </svg>
            </button>
            <button
              className="tb-icon-btn"
              title="Làm lại (Ctrl+Shift+Z / Ctrl+Y)"
              aria-label="Làm lại"
              disabled={historyMeta.future === 0}
              onClick={redoEditor}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 7v6h-6" />
                <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13" />
              </svg>
            </button>
          </div>

          <div className="tb-sep" />

          <button
            className="tb-btn"
            title="Mở project đã lưu (Ctrl+O)"
            disabled={countdownStage !== "idle"}
            onClick={() => void openProject()}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span className="tb-btn-label">Mở</span>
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
            <span className="tb-btn-label">Lưu</span>
            {projectDirty && <span className="dirty-dot" />}
          </button>

          <button
            className="tb-icon-btn"
            title={`Giao diện: ${
              themePref === "system" ? "theo hệ thống" : themePref === "light" ? "sáng" : "tối"
            } — bấm để chuyển Hệ thống → Sáng → Tối`}
            aria-label="Chuyển giao diện sáng tối"
            onClick={() =>
              setThemePref((v) => (v === "system" ? "light" : v === "light" ? "dark" : "system"))
            }
          >
            {resolvedTheme === "dark" ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            )}
          </button>

          <div className="more-wrap" ref={moreMenuRef}>
            <button
              className={"tb-icon-btn" + (showMoreMenu ? " on" : "")}
              title="Thêm tùy chọn (Gần đây, Nạp video, Thư mục, Hệ thống)"
              aria-label="Menu tùy chọn khác"
              onClick={() => setShowMoreMenu((v) => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="5" cy="12" r="1.3" fill="currentColor" />
                <circle cx="12" cy="12" r="1.3" fill="currentColor" />
                <circle cx="19" cy="12" r="1.3" fill="currentColor" />
              </svg>
              {platform && !platform.ffmpeg && <span className="warn-badge" title="Thiếu FFmpeg" />}
            </button>
            {showMoreMenu && (
              <div className="more-menu" role="menu">
                <button
                  className="menu-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    void saveProject(true);
                  }}
                >
                  <span>Lưu thành file khác…</span>
                  <kbd>Ctrl+Shift+S</kbd>
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    void pickMainVideo();
                  }}
                >
                  <span>Nạp video từ máy…</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    invoke<string>("open_recordings_folder")
                      .then((d) => setStatus({ text: "Thư mục lưu trữ: " + d, tone: "idle" }))
                      .catch((e) => setStatus({ text: String(e), tone: "err" }));
                  }}
                >
                  <span>Mở thư mục bản ghi</span>
                </button>
                <button
                  className="menu-item"
                  disabled={!!busy}
                  onClick={() => {
                    setShowMoreMenu(false);
                    void makeSample();
                  }}
                >
                  <span>Tạo clip kiểm thử 14s</span>
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowShortcuts(true);
                  }}
                >
                  <span>Phím tắt</span>
                  <kbd>?</kbd>
                </button>

                {recentProjects.length > 0 && (
                  <>
                    <div className="menu-sep" />
                    <div className="menu-heading">Project gần đây</div>
                    {recentProjects.slice(0, 6).map((path) => (
                      <button
                        key={path}
                        className="recent-item"
                        title={path}
                        onClick={async () => {
                          setShowMoreMenu(false);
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
                  </>
                )}

                <div className="menu-sep" />
                <div className="menu-sys">
                  <span className="sys-pill">
                    <span className="dot ok" />
                    {backendLabel}
                  </span>
                  {platform && (
                    <span className="sys-pill">
                      <span className={"dot " + (platform.ffmpeg ? "ok" : "warn")} />
                      {platform.ffmpeg ? "FFmpeg sẵn sàng" : "Thiếu FFmpeg"}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            className={"tb-icon-btn" + (!rightCollapsed ? " on" : "")}
            title={rightCollapsed ? "Hiện bảng thuộc tính bên phải" : "Ẩn bảng thuộc tính bên phải"}
            aria-label="Ẩn hiện bảng thuộc tính"
            onClick={() => setRightCollapsed((v) => !v)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2.5" />
              <line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>

          <button
            className="tb-btn primary"
            onClick={exportVideo}
            disabled={!!busy || !videoPath || countdownStage !== "idle"}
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

      {/* WORKSPACE: [LEFT RAIL] [LEFT DRAWER?] [CENTER] [RIGHT INSPECTOR?] */}
      <div className="workspace" style={{ gridTemplateColumns: workspaceCols }}>
        {/* LEFT ICON RAIL */}
        <nav className="left-rail" aria-label="Công cụ chính">
          <div className="rail-top">
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "style" ? " on" : "")}
              title="Phong cách, nền, lề, bo góc và bóng đổ"
              onClick={() => openLeftTab("style")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
                <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
              </svg>
              <span>Style</span>
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "add" ? " on" : "")}
              title="Thêm chữ, ảnh/video chèn, vùng mờ, mốc zoom"
              onClick={() => openLeftTab("add")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <line x1="12" y1="8" x2="12" y2="16" />
                <line x1="8" y1="12" x2="16" y2="12" />
              </svg>
              <span>Thêm</span>
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "objects" ? " on" : "")}
              title="Danh sách đối tượng: Chữ, Ảnh/video, Vùng mờ, Cắt đoạn, Tốc độ"
              onClick={() => openLeftTab("objects")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="12 2 2 7 12 12 22 7 12 2" />
                <polyline points="2 17 12 22 22 17" />
                <polyline points="2 12 12 17 22 12" />
              </svg>
              <span>Lớp</span>
              {totalObjects > 0 && <span className="rail-badge">{totalObjects}</span>}
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "record" ? " on" : "")}
              title="Chọn màn hình, vùng quay (ROI) và phím tắt trên video"
              onClick={() => openLeftTab("record")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="20" height="14" rx="2.5" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
              <span>Quay</span>
            </button>
          </div>

          <div className="rail-bottom">
            <button
              className="rail-util-btn"
              title="Bảng phím tắt (?)"
              aria-label="Phím tắt"
              onClick={() => setShowShortcuts(true)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            </button>
            <button
              className="rail-util-btn"
              title={leftCollapsed ? "Mở bảng bên trái" : "Thu gọn bảng bên trái"}
              aria-label="Thu gọn mở rộng sidebar trái"
              onClick={() => setLeftCollapsed((v) => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {leftCollapsed ? (
                  <polyline points="9 18 15 12 9 6" />
                ) : (
                  <polyline points="15 18 9 12 15 6" />
                )}
              </svg>
            </button>
          </div>
        </nav>

        {/* LEFT DRAWER */}
        {!leftCollapsed && (
          <>
            <aside className="left-drawer">
              <div className="panel-head">
                <span className="panel-head-title">
                  {leftTab === "style"
                    ? "Phong cách & Nền"
                    : leftTab === "add"
                    ? "Thêm vào video"
                    : leftTab === "objects"
                    ? "Đối tượng & Biên tập"
                    : "Màn hình & Quay"}
                </span>
                <button
                  className="panel-close-btn"
                  title="Thu gọn bảng trái"
                  aria-label="Thu gọn"
                  onClick={() => setLeftCollapsed(true)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </button>
              </div>

              <div className="panel-scroll">
                {leftTab === "style" && (
                  <>
                    <div className="panel-section">
                      <div className="insp-title">Phong cách một chạm</div>
                      <div className="look-grid">
                        {LOOK_PRESETS.map((preset) => {
                          const active =
                            !bgImagePath &&
                            !bgPresetId &&
                            bg === preset.bg &&
                            paddingPct === preset.paddingPct &&
                            borderRadius === preset.borderRadius &&
                            zoom === preset.zoom &&
                            cursorStyle === preset.cursorStyle &&
                            cursorSize === preset.cursorSize &&
                            highlightColor === preset.highlightColor;
                          return (
                            <button
                              key={preset.name}
                              className={"look-swatch" + (active ? " on" : "")}
                              style={{ background: preset.bg }}
                              title={`${preset.name} — áp ngay nền, lề, bo góc, zoom và con trỏ`}
                              onClick={() => applyLookPreset(preset)}
                            >
                              <span>{preset.name}</span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="hint-text">Một chạm áp nền, lề, bo góc, zoom và con trỏ. Ctrl+Z hoàn tác.</p>
                    </div>

                    <div className="panel-section">
                      <div className="ctrl-head">
                        <span className="insp-title inline">Nền khung</span>
                        <span className="ctrl-val truncate">{activeBgLabel}</span>
                      </div>
                      <div className="bg-group-label">Dải màu</div>
                      <div className="woven-grid">
                        {WOVEN_BG_PRESETS.map((preset) => {
                          const on = !bgImagePath && bgPresetId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              title={`Dải màu: ${preset.name}`}
                              className={"woven-swatch" + (on ? " on" : "")}
                              onClick={() => {
                                setBgPresetId(preset.id);
                                setBgImagePath("");
                              }}
                            >
                              <img src={preset.src} alt={preset.name} className="woven-thumb" />
                              <span className="woven-name">{preset.name}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="bg-group-label">Gradient & Màu đơn</div>
                      <div className="swatch-grid">
                        {BG_PRESETS.map((preset) => (
                          <button
                            key={preset.name}
                            title={preset.name}
                            className={"swatch" + (!bgImagePath && !bgPresetId && bg === preset.css ? " on" : "")}
                            style={{ background: preset.css }}
                            onClick={() => {
                              setBg(preset.css);
                              setBgPresetId("");
                              setBgImagePath("");
                            }}
                          />
                        ))}
                      </div>
                      <div className="media-actions">
                        <label className="color-chip-btn" title="Chọn màu nền đơn sắc tự chọn">
                          <input
                            type="color"
                            className="color-input"
                            value={/^#[0-9a-f]{6}$/i.test(bg) ? bg : "#1e1b4b"}
                            onChange={(e) => {
                              setBg(e.target.value);
                              setBgPresetId("");
                              setBgImagePath("");
                            }}
                          />
                          <span>Màu riêng</span>
                        </label>
                        <button
                          className="mini-btn"
                          title="Chọn ảnh nền từ máy (phủ kín khung, khớp bản xuất)"
                          onClick={async () => {
                            try {
                              const picked = await openDialog({
                                title: "Chọn ảnh nền",
                                multiple: false,
                                filters: [{ name: "Ảnh", extensions: MEDIA_IMAGE_EXTS }],
                              });
                              if (picked && !Array.isArray(picked)) {
                                setBgImagePath(picked);
                                setBgPresetId("");
                              }
                            } catch (e) {
                              setStatus({ text: "Không chọn được ảnh nền: " + String(e), tone: "err" });
                            }
                          }}
                        >
                          Ảnh nền…
                        </button>
                        {bgImagePath && (
                          <button className="mini-btn" onClick={() => setBgImagePath("")}>
                            Bỏ ảnh
                          </button>
                        )}
                      </div>
                      {bgImagePath && <p className="hint-text">Đang dùng: {baseName(bgImagePath)}</p>}
                    </div>

                    <div className="panel-section">
                      <div className="insp-title">Khung & Bóng đổ</div>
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
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={shadowEnabled}
                          onChange={(e) => setShadowEnabled(e.target.checked)}
                        />
                        <span>Bóng đổ khung màn hình</span>
                      </label>
                      {shadowEnabled && (
                        <SliderRow
                          label="Cường độ bóng"
                          valueText={`${Math.round(shadowStrength * 100)}%`}
                          min={0}
                          max={1}
                          step={0.02}
                          value={shadowStrength}
                          onChange={setShadowStrength}
                        />
                      )}
                    </div>
                  </>
                )}

                {leftTab === "add" && (
                  <div className="panel-section">
                    <div className="insp-title">Chèn tại {fmtTimecode(time)}</div>
                    <div className="add-stack">
                      <button
                        className="add-card"
                        disabled={!videoUrl}
                        onClick={addTextOverlay}
                      >
                        <div className="add-card-icon text-ic">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="4 7 4 4 20 4 20 7" />
                            <line x1="9" y1="20" x2="15" y2="20" />
                            <line x1="12" y1="4" x2="12" y2="20" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Thêm chữ</b>
                          <span>Tiêu đề, chú thích theo thời điểm</span>
                        </div>
                        <kbd>T</kbd>
                      </button>

                      <button
                        className="add-card"
                        disabled={!videoUrl}
                        onClick={() => void addMediaOverlay()}
                      >
                        <div className="add-card-icon media-ic">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="2.5" />
                            <circle cx="8.5" cy="8.5" r="1.5" />
                            <polyline points="21 15 16 10 5 21" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Chèn ảnh / video</b>
                          <span>Logo, minh họa, clip phụ (MP4/MOV)</span>
                        </div>
                      </button>

                      <button
                        className="add-card"
                        disabled={!videoUrl}
                        onClick={addBlurRegion}
                      >
                        <div className="add-card-icon blur-ic">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="3" strokeDasharray="3 3" />
                            <circle cx="12" cy="12" r="3" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Thêm vùng mờ</b>
                          <span>Che mật khẩu & dữ liệu nhạy cảm</span>
                        </div>
                      </button>

                      <button
                        className="add-card"
                        disabled={!videoUrl}
                        onClick={startDrawingHighlight}
                      >
                        <div className="add-card-icon highlight-ic">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 9V5a1 1 0 0 1 1-1h4" />
                            <path d="M15 4h4a1 1 0 0 1 1 1v4" />
                            <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
                            <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
                            <rect x="9" y="9" width="6" height="6" rx="1" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Thêm vùng nổi bật</b>
                          <span>Khoanh vùng hiện rõ, nền ngoài mờ/tối</span>
                        </div>
                      </button>

                      <button
                        className="add-card"
                        disabled={!videoUrl || duration <= 0}
                        onClick={addZoomPoint}
                      >
                        <div className="add-card-icon zoom-ic">
                          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="11" cy="11" r="7" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                            <line x1="11" y1="8" x2="11" y2="14" />
                            <line x1="8" y1="11" x2="14" y2="11" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Thêm mốc zoom</b>
                          <span>Tạo điểm nhấn camera tại playhead</span>
                        </div>
                      </button>
                    </div>
                    {!videoUrl ? (
                      <p className="hint-text">Quay màn hình hoặc nạp video trước để thêm đối tượng.</p>
                    ) : (
                      <p className="hint-text">
                        Mẹo: kéo-thả ảnh, video hoặc file .ssrproj trực tiếp vào cửa sổ để chèn nhanh.
                      </p>
                    )}
                  </div>
                )}

                {leftTab === "objects" && (
                  <>
                    {/* Nhóm Chữ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, text: !g.text }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.text ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Chữ</span>
                          <span className="obj-count">{textOverlays.length}</span>
                        </button>
                        <button
                          className="mini-btn"
                          disabled={!videoUrl}
                          title="Thêm chữ tại vị trí phát (T)"
                          onClick={addTextOverlay}
                        >
                          + Chữ
                        </button>
                      </div>
                      {objGroups.text && (
                        <div className="obj-group-body">
                          {textOverlays.length === 0 ? (
                            <p className="hint-text">Chưa có chữ. Bấm "+ Chữ" hoặc phím T.</p>
                          ) : (
                            [...textOverlays]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => {
                                const expanded = selectedTextId === o.id;
                                return (
                                  <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                                    <button
                                      className="text-row"
                                      title={expanded ? "Bấm để thu gọn" : "Bấm để sửa đoạn chữ này"}
                                      onClick={() => {
                                        if (expanded) selectText(null);
                                        else {
                                          selectText(o.id);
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
                                      <svg className={"text-row-chev" + (expanded ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="6 9 12 15 18 9" />
                                      </svg>
                                    </button>
                                    {expanded && renderTextDetail(o)}
                                  </div>
                                );
                              })
                          )}
                        </div>
                      )}
                    </div>

                    {/* Nhóm Ảnh/video */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, media: !g.media }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.media ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Ảnh / video</span>
                          <span className="obj-count">{mediaOverlays.length}</span>
                        </button>
                        <button
                          className="mini-btn"
                          disabled={!videoUrl}
                          title="Chèn ảnh hoặc video phụ"
                          onClick={() => void addMediaOverlay()}
                        >
                          + Chèn
                        </button>
                      </div>
                      {objGroups.media && (
                        <div className="obj-group-body">
                          {missingMediaIds.length > 0 && (
                            <p className="hint-text media-missing-note">
                              {missingMediaIds.length} file thiếu — mở mục và bấm "Chọn lại file".
                            </p>
                          )}
                          {mediaOverlays.length === 0 ? (
                            <p className="hint-text">Chưa có ảnh/video chèn.</p>
                          ) : (
                            mediaOverlays
                              .map((o, layerIdx) => ({ o, layerIdx }))
                              .sort((a, b) => a.o.start - b.o.start || a.layerIdx - b.layerIdx)
                              .map(({ o, layerIdx }) => {
                                const expanded = selectedMediaId === o.id;
                                const missing = missingMediaIds.includes(o.id);
                                return (
                                  <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                                    <button
                                      className="text-row"
                                      title={expanded ? "Bấm để thu gọn" : "Bấm để sửa mục chèn này"}
                                      onClick={() => {
                                        if (expanded) selectMedia(null);
                                        else {
                                          selectMedia(o.id);
                                          seekTo(o.start);
                                        }
                                      }}
                                    >
                                      <span className="media-row-kind">
                                        {o.kind === "video" ? "VIDEO" : "ẢNH"}
                                      </span>
                                      <span className="text-row-pill media-row-name">
                                        {o.name}
                                        {missing ? " · thiếu file" : ""}
                                      </span>
                                      <span className="text-row-time">
                                        {fmtTimecode(o.start)}–{fmtTimecode(o.end)}
                                      </span>
                                      <svg className={"text-row-chev" + (expanded ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="6 9 12 15 18 9" />
                                      </svg>
                                    </button>
                                    {expanded && renderMediaDetail(o, layerIdx)}
                                  </div>
                                );
                              })
                          )}
                        </div>
                      )}
                    </div>

                    {/* Nhóm Vùng mờ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, blur: !g.blur }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.blur ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Vùng mờ</span>
                          <span className="obj-count">{blurRegions.length}</span>
                        </button>
                        <button
                          className="mini-btn"
                          disabled={!videoUrl}
                          title="Thêm vùng mờ dữ liệu nhạy cảm"
                          onClick={addBlurRegion}
                        >
                          + Mờ
                        </button>
                      </div>
                      {objGroups.blur && (
                        <div className="obj-group-body">
                          {blurRegions.length === 0 ? (
                            <p className="hint-text">Chưa có vùng mờ.</p>
                          ) : (
                            [...blurRegions]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => {
                                const expanded = selectedBlurId === o.id;
                                return (
                                  <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                                    <button
                                      className="text-row"
                                      onClick={() => {
                                        if (expanded) selectBlur(null);
                                        else {
                                          selectBlur(o.id);
                                          seekTo(o.start);
                                        }
                                      }}
                                    >
                                      <span className="text-row-pill">
                                        {o.mode === "pixelate" ? "Pixelate" : "Blur"} · {Math.round(o.strength)}
                                      </span>
                                      <span className="text-row-time">
                                        {fmtTimecode(o.start)}–{fmtTimecode(o.end)}
                                      </span>
                                      <svg className={"text-row-chev" + (expanded ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="6 9 12 15 18 9" />
                                      </svg>
                                    </button>
                                    {expanded && renderBlurDetail(o)}
                                  </div>
                                );
                              })
                          )}
                        </div>
                      )}
                    </div>


                    {/* Nhóm Vùng nổi bật */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, highlight: !g.highlight }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.highlight ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Vùng nổi bật</span>
                          <span className="obj-count">{highlightRegions.length}</span>
                        </button>
                        <button
                          className="mini-btn"
                          disabled={!videoUrl}
                          title="Khoanh vùng nổi bật trên khung hình"
                          onClick={startDrawingHighlight}
                        >
                          + Nổi bật
                        </button>
                      </div>
                      {objGroups.highlight && (
                        <div className="obj-group-body">
                          {highlightRegions.length === 0 ? (
                            <p className="hint-text">Chưa có vùng nổi bật.</p>
                          ) : (
                            [...highlightRegions]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => {
                                const expanded = selectedHighlightId === o.id;
                                return (
                                  <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                                    <button
                                      className="text-row"
                                      onClick={() => {
                                        if (expanded) selectHighlight(null);
                                        else {
                                          selectHighlight(o.id);
                                          seekTo(o.start);
                                        }
                                      }}
                                    >
                                      <span
                                        className="text-row-pill"
                                        style={{ border: `2px ${o.borderStyle} ${o.borderColor}` }}
                                      >
                                        {o.freezeFrame ? "Đóng băng" : "Chạy tiếp"}
                                        {o.blurEnabled ? " · mờ nền" : ""}
                                      </span>
                                      <span className="text-row-time">
                                        {fmtTimecode(o.start)}–{fmtTimecode(o.end)}
                                      </span>
                                      <svg className={"text-row-chev" + (expanded ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="6 9 12 15 18 9" />
                                      </svg>
                                    </button>
                                    {expanded && renderHighlightDetail(o)}
                                  </div>
                                );
                              })
                          )}
                        </div>
                      )}
                    </div>

                    {/* Nhóm Đoạn cắt (ripple) */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, cut: !g.cut }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.cut ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Đoạn cắt (ripple)</span>
                          <span className="obj-count">{cutRanges.length}</span>
                        </button>
                      </div>
                      {objGroups.cut && (
                        <div className="obj-group-body">
                          <div className="media-actions">
                            <button
                              className="mini-btn"
                              disabled={!videoUrl || duration <= 0}
                              onClick={splitAtPlayhead}
                            >
                              Tách ({fmtTimecode(time)})
                            </button>
                            <button
                              className="mini-btn danger"
                              disabled={!selRange}
                              onClick={deleteSelectedSegment}
                            >
                              Xóa đoạn chọn
                            </button>
                          </div>
                          {selRange && (
                            <p className="hint-text">
                              Đang chọn {fmtTimecode(selRange.start)}–{fmtTimecode(selRange.end)} (
                              {(selRange.end - selRange.start).toFixed(1)}s)
                            </p>
                          )}
                          {cutRanges.length === 0 ? (
                            <p className="hint-text">
                              Dùng I/O, Shift+kéo hoặc bấm đoạn ở lane Cắt rồi xóa ripple.
                            </p>
                          ) : (
                            [...cutRanges]
                              .sort((a, b) => a.start - b.start)
                              .map((c) => (
                                <div key={c.id} className="text-card">
                                  <div className="text-row static">
                                    <span className="text-row-pill">
                                      Đã xóa {fmtTimecode(c.start)}–{fmtTimecode(c.end)}
                                    </span>
                                    <span className="text-row-time">
                                      {(c.end - c.start).toFixed(1)}s
                                    </span>
                                    <button
                                      className="mini-btn"
                                      title="Khôi phục đoạn này"
                                      onClick={() =>
                                        setCutRanges((prev) => prev.filter((x) => x.id !== c.id))
                                      }
                                    >
                                      Khôi phục
                                    </button>
                                  </div>
                                </div>
                              ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Nhóm Tốc độ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, speed: !g.speed }))}
                        >
                          <svg className={"text-row-chev" + (objGroups.speed ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                          <span>Tốc độ</span>
                          <span className="obj-count">
                            {speedSegments.length > 0 ? speedSegments.length : `${globalSpeed}×`}
                          </span>
                        </button>
                      </div>
                      {objGroups.speed && (
                        <div className="obj-group-body">
                          <SliderRow
                            label="Tốc độ toàn cục"
                            valueText={`${globalSpeed}×`}
                            min={0.5}
                            max={4}
                            step={0.05}
                            value={globalSpeed}
                            onChange={(v) => setGlobalSpeed(clampSpeed(Math.round(v * 100) / 100))}
                          />
                          <div className="seg-grid cols-3" style={{ marginTop: 6 }}>
                            {SPEED_PRESETS.map((v) => (
                              <button
                                key={v}
                                className={"seg-btn" + (Math.abs(globalSpeed - v) < 0.001 ? " on" : "")}
                                onClick={() => setGlobalSpeed(v)}
                              >
                                {v}×
                              </button>
                            ))}
                            <label className="speed-custom">
                              <input
                                type="number"
                                className="pro-input small"
                                min={0.5}
                                max={4}
                                step={0.05}
                                value={globalSpeed}
                                title="Tốc độ toàn cục tùy chỉnh (0.5–4×)"
                                onChange={(e) => setGlobalSpeed(clampSpeed(Number(e.target.value) || 1))}
                              />
                              ×
                            </label>
                          </div>
                          {selRange ? (
                            <div className="ctrl-row" style={{ marginTop: 10 }}>
                              <div className="ctrl-head">
                                <span>Đặt tốc độ đoạn chọn</span>
                                <span className="ctrl-val">
                                  {fmtTimecode(selRange.start)}–{fmtTimecode(selRange.end)}
                                </span>
                              </div>
                              <div className="seg-grid cols-4">
                                {[0.5, 1.5, 2, 4].map((v) => (
                                  <button
                                    key={v}
                                    className="seg-btn"
                                    onClick={() => applySpeedToSelection(v)}
                                  >
                                    {v}×
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <p className="hint-text">
                              Chọn đoạn (I/O, Shift+kéo hoặc lane Cắt) để đặt tốc độ riêng.
                            </p>
                          )}
                          {[...speedSegments]
                            .sort((a, b) => a.start - b.start)
                            .map((o) => {
                              const expanded = selectedSpeedId === o.id;
                              return (
                                <div key={o.id} className={"text-card" + (expanded ? " on" : "")}>
                                  <button
                                    className="text-row"
                                    title={expanded ? "Bấm để thu gọn" : "Bấm để sửa đoạn tốc độ này"}
                                    onClick={() => {
                                      if (expanded) selectSpeed(null);
                                      else {
                                        selectSpeed(o.id);
                                        setSelRange({ start: o.start, end: o.end });
                                        seekTo(o.start);
                                      }
                                    }}
                                  >
                                    <span className="text-row-pill">{o.speed}×</span>
                                    <span className="text-row-time">
                                      {fmtTimecode(o.start)}–{fmtTimecode(o.end)}
                                    </span>
                                    <svg className={"text-row-chev" + (expanded ? " open" : "")} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <polyline points="6 9 12 15 18 9" />
                                    </svg>
                                  </button>
                                  {expanded && renderSpeedDetail(o)}
                                </div>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {leftTab === "record" && (
                  <>
                    <div className="panel-section">
                      <div className="insp-title">Zoom theo chuột</div>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={mouseZoomEnabled}
                          disabled={recording || countdownStage !== "idle"}
                          onChange={(e) => setMouseZoomEnabled(e.target.checked)}
                        />
                        <span>Zoom theo chuột / click</span>
                      </label>
                      <p className="hint-text">
                        {mouseZoomEnabled
                          ? "Camera tự phóng to và lia theo từng cú click như hiện tại."
                          : "Tắt: chỉ quay màn hình bình thường, không zoom theo chuột."}
                      </p>
                    </div>

                    <div className="panel-section">
                      <div className="insp-title">Đếm ngược trước khi quay</div>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={countdownEnabled}
                          disabled={recording || countdownStage !== "idle"}
                          onChange={(e) => setCountdownEnabled(e.target.checked)}
                        />
                        <span>Đếm ngược 3-2-1</span>
                      </label>
                      <p className="hint-text">
                        Hiện đếm ngược 3-2-1 rồi ẩn hoàn toàn trước khi bắt đầu ghi để không dính vào
                        video. Nhấn Esc để hủy.
                      </p>
                    </div>

                    <div className="panel-section">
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
                          disabled={recording || countdownStage !== "idle" || monitors.length === 0}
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
                          disabled={recording || countdownStage !== "idle"}
                          onChange={(e) => setRoiEnabled(e.target.checked)}
                        />
                        <span>Chỉ quay vùng khoanh (ROI)</span>
                      </label>
                      {roiEnabled && (
                        <>
                          <button
                            className="roi-overlay-btn"
                            disabled={recording || countdownStage !== "idle"}
                            onClick={async () => {
                              try {
                                await invoke("open_roi_overlay", {
                                  monitorIndex: monitors.length ? monitorIndex : 0,
                                  roi,
                                });
                              } catch (e) {
                                setStatus({
                                  text: "Không mở được cửa sổ khoanh vùng: " + String(e),
                                  tone: "err",
                                });
                              }
                            }}
                          >
                            Khoanh vùng trên màn hình
                          </button>
                          <p className="hint-text">
                            Kéo chuột trực tiếp trên màn hình thật, Enter xác nhận, Esc hủy.
                          </p>
                          <div className="roi-presets">
                            <button
                              className="mini-btn"
                              onClick={() => setRoi({ x: 0, y: 0, width: 1, height: 1 })}
                            >
                              Toàn màn
                            </button>
                            <button
                              className="mini-btn"
                              onClick={() => setRoi({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 })}
                            >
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

                    <div className="panel-section">
                      <div className="insp-title">Phím tắt trên video</div>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={keystrokesEnabled}
                          onChange={(e) => setKeystrokesEnabled(e.target.checked)}
                        />
                        <span>Ghi + hiện tổ hợp phím tắt (Ctrl/Alt)</span>
                      </label>
                      <p className="hint-text">
                        Chỉ ghi tổ hợp có Ctrl/Alt khi quay (Windows), không ghi phím gõ thường.
                        {keyEventCount > 0 ? ` Bản ghi này có ${keyEventCount} tổ hợp.` : ""}
                      </p>
                      {keystrokesEnabled && (
                        <div style={{ marginTop: 10 }}>
                          <SliderRow
                            label="Cỡ keycap"
                            valueText={`${Math.round(keystrokeSize)}px`}
                            min={18}
                            max={56}
                            step={2}
                            value={keystrokeSize}
                            onChange={setKeystrokeSize}
                          />
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </aside>
            <div
              className="split-divider vertical"
              title="Kéo để chỉnh bề ngang bảng trái · Nhấn đúp để về mặc định"
              {...dividerHandlers("left")}
            />
          </>
        )}

        {/* CENTER COLUMN: STAGE + COMPACT TRANSPORT + TIMELINE */}
        <section className="editor-col">
          <div
            className="canvas-area"
            onPointerDown={(e) => {
              const target = e.target as HTMLElement;
              if (
                !target.closest(".text-overlay") &&
                !target.closest(".media-overlay") &&
                !target.closest(".blur-region") &&
                !target.closest(".highlight-region")
              ) {
                clearObjectSelection();
              }
            }}
          >
            <div className="canvas-inner">
              <div
                className="stage"
                style={{
                  background: stageBgCss,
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
                      boxShadow: shadowEnabled
                        ? `0 18px 48px rgba(0,0,0,${(shadowStrength * 0.9).toFixed(2)})`
                        : "none",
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
                        {(() => {
                          // Hợp nhất mask mọi vùng đang hiện: nền ngoài MỌI vùng chỉ
                          // dim/blur 1 lần (mạnh nhất), không cộng dồn — khớp export.
                          const active = highlightRegions.filter(
                            (o) => time >= o.start && time <= o.end
                          );
                          if (active.length === 0) return null;
                          let dim: { color: string; opacity: number } | null = null;
                          let blurPx = 0;
                          for (const o of active) {
                            const fade = highlightFadeAlpha(o, time);
                            const full = o.x <= 0.001 && o.y <= 0.001 && o.w >= 0.999 && o.h >= 0.999;
                            if (full) continue;
                            if (o.dimEnabled) {
                              const eff = o.dimOpacity * fade;
                              if (eff > 0.001 && (!dim || eff > dim.opacity)) {
                                dim = { color: o.dimColor, opacity: eff };
                              }
                            }
                            if (o.blurEnabled) {
                              blurPx = Math.max(blurPx, (o.blurStrength * fade) / 1.6);
                            }
                          }
                          if (!dim && blurPx < 0.5) return null;
                          const xs = [0, 1, ...active.flatMap((o) => [o.x, o.x + o.w])]
                            .map((v) => Math.min(1, Math.max(0, v)))
                            .sort((a, b) => a - b)
                            .filter((v, i, arr) => i === 0 || v - arr[i - 1] > 1e-6);
                          const ys = [0, 1, ...active.flatMap((o) => [o.y, o.y + o.h])]
                            .map((v) => Math.min(1, Math.max(0, v)))
                            .sort((a, b) => a - b)
                            .filter((v, i, arr) => i === 0 || v - arr[i - 1] > 1e-6);
                          const cells: { x: number; y: number; w: number; h: number }[] = [];
                          for (let yi = 0; yi + 1 < ys.length; yi += 1) {
                            for (let xi = 0; xi + 1 < xs.length; xi += 1) {
                              const cx = (xs[xi] + xs[xi + 1]) / 2;
                              const cy = (ys[yi] + ys[yi + 1]) / 2;
                              const inside = active.some(
                                (o) => cx >= o.x && cx < o.x + o.w && cy >= o.y && cy < o.y + o.h
                              );
                              if (!inside) {
                                cells.push({
                                  x: xs[xi],
                                  y: ys[yi],
                                  w: xs[xi + 1] - xs[xi],
                                  h: ys[yi + 1] - ys[yi],
                                });
                              }
                            }
                          }
                          const stripStyle = {
                            background: dim ? hexToRgba(dim.color, dim.opacity) : "transparent",
                            backdropFilter: blurPx >= 0.5 ? `blur(${blurPx.toFixed(1)}px)` : undefined,
                            WebkitBackdropFilter:
                              blurPx >= 0.5 ? `blur(${blurPx.toFixed(1)}px)` : undefined,
                          } as const;
                          return (
                            <div className="highlight-layer">
                              {cells.map((c, i) => (
                                <div
                                  key={i}
                                  className="highlight-strip"
                                  style={{
                                    ...stripStyle,
                                    left: `${c.x * 100}%`,
                                    top: `${c.y * 100}%`,
                                    width: `${c.w * 100}%`,
                                    height: `${c.h * 100}%`,
                                  }}
                                />
                              ))}
                            </div>
                          );
                        })()}
                        {highlightRegions
                          .filter(
                            (o) => (time >= o.start && time <= o.end) || selectedHighlightId === o.id
                          )
                          .map((o) => {
                            const active = time >= o.start && time <= o.end;
                            const fade = active ? highlightFadeAlpha(o, time) : 1;
                            return (
                              <div key={o.id} className="highlight-layer">
                                <div
                                  className={
                                    "highlight-region" + (selectedHighlightId === o.id ? " selected" : "")
                                  }
                                  title="Vùng nổi bật — kéo để di chuyển, kéo góc để đổi cỡ"
                                  style={{
                                    left: `${o.x * 100}%`,
                                    top: `${o.y * 100}%`,
                                    width: `${o.w * 100}%`,
                                    height: `${o.h * 100}%`,
                                    border:
                                      o.borderWidth > 0
                                        ? `${(o.borderWidth / 12.8).toFixed(3)}cqw ${o.borderStyle} ${hexToRgba(o.borderColor, fade)}`
                                        : undefined,
                                    borderRadius: `${(o.borderRadius / 12.8).toFixed(3)}cqw`,
                                  }}
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    selectHighlight(o.id);
                                    const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                                    highlightDragRef.current = {
                                      id: o.id,
                                      mode: "move",
                                      startX: e.clientX,
                                      startY: e.clientY,
                                      orig: o,
                                      rect: screenEl.getBoundingClientRect(),
                                    };
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                  }}
                                  onPointerMove={(e) => {
                                    const d = highlightDragRef.current;
                                    if (!d || d.id !== o.id) return;
                                    const dx = (e.clientX - d.startX) / Math.max(1, d.rect.width) / scale;
                                    const dy = (e.clientY - d.startY) / Math.max(1, d.rect.height) / scale;
                                    if (d.mode === "resize") {
                                      patchHighlight(o.id, {
                                        w: clampNum(d.orig.w + dx, 0.03, 1 - d.orig.x),
                                        h: clampNum(d.orig.h + dy, 0.03, 1 - d.orig.y),
                                      });
                                    } else {
                                      patchHighlight(o.id, {
                                        x: clampNum(d.orig.x + dx, 0, 1 - d.orig.w),
                                        y: clampNum(d.orig.y + dy, 0, 1 - d.orig.h),
                                      });
                                    }
                                  }}
                                  onPointerUp={() => {
                                    highlightDragRef.current = null;
                                  }}
                                  onPointerCancel={() => {
                                    highlightDragRef.current = null;
                                  }}
                                >
                                  {selectedHighlightId === o.id && (
                                    <div
                                      className="media-resize-handle"
                                      title="Kéo để đổi cỡ vùng nổi bật"
                                      onPointerDown={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                                        highlightDragRef.current = {
                                          id: o.id,
                                          mode: "resize",
                                          startX: e.clientX,
                                          startY: e.clientY,
                                          orig: o,
                                          rect: screenEl.getBoundingClientRect(),
                                        };
                                        e.currentTarget.parentElement!.setPointerCapture(e.pointerId);
                                      }}
                                    />
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        {drawingHighlight && (
                          <div
                            className="highlight-draw-overlay"
                            title="Kéo chuột để khoanh vùng nổi bật"
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const fx = (e.clientX - rect.left) / Math.max(1, rect.width);
                              const fy = (e.clientY - rect.top) / Math.max(1, rect.height);
                              const sx = clampNum(cxEff + (fx - 0.5) / scale, 0, 1);
                              const sy = clampNum(cyEff + (fy - 0.5) / scale, 0, 1);
                              highlightDrawRef.current = { x: sx, y: sy };
                              setHighlightDraft({ x: sx, y: sy, w: 0, h: 0 });
                              e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                              const a = highlightDrawRef.current;
                              if (!a) return;
                              const rect = e.currentTarget.getBoundingClientRect();
                              const fx = (e.clientX - rect.left) / Math.max(1, rect.width);
                              const fy = (e.clientY - rect.top) / Math.max(1, rect.height);
                              const sx = clampNum(cxEff + (fx - 0.5) / scale, 0, 1);
                              const sy = clampNum(cyEff + (fy - 0.5) / scale, 0, 1);
                              setHighlightDraft({
                                x: Math.min(a.x, sx),
                                y: Math.min(a.y, sy),
                                w: Math.abs(sx - a.x),
                                h: Math.abs(sy - a.y),
                              });
                            }}
                            onPointerUp={() => {
                              const draft = highlightDraft;
                              highlightDrawRef.current = null;
                              setDrawingHighlight(false);
                              setHighlightDraft(null);
                              if (draft && draft.w >= 0.03 && draft.h >= 0.03) {
                                addHighlightRegion(draft);
                              } else {
                                setStatus({
                                  text: "Khoanh vùng quá nhỏ — đã hủy. Bấm Thêm vùng nổi bật rồi kéo rộng hơn.",
                                  tone: "err",
                                });
                              }
                            }}
                            onPointerCancel={() => {
                              highlightDrawRef.current = null;
                              setDrawingHighlight(false);
                              setHighlightDraft(null);
                            }}
                          >
                            {highlightDraft && (
                              <div
                                className="highlight-draft"
                                style={{
                                  left: `${highlightDraft.x * 100}%`,
                                  top: `${highlightDraft.y * 100}%`,
                                  width: `${highlightDraft.w * 100}%`,
                                  height: `${highlightDraft.h * 100}%`,
                                }}
                              />
                            )}
                          </div>
                        )}
                        {blurRegions
                          .filter((o) => (time >= o.start && time <= o.end) || selectedBlurId === o.id)
                          .map((o) => (
                            <div
                              key={o.id}
                              className={"blur-region" + (selectedBlurId === o.id ? " selected" : "")}
                              title="Vùng mờ dữ liệu nhạy cảm — kéo để di chuyển, kéo góc để đổi cỡ"
                              style={{
                                left: `${o.x * 100}%`,
                                top: `${o.y * 100}%`,
                                width: `${o.w * 100}%`,
                                height: `${o.h * 100}%`,
                                backdropFilter: `blur(${Math.max(2, o.strength / 1.6)}px)`,
                                WebkitBackdropFilter: `blur(${Math.max(2, o.strength / 1.6)}px)`,
                              }}
                              onPointerDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                selectBlur(o.id);
                                const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                                blurDragRef.current = {
                                  id: o.id,
                                  mode: "move",
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  orig: o,
                                  rect: screenEl.getBoundingClientRect(),
                                };
                                e.currentTarget.setPointerCapture(e.pointerId);
                              }}
                              onPointerMove={(e) => {
                                const d = blurDragRef.current;
                                if (!d || d.id !== o.id) return;
                                const dx = (e.clientX - d.startX) / Math.max(1, d.rect.width) / scale;
                                const dy = (e.clientY - d.startY) / Math.max(1, d.rect.height) / scale;
                                if (d.mode === "resize") {
                                  patchBlur(o.id, {
                                    w: clampNum(d.orig.w + dx, 0.02, 1 - d.orig.x),
                                    h: clampNum(d.orig.h + dy, 0.02, 1 - d.orig.y),
                                  });
                                } else {
                                  patchBlur(o.id, {
                                    x: clampNum(d.orig.x + dx, 0, 1 - d.orig.w),
                                    y: clampNum(d.orig.y + dy, 0, 1 - d.orig.h),
                                  });
                                }
                              }}
                              onPointerUp={() => {
                                blurDragRef.current = null;
                              }}
                              onPointerCancel={() => {
                                blurDragRef.current = null;
                              }}
                            >
                              {selectedBlurId === o.id && (
                                <div
                                  className="media-resize-handle"
                                  title="Kéo để đổi cỡ vùng mờ"
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                                    blurDragRef.current = {
                                      id: o.id,
                                      mode: "resize",
                                      startX: e.clientX,
                                      startY: e.clientY,
                                      orig: o,
                                      rect: screenEl.getBoundingClientRect(),
                                    };
                                    e.currentTarget.parentElement!.setPointerCapture(e.pointerId);
                                  }}
                                />
                              )}
                            </div>
                          ))}
                        {sortedEvents.length > 0 && cursorVisible && (
                          <div
                            className="cursor"
                            style={{
                              left: `${cur.x * 100}%`,
                              top: `${cur.y * 100}%`,
                              transform: `translate(-12.5%, -7.8125%) scale(${(pressScale * cursorSize) / scale})`,
                              transformOrigin: "12.5% 7.8125%",
                              opacity: cursorIdle ? 0 : 1,
                            }}
                          >
                            <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
                              {cursorStyle === "dot" ? (
                                <circle
                                  cx="10"
                                  cy="10"
                                  r="6.5"
                                  fill={cursorStyleDef.fill}
                                  stroke={cursorStyleDef.stroke}
                                  strokeWidth="2.35"
                                />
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
                            <p>
                              Mọi cú click và quỹ đạo chuột đang được ghi lại đồng bộ. Bấm dừng khi
                              hoàn tất.
                            </p>
                            <button
                              className="hero-btn danger"
                              onClick={toggleRecord}
                              disabled={!!busy}
                            >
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
                              Ghi màn hình nguyên gốc độ nét cao, tự động phóng to và lia máy mượt
                              mà theo từng cú click.
                            </p>
                            <div className="empty-actions">
                              <button
                                className="hero-btn rec big"
                                onClick={toggleRecord}
                                disabled={!!busy || countdownStage !== "idle"}
                              >
                                <span className="rec-led" />
                                Quay màn hình
                              </button>
                              <button
                                className="hero-btn ghost big"
                                onClick={() => void openProject()}
                                disabled={!!busy || countdownStage !== "idle"}
                              >
                                Mở project
                              </button>
                            </div>
                            <button
                              className="subtle-link"
                              onClick={() => void pickMainVideo()}
                              disabled={!!busy || countdownStage !== "idle"}
                            >
                              hoặc mở video có sẵn
                            </button>
                            {recentProjects.length > 0 && (
                              <div className="empty-recent">
                                <span>Project gần đây</span>
                                {recentProjects.slice(0, 3).map((path) => (
                                  <button
                                    key={path}
                                    className="empty-recent-item"
                                    title={path}
                                    onClick={async () => {
                                      try {
                                        if (!(await confirmDiscardUnsaved())) return;
                                        await openProjectFromPath(path);
                                      } catch (e) {
                                        setStatus({
                                          text: "Mở project thất bại: " + String(e),
                                          tone: "err",
                                        });
                                      }
                                    }}
                                  >
                                    {projectNameFromPath(path)}
                                  </button>
                                ))}
                              </div>
                            )}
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
                  <div className="media-layer">
                    {mediaOverlays
                      .filter((o) => time >= o.start && time <= o.end)
                      .map((o) => {
                        const missing = missingMediaIds.includes(o.id);
                        const radiusCqw = `${(o.radius / 12.8).toFixed(3)}cqw`;
                        return (
                          <div
                            key={o.id}
                            className={"media-overlay" + (selectedMediaId === o.id ? " selected" : "")}
                            title={`${o.name} — kéo để di chuyển, kéo góc dưới-phải để đổi cỡ (Shift: tự do)`}
                            style={{
                              left: `${o.x * 100}%`,
                              top: `${o.y * 100}%`,
                              width: `${o.w * 100}%`,
                              height: `${o.h * 100}%`,
                              borderRadius: radiusCqw,
                              opacity: o.opacity,
                              boxShadow: o.shadow ? "0 1.4cqw 3.2cqw rgba(0,0,0,0.5)" : "none",
                            }}
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              selectMedia(o.id);
                              const layer = e.currentTarget.parentElement!.getBoundingClientRect();
                              mediaDragRef.current = {
                                id: o.id,
                                mode: "move",
                                startX: e.clientX,
                                startY: e.clientY,
                                orig: o,
                                rect: layer,
                              };
                              e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                              const d = mediaDragRef.current;
                              if (!d || d.id !== o.id) return;
                              const dx = (e.clientX - d.startX) / Math.max(1, d.rect.width);
                              const dy = (e.clientY - d.startY) / Math.max(1, d.rect.height);
                              if (d.mode === "resize") {
                                let w = clampNum(d.orig.w + dx, 0.05, Math.max(0.05, 1 - d.orig.x));
                                let h: number;
                                if (e.shiftKey) {
                                  h = clampNum(d.orig.h + dy, 0.03, Math.max(0.03, 1 - d.orig.y));
                                } else {
                                  h = (w * d.orig.h) / Math.max(0.001, d.orig.w);
                                  const maxH = Math.max(0.03, 1 - d.orig.y);
                                  if (h > maxH) {
                                    h = maxH;
                                    w = (h * d.orig.w) / Math.max(0.001, d.orig.h);
                                  }
                                }
                                patchMedia(o.id, { w, h });
                                return;
                              }
                              let x = clampNum(d.orig.x + dx, 0, Math.max(0, 1 - d.orig.w));
                              let y = clampNum(d.orig.y + dy, 0, Math.max(0, 1 - d.orig.h));
                              let guideV: number | null = null;
                              let guideH: number | null = null;
                              const snap = 0.015;
                              for (const cand of [0, (1 - d.orig.w) / 2, 1 - d.orig.w]) {
                                if (Math.abs(x - cand) <= snap) {
                                  x = cand;
                                  guideV = cand === 0 ? 0 : cand >= 1 - d.orig.w - 1e-9 ? 1 : 0.5;
                                  break;
                                }
                              }
                              for (const cand of [0, (1 - d.orig.h) / 2, 1 - d.orig.h]) {
                                if (Math.abs(y - cand) <= snap) {
                                  y = cand;
                                  guideH = cand === 0 ? 0 : cand >= 1 - d.orig.h - 1e-9 ? 1 : 0.5;
                                  break;
                                }
                              }
                              setSnapGuides({ v: guideV, h: guideH });
                              patchMedia(o.id, { x, y });
                            }}
                            onPointerUp={() => {
                              mediaDragRef.current = null;
                              setSnapGuides({ v: null, h: null });
                            }}
                            onPointerCancel={() => {
                              mediaDragRef.current = null;
                              setSnapGuides({ v: null, h: null });
                            }}
                          >
                            {missing ? (
                              <div className="media-missing">
                                <span>Thiếu file</span>
                                <b>{o.name}</b>
                              </div>
                            ) : o.kind === "video" ? (
                              <video
                                ref={(el) => {
                                  if (el) mediaVideoRefs.current.set(o.id, el);
                                  else mediaVideoRefs.current.delete(o.id);
                                }}
                                src={convertFileSrc(o.path)}
                                muted={o.muted}
                                playsInline
                                preload="auto"
                                draggable={false}
                                style={{ borderRadius: radiusCqw }}
                              />
                            ) : (
                              <img
                                src={convertFileSrc(o.path)}
                                alt={o.name}
                                draggable={false}
                                style={{ borderRadius: radiusCqw }}
                              />
                            )}
                            {selectedMediaId === o.id && (
                              <div
                                className="media-resize-handle"
                                title="Kéo để đổi cỡ (Shift: tự do)"
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const layer =
                                    e.currentTarget.parentElement!.parentElement!.getBoundingClientRect();
                                  mediaDragRef.current = {
                                    id: o.id,
                                    mode: "resize",
                                    startX: e.clientX,
                                    startY: e.clientY,
                                    orig: o,
                                    rect: layer,
                                  };
                                  e.currentTarget.parentElement!.setPointerCapture(e.pointerId);
                                }}
                              />
                            )}
                          </div>
                        );
                      })}
                    {snapGuides.v !== null && (
                      <div className="snap-guide v" style={{ left: `${snapGuides.v * 100}%` }} />
                    )}
                    {snapGuides.h !== null && (
                      <div className="snap-guide h" style={{ top: `${snapGuides.h * 100}%` }} />
                    )}
                  </div>
                )}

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
                            e.stopPropagation();
                            selectText(o.id);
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

                {videoUrl && activeKeycap && (
                  <div
                    className="keycap-overlay"
                    style={{ fontSize: `${(keystrokeSize / 12.8).toFixed(2)}cqw` }}
                  >
                    {activeKeycap}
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

          {/* COMPACT TRANSPORT BAR DƯỚI PREVIEW */}
          <div className="transport-bar">
            <div className="transport-left">
              {isTrimmed && (
                <span className="meta-chip trim-chip">
                  Cắt {fmtTimecode(activeTrimStart)}–{fmtTimecode(activeTrimEnd)}
                </span>
              )}
              {(cutRanges.length > 0 || hasSpeed) && (
                <span
                  className="meta-chip trim-chip"
                  title="Thời lượng bản xuất sau khi xóa đoạn ripple và áp tốc độ"
                >
                  Xuất {outDuration.toFixed(1)}s
                  {hasSpeed ? ` · ${effectiveSpeedAt(time, globalSpeed, speedSegments)}×` : ""}
                </span>
              )}
            </div>

            <div className="transport-center">
              <button
                className="icon-btn"
                disabled={!videoUrl}
                title="Về đầu đoạn cắt"
                onClick={() => seekTo(activeTrimStart)}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="19 20 9 12 19 4 19 20" />
                  <line x1="5" y1="19" x2="5" y2="5" />
                </svg>
              </button>
              <button
                className="icon-btn play-btn"
                disabled={!videoUrl}
                title="Phát / Tạm dừng (Space)"
                onClick={() => {
                  if (
                    !playing &&
                    duration > 0 &&
                    (time < activeTrimStart || time >= activeTrimEnd - 0.03)
                  ) {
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
              <span className="timecode">
                <b>{fmtTimecode(time)}</b>
                <span className="tc-sep">/</span>
                <span>{fmtTimecode(duration)}</span>
              </span>
            </div>

            <div className="transport-right">
              <button
                className="meta-chip clickable"
                title="Đổi tỉ lệ khung xuất ở bảng Xuất"
                onClick={() => openRightTab("export")}
              >
                {exportAspect === "original" ? "Tỉ lệ gốc" : exportAspect}
              </button>
            </div>
          </div>

          <div
            className="split-divider horizontal"
            title="Kéo để chỉnh chiều cao timeline · Nhấn đúp để về mặc định"
            {...dividerHandlers("timeline")}
          />

          {/* TIMELINE DOCK */}
          <div className="timeline-dock" style={{ height: timelineH }}>
            <div className="tl-toolbar">
              <div className="tl-actions">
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
                <span className="tl-div" />
                <button
                  className="mini-btn"
                  disabled={!videoUrl || duration <= 0}
                  title="Tách đoạn tại vị trí phát (Ctrl+B)"
                  onClick={splitAtPlayhead}
                >
                  Tách đoạn
                </button>
                {selRange && (
                  <button
                    className="mini-btn danger"
                    title="Xóa đoạn đã chọn, nội dung còn lại dồn lại (Delete / X)"
                    onClick={deleteSelectedSegment}
                  >
                    Xóa đoạn {fmtTimecode(selRange.start)}–{fmtTimecode(selRange.end)}
                  </button>
                )}
                <button
                  className="mini-btn"
                  disabled={!videoUrl || duration <= 0}
                  title="Thêm mốc click/zoom tại playhead"
                  onClick={addZoomPoint}
                >
                  + Mốc zoom
                </button>
                {selectedClick && (
                  <button className="mini-btn danger" onClick={deleteSelectedClick}>
                    Xóa click ({fmtTimecode(selectedClick.t / 1000)})
                  </button>
                )}
              </div>

              <div className="tl-meta">
                <span className="meta-chip tl-stat">
                  {activeClicks.length} click · {clusters.length} cụm
                </span>
                <div className="tl-zoom-ctrl" title="Ctrl+scroll trên timeline để phóng to / thu nhỏ">
                  <button
                    className="mini-btn icon-only"
                    disabled={tlZoom <= 1.01}
                    aria-label="Thu nhỏ timeline"
                    onClick={() => setTlZoom((z) => clampNum(z / 1.35, 1, 10))}
                  >
                    −
                  </button>
                  <button
                    className="mini-btn zoom-val"
                    title="Bấm để về 1×"
                    onClick={() => setTlZoom(1)}
                  >
                    {tlZoom.toFixed(1)}×
                  </button>
                  <button
                    className="mini-btn icon-only"
                    disabled={tlZoom >= 9.95}
                    aria-label="Phóng to timeline"
                    onClick={() => setTlZoom((z) => clampNum(z * 1.35, 1, 10))}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            <div
              ref={tlBodyRef}
              className={"tl-body" + (!videoUrl ? " empty" : "")}
              title="Ctrl+scroll để zoom timeline · Shift+kéo để chọn đoạn"
              onPointerDown={(e) => {
                if (!videoUrl || duration <= 0) return;
                if (e.shiftKey) {
                  dragModeRef.current = "select";
                  selectAnchorRef.current = timeFromClientX(e.clientX);
                  setSelectedClick(null);
                  setRightContextDismissed(false);
                } else {
                  dragModeRef.current = "scrub";
                }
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
              onPointerCancel={() => {
                dragModeRef.current = "none";
              }}
            >
              <div ref={trackRef} className="tl-inner" style={{ width: `${tlZoom * 100}%` }}>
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
                          tlBodyRef.current?.setPointerCapture(e.pointerId);
                        }}
                      />
                      <div
                        className="tl-trim-handle end"
                        title={`Kéo để cắt cuối (${fmtTimecode(activeTrimEnd)})`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          dragModeRef.current = "trim-end";
                          tlBodyRef.current?.setPointerCapture(e.pointerId);
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Đoạn cắt ripple + đoạn đang chọn */}
                {duration > 0 && (cutRanges.length > 0 || selRange) && (
                  <div className="tl-cut-layer">
                    {cutRanges.map((c) => (
                      <div
                        key={c.id}
                        className="tl-cut-shade"
                        title={`Đoạn đã xóa ${fmtTimecode(c.start)}–${fmtTimecode(c.end)} — khôi phục ở tab Lớp → Đoạn cắt`}
                        style={{
                          left: `${(c.start / duration) * 100}%`,
                          width: `${((c.end - c.start) / duration) * 100}%`,
                        }}
                      />
                    ))}
                    {selRange && (
                      <div
                        className="tl-sel-shade"
                        style={{
                          left: `${(selRange.start / duration) * 100}%`,
                          width: `${((selRange.end - selRange.start) / duration) * 100}%`,
                        }}
                      />
                    )}
                  </div>
                )}

                {/* Lane 0: Đoạn cắt/tách */}
                <div className="tl-lane compact">
                  <span className="lane-label">Cắt</span>
                  <div className="lane-track">
                    {duration > 0 &&
                      keptSegments(activeTrimStart, activeTrimEnd, cutRanges).flatMap((seg) => {
                        const bounds = [
                          seg.start,
                          ...splitPoints.filter((p) => p > seg.start && p < seg.end),
                          seg.end,
                        ];
                        return bounds.slice(0, -1).map((a, i) => {
                          const b = bounds[i + 1];
                          const active =
                            selRange !== null &&
                            Math.abs(selRange.start - a) < 0.01 &&
                            Math.abs(selRange.end - b) < 0.01;
                          return (
                            <button
                              key={`${a}-${b}`}
                              className={"tl-seg-block" + (active ? " active" : "")}
                              title={`Đoạn ${fmtTimecode(a)}–${fmtTimecode(b)} — bấm để chọn, Delete để xóa ripple`}
                              style={{
                                left: `${(a / duration) * 100}%`,
                                width: `${Math.max(1.5, ((b - a) / duration) * 100)}%`,
                              }}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                selectRange(active ? null : { start: a, end: b });
                                seekTo(a);
                              }}
                            >
                              {fmtTimecode(a)}
                            </button>
                          );
                        });
                      })}
                  </div>
                </div>

                {/* Lane tốc độ */}
                <div className="tl-lane compact">
                  <span className="lane-label">Tốc độ</span>
                  <div className="lane-track">
                    {duration > 0 &&
                      speedSegments.map((o) => (
                        <button
                          key={o.id}
                          className={"tl-speed-block" + (selectedSpeedId === o.id ? " active" : "")}
                          title={`Tốc độ ${o.speed}× · ${fmtTimecode(o.start)} – ${fmtTimecode(o.end)}`}
                          style={{
                            left: `${(o.start / duration) * 100}%`,
                            width: `${Math.max(1.5, ((o.end - o.start) / duration) * 100)}%`,
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (selectedSpeedId === o.id) selectSpeed(null);
                            else {
                              selectSpeed(o.id);
                              setSelRange({ start: o.start, end: o.end });
                              seekTo(o.start);
                            }
                          }}
                        >
                          {o.speed}×
                        </button>
                      ))}
                    {duration > 0 && speedSegments.length === 0 && Math.abs(globalSpeed - 1) > 0.001 && (
                      <div className="lane-empty-hint">Toàn cục {globalSpeed}×</div>
                    )}
                  </div>
                </div>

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
                              {zoom.toFixed(2)}×{" "}
                              {cl.points.length > 1 ? `· ${cl.points.length} điểm` : ""}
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
                            title={`Click tại ${fmtTimecode(c.t / 1000)} (${formatCoordPercent(c.x)}% × ${formatCoordPercent(c.y)}%) — chọn để chỉnh vị trí hoặc bấm Delete để xóa`}
                            style={{ left: `${(c.t / 1000 / duration) * 100}%` }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectClick(isSel ? null : c);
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
                            selectText(o.id);
                            seekTo(o.start);
                          }}
                        >
                          {o.text}
                        </button>
                      ))}
                  </div>
                </div>

                {/* Lane 4: Media overlays */}
                <div className="tl-lane compact">
                  <span className="lane-label">Ảnh/video</span>
                  <div className="lane-track">
                    {duration > 0 &&
                      mediaOverlays.map((o) => (
                        <button
                          key={o.id}
                          className={"tl-media-block" + (selectedMediaId === o.id ? " active" : "")}
                          title={`${o.name} · ${fmtTimecode(o.start)} – ${fmtTimecode(o.end)}`}
                          style={{
                            left: `${(o.start / duration) * 100}%`,
                            width: `${Math.max(2, ((o.end - o.start) / duration) * 100)}%`,
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectMedia(o.id);
                            seekTo(o.start);
                          }}
                        >
                          {o.name}
                        </button>
                      ))}
                  </div>
                </div>


                {/* Lane: Vùng nổi bật */}
                <div className="tl-lane compact">
                  <span className="lane-label">Nổi bật</span>
                  <div className="lane-track">
                    {duration > 0 &&
                      highlightRegions.map((o) => (
                        <button
                          key={o.id}
                          className={"tl-highlight-block" + (selectedHighlightId === o.id ? " active" : "")}
                          title={`Vùng nổi bật${o.freezeFrame ? " (đóng băng hình)" : ""} · ${fmtTimecode(o.start)} – ${fmtTimecode(o.end)}`}
                          style={{
                            left: `${(o.start / duration) * 100}%`,
                            width: `${Math.max(2, ((o.end - o.start) / duration) * 100)}%`,
                            borderColor: o.borderColor,
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectHighlight(o.id);
                            seekTo(o.start);
                          }}
                        >
                          {o.freezeFrame ? "Đóng băng" : "Nổi bật"}
                        </button>
                      ))}
                  </div>
                </div>

                {/* Playhead */}
                {duration > 0 && (
                  <div
                    className="tl-playhead"
                    style={{
                      left: `calc(${LANE_LABEL_W}px + (100% - ${LANE_LABEL_W}px) * ${Math.min(1, Math.max(0, time / duration))})`,
                    }}
                  >
                    <div className="tl-playhead-cap" />
                  </div>
                )}
              </div>
            </div>

            <div className="status-bar">
              <span className={"status-dot " + (busy ? "busy" : status.tone)} />
              <span className="status-text">
                {exportProgress !== null && busy
                  ? `Đang xuất… ${Math.round(exportProgress)}%`
                  : busy || status.text}
              </span>
              {exportProgress !== null && (
                <div
                  className="export-progress"
                  role="progressbar"
                  aria-valuenow={Math.round(exportProgress)}
                >
                  <div style={{ width: `${exportProgress}%` }} />
                </div>
              )}
              {exportProgress !== null && busy && (
                <button className="mini-btn danger" onClick={cancelExport}>
                  Hủy xuất
                </button>
              )}
              {lastExportPath && !busy && (
                <>
                  <button
                    className="mini-btn"
                    onClick={() =>
                      invoke<string>("open_recordings_folder").catch((e) =>
                        setStatus({ text: String(e), tone: "err" })
                      )
                    }
                  >
                    Mở thư mục
                  </button>
                  <button
                    className="mini-btn"
                    title={lastExportPath}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(lastExportPath);
                        setStatus({ text: "Đã copy đường dẫn file xuất.", tone: "ok" });
                      } catch {
                        setStatus({ text: "Đường dẫn file xuất: " + lastExportPath, tone: "idle" });
                      }
                    }}
                  >
                    Copy đường dẫn
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT CONTEXTUAL INSPECTOR */}
        {!rightCollapsed && (
          <>
            <div
              className="split-divider vertical"
              title="Kéo để chỉnh bề ngang inspector · Nhấn đúp để về mặc định"
              {...dividerHandlers("inspector")}
            />
            <aside className="inspector">
              <div className="insp-tabs" role="tablist">
                {(
                  [
                    ["overview", "Tổng quan"],
                    ["camera", "Camera"],
                    ["cursor", "Con trỏ"],
                    ["export", "Xuất"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={!showRightContext && rightTab === id}
                    className={"insp-tab" + (!showRightContext && rightTab === id ? " on" : "")}
                    onClick={() => openRightTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="panel-scroll">
                {showRightContext ? (
                  <div className="insp-section context-panel">
                    <div className="context-head">
                      <div className="context-title">
                        <span className={"context-badge " + activeContextKind}>
                          {activeContextKind === "text"
                            ? "CHỮ"
                            : activeContextKind === "media"
                            ? selectedMediaEntry?.o.kind === "video"
                              ? "VIDEO"
                              : "ẢNH"
                            : activeContextKind === "blur"
                            ? "VÙNG MỜ"
                            : activeContextKind === "highlight"
                            ? "NỔI BẬT"
                            : activeContextKind === "speed"
                            ? "TỐC ĐỘ"
                            : activeContextKind === "click"
                            ? "CLICK"
                            : "ĐOẠN CHỌN"}
                        </span>
                        <b className="truncate">{activeContextLabel}</b>
                      </div>
                      <button
                        className="mini-btn"
                        title="Đóng chỉnh sửa đối tượng và quay lại tab"
                        onClick={() => {
                          clearObjectSelection();
                          setSelRange(null);
                        }}
                      >
                        Xong
                      </button>
                    </div>

                    {activeContextKind === "text" && selectedText && renderTextDetail(selectedText)}
                    {activeContextKind === "media" &&
                      selectedMediaEntry &&
                      renderMediaDetail(selectedMediaEntry.o, selectedMediaEntry.layerIdx)}
                    {activeContextKind === "blur" && selectedBlur && renderBlurDetail(selectedBlur)}
                    {activeContextKind === "highlight" &&
                      selectedHighlight &&
                      renderHighlightDetail(selectedHighlight)}
                    {activeContextKind === "speed" &&
                      selectedSpeed &&
                      renderSpeedDetail(selectedSpeed)}

                    {activeContextKind === "click" && selectedClick && (
                      <div className="text-detail">
                        <div className="spec-row">
                          <span>Thời điểm</span>
                          <b>{fmtTimecode(selectedClick.t / 1000)}</b>
                        </div>
                        <div className="text-times">
                          <label>
                            Vị trí X (%)
                            <input
                              type="number"
                              className="pro-input small"
                              aria-label="Toạ độ X (%)"
                              min={0}
                              max={100}
                              step={1}
                              value={clickXText}
                              onFocus={() => {
                                editingClickAxisRef.current = "x";
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setClickXText(raw);
                                const norm = parseCoordPercent(raw);
                                if (norm !== null) patchSelectedClick({ x: norm });
                              }}
                              onBlur={(e) => {
                                editingClickAxisRef.current = null;
                                const latest = selectedClickRef.current;
                                if (latest) {
                                  const fmt = formatCoordPercent(latest.x);
                                  setClickXText(fmt);
                                  e.currentTarget.value = fmt;
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.currentTarget.blur();
                                }
                              }}
                            />
                          </label>
                          <label>
                            Vị trí Y (%)
                            <input
                              type="number"
                              className="pro-input small"
                              aria-label="Toạ độ Y (%)"
                              min={0}
                              max={100}
                              step={1}
                              value={clickYText}
                              onFocus={() => {
                                editingClickAxisRef.current = "y";
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setClickYText(raw);
                                const norm = parseCoordPercent(raw);
                                if (norm !== null) patchSelectedClick({ y: norm });
                              }}
                              onBlur={(e) => {
                                editingClickAxisRef.current = null;
                                const latest = selectedClickRef.current;
                                if (latest) {
                                  const fmt = formatCoordPercent(latest.y);
                                  setClickYText(fmt);
                                  e.currentTarget.value = fmt;
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.currentTarget.blur();
                                }
                              }}
                            />
                          </label>
                        </div>
                        <p className="hint-text">
                          {mouseZoomEnabled
                            ? "0–100% theo chiều ngang (trái→phải) và dọc (trên→dưới) khung hình."
                            : "Đang tắt Zoom theo chuột — bật lại ở tab Camera để xem hiệu ứng zoom."}
                        </p>
                        <div className="media-actions" style={{ marginTop: 4 }}>
                          <button className="mini-btn" onClick={() => openRightTab("camera")}>
                            Chỉnh Camera & Zoom
                          </button>
                          <button className="mini-btn danger" onClick={deleteSelectedClick}>
                            Xóa mốc click
                          </button>
                        </div>
                      </div>
                    )}

                    {activeContextKind === "range" && selRange && (
                      <div className="text-detail">
                        <div className="spec-row">
                          <span>Khoảng chọn</span>
                          <b>
                            {fmtTimecode(selRange.start)} – {fmtTimecode(selRange.end)} (
                            {(selRange.end - selRange.start).toFixed(1)}s)
                          </b>
                        </div>
                        <div className="ctrl-row" style={{ marginTop: 6 }}>
                          <div className="ctrl-head">
                            <span>Đặt tốc độ riêng cho đoạn</span>
                          </div>
                          <div className="seg-grid cols-4">
                            {[0.5, 1.5, 2, 4].map((v) => (
                              <button
                                key={v}
                                className="seg-btn"
                                onClick={() => applySpeedToSelection(v)}
                              >
                                {v}×
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="media-actions" style={{ marginTop: 4 }}>
                          <button className="mini-btn danger" onClick={deleteSelectedSegment}>
                            Xóa đoạn (ripple)
                          </button>
                          <button className="mini-btn" onClick={() => setSelRange(null)}>
                            Bỏ chọn
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {activeContextKind !== null && !objectsPanelOpen && (
                      <div className="context-banner">
                        <span className="truncate">Đang chọn: {activeContextLabel}</span>
                        <button
                          className="mini-btn"
                          onClick={() => setRightContextDismissed(false)}
                        >
                          Sửa
                        </button>
                      </div>
                    )}

                    {rightTab === "overview" && (
                      <>
                        <div className="insp-section">
                          <div className="insp-title">Tóm tắt dự án</div>
                          <div className="summary-card">
                            <div className="spec-row">
                              <span>Dự án</span>
                              <b className="truncate" title={projectPath ?? projectName}>
                                {projectName}
                                {projectDirty ? " ●" : ""}
                              </b>
                            </div>
                            <div className="spec-row">
                              <span>Thời lượng xuất</span>
                              <b>
                                {duration > 0
                                  ? cutRanges.length > 0 || hasSpeed || isTrimmed
                                    ? `${outDuration.toFixed(1)}s (gốc ${duration.toFixed(1)}s)`
                                    : `${duration.toFixed(1)}s`
                                  : "Chưa nạp video"}
                              </b>
                            </div>
                            <div className="spec-row">
                              <span>Định dạng & tỉ lệ</span>
                              <b>
                                {exportFormat.toUpperCase()}{" "}
                                {exportResolution === "source" ? "Gốc" : `${exportResolution}p`} ·{" "}
                                {exportFormat === "gif" ? Math.min(exportFps, 30) : exportFps}fps ·{" "}
                                {exportAspect === "original" ? "Gốc" : exportAspect}
                              </b>
                            </div>
                            <div className="spec-row">
                              <span>Âm thanh</span>
                              <b>{exportFormat === "gif" ? "Không (GIF)" : "Giữ nguyên (AAC)"}</b>
                            </div>
                            <div className="spec-row">
                              <span>Nội dung</span>
                              <b>
                                {activeClicks.length} click · {clusters.length} cụm · {totalObjects} lớp
                              </b>
                            </div>
                          </div>
                        </div>

                        {exportProgress !== null && (
                          <div className="insp-section">
                            <div className="ctrl-head">
                              <span>Tiến trình xuất</span>
                              <span className="ctrl-val">{Math.round(exportProgress)}%</span>
                            </div>
                            <div className="export-progress big">
                              <div style={{ width: `${exportProgress}%` }} />
                            </div>
                            {busy && (
                              <button
                                className="mini-btn danger"
                                onClick={cancelExport}
                                style={{ marginTop: 8 }}
                              >
                                Hủy xuất
                              </button>
                            )}
                          </div>
                        )}

                        <div className="insp-section">
                          <div className="insp-title">Tùy chỉnh nhanh</div>
                          <div className="quick-links">
                            <button
                              className="quick-link"
                              onClick={() => {
                                setLeftTab("style");
                                setLeftCollapsed(false);
                              }}
                            >
                              <span
                                className="quick-swatch"
                                style={{
                                  background: stageBgCss,
                                }}
                              />
                              <span className="quick-link-text">
                                <b>Phong cách & Nền</b>
                                <span>
                                  {activeBgLabel} · lề {paddingPct}% · bo {borderRadius}px
                                </span>
                              </span>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>

                            <button className="quick-link" onClick={() => openRightTab("camera")}>
                              <span className="quick-link-text">
                                <b>Camera & Zoom</b>
                                <span>
                                  {mouseZoomEnabled
                                    ? `${zoom.toFixed(2)}× · ${anticipate ? `đón đầu ${zoomLead.toFixed(1)}s` : `vào ${zoomIn.toFixed(1)}s`}`
                                    : "Tắt zoom theo chuột"}
                                </span>
                              </span>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>

                            <button className="quick-link" onClick={() => openRightTab("cursor")}>
                              <span className="quick-link-text">
                                <b>Con trỏ & Highlight</b>
                                <span>
                                  {cursorStyleDef.label} · {Math.round(cursorSize * 100)}% ·{" "}
                                  {highlight === 0 ? "tắt vòng" : `vòng ${highlight}px`}
                                </span>
                              </span>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>

                            <button className="quick-link" onClick={() => openRightTab("export")}>
                              <span className="quick-link-text">
                                <b>Khung hình & Xuất tệp</b>
                                <span>
                                  {exportFormat.toUpperCase()} ·{" "}
                                  {COMPRESSIONS.find((c) => c.id === compression)?.label} ·{" "}
                                  {exportResolution === "source" ? "Gốc" : `${exportResolution}p`}
                                </span>
                              </span>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </button>
                          </div>
                        </div>
                      </>
                    )}

                    {rightTab === "camera" && (
                      <div className="insp-section">
                        <div className="insp-title">Camera & Zoom</div>
                        <label className="check-row">
                          <input
                            type="checkbox"
                            checked={mouseZoomEnabled}
                            onChange={(e) => setMouseZoomEnabled(e.target.checked)}
                          />
                          <span>Zoom theo chuột / click</span>
                        </label>
                        {!mouseZoomEnabled && (
                          <p className="hint-text">
                            Đang tắt: video chiếu/quay màn hình bình thường, không cụm zoom nào
                            được sinh hay áp dụng. Bật lại để dùng các chỉnh camera dưới đây.
                          </p>
                        )}
                        <div className={mouseZoomEnabled ? "" : "ctrl-disabled"}>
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
                        <div className="summary-card" style={{ marginTop: 14 }}>
                          <div className="spec-row">
                            <span>Ổn định pan</span>
                            <b>Dead zone · Hysteresis</b>
                          </div>
                          <div className="spec-row">
                            <span>Phát hiện tự động</span>
                            <b>
                              {clusters.length} cụm từ {activeClicks.length} click
                            </b>
                          </div>
                        </div>
                        </div>
                      </div>
                    )}

                    {rightTab === "cursor" && (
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
                            {["#facc15", "#6366f1", "#10b981", "#ef4444", "#38bdf8", "#ffffff"].map(
                              (c) => (
                                <button
                                  key={c}
                                  className={"color-swatch" + (highlightColor === c ? " on" : "")}
                                  style={{ background: c }}
                                  onClick={() => setHighlightColor(c)}
                                  aria-label={c}
                                />
                              )
                            )}
                            <input
                              type="color"
                              className="color-input"
                              value={highlightColor}
                              onChange={(e) => setHighlightColor(e.target.value)}
                            />
                          </div>
                        </div>
                        <div className="ctrl-row">
                          <div className="ctrl-head">
                            <span>Hiển thị chuột</span>
                            <span className="ctrl-val">
                              {cursorVisibility === "click" ? "Chỉ khi click" : "Mọi lúc"}
                            </span>
                          </div>
                          <div className="seg-grid cols-2">
                            <button
                              className={"seg-btn" + (cursorVisibility === "always" ? " on" : "")}
                              onClick={() => setCursorVisibility("always")}
                            >
                              Mọi lúc
                            </button>
                            <button
                              className={"seg-btn" + (cursorVisibility === "click" ? " on" : "")}
                              onClick={() => setCursorVisibility("click")}
                            >
                              Chỉ khi click
                            </button>
                          </div>
                        </div>
                        <label className="check-row">
                          <input
                            type="checkbox"
                            checked={cursorHideIdle}
                            onChange={(e) => setCursorHideIdle(e.target.checked)}
                          />
                          <span>Ẩn chuột khi đứng yên</span>
                        </label>
                      </div>
                    )}

                    {rightTab === "export" && (
                      <div className="insp-section">
                        <div className="insp-title">Khung hình & Xuất tệp</div>
                        <div className="ctrl-row">
                          <div className="ctrl-head">
                            <span>Preset xuất</span>
                            <span className="ctrl-val">
                              {EXPORT_PRESETS.find(
                                (p) =>
                                  p.id === exportPresetId &&
                                  p.aspect === exportAspect &&
                                  p.format === exportFormat &&
                                  p.fps === exportFps &&
                                  p.compression === compression
                              )?.name ?? "Tùy chỉnh"}
                            </span>
                          </div>
                          <div className="seg-grid cols-2">
                            {EXPORT_PRESETS.map((preset) => {
                              const active =
                                exportPresetId === preset.id &&
                                exportAspect === preset.aspect &&
                                exportFormat === preset.format &&
                                exportFps === preset.fps &&
                                compression === preset.compression;
                              return (
                                <button
                                  key={preset.id}
                                  className={"seg-btn" + (active ? " on" : "")}
                                  title={`${preset.aspect === "original" ? "Tỉ lệ gốc" : preset.aspect} · ${preset.format.toUpperCase()} · ${preset.fps}fps`}
                                  onClick={() => applyExportPreset(preset)}
                                >
                                  {preset.name}
                                </button>
                              );
                            })}
                          </div>
                        </div>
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
                              {exportFormat === "gif"
                                ? `GIF · ${Math.min(exportFps, 30)}fps`
                                : `MP4 · ${exportFps}fps`}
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
                            <span className="ctrl-val">
                              {exportFps}fps
                              {exportFormat === "gif" && exportFps > 30 ? " (GIF tối đa 30)" : ""}
                            </span>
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
                            <span>Độ phân giải xuất</span>
                            <span className="ctrl-val">
                              {exportResolution === "source"
                                ? "Gốc (trần 2560)"
                                : `${exportResolution}p${exportFormat === "gif" ? " · GIF ≤720p" : ""}`}
                            </span>
                          </div>
                          <div className="seg-grid cols-4">
                            {(
                              [
                                ["720", "720p"],
                                ["1080", "1080p"],
                                ["1440", "1440p"],
                                ["source", "Gốc"],
                              ] as [ExportResolution, string][]
                            ).map(([id, label]) => (
                              <button
                                key={id}
                                className={"seg-btn" + (exportResolution === id ? " on" : "")}
                                title={
                                  id === "source"
                                    ? "Giữ nguyên độ phân giải màn hình nguồn (trần cạnh dài 2560)"
                                    : `Xuất ${label} (không phóng to quá nguồn)`
                                }
                                onClick={() => {
                                  setExportResolution(id);
                                  try {
                                    localStorage.setItem("ssr.exportResolution", id);
                                  } catch { /* bỏ qua */ }
                                }}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="ctrl-row">
                          <div className="ctrl-head">
                            <span>Nén / chất lượng</span>
                            <span className="ctrl-val">
                              {COMPRESSIONS.find((c) => c.id === compression)?.hint}
                            </span>
                          </div>
                          <div className="seg-grid cols-2">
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

                        <div className="ctrl-row">
                          <button
                            className="advanced-toggle"
                            onClick={() => setShowAdvanced((v) => !v)}
                            title="Tùy biến nâng cao: CRF, FPS tự chọn, encoder preset, bitrate"
                          >
                            <span>{showAdvanced ? "▾" : "▸"} Tùy chọn nâng cao</span>
                            <span className="ctrl-val">{encoderPreset}</span>
                          </button>
                          {showAdvanced && (
                            <div className="advanced-box">
                              {compression === "custom" ? (
                                <SliderRow
                                  label="CRF (thấp = nét, file lớn)"
                                  valueText={String(crfValue)}
                                  min={14}
                                  max={34}
                                  step={1}
                                  value={crfValue}
                                  onChange={setCrfValue}
                                />
                              ) : (
                                <p className="hint-text" style={{ marginTop: 0 }}>
                                  Chọn nén "Tùy chỉnh" ở trên để chỉnh CRF thủ công.
                                </p>
                              )}
                              <div className="text-times">
                                <label>
                                  FPS tự chọn
                                  <input
                                    type="number"
                                    className="pro-input small"
                                    min={10}
                                    max={60}
                                    step={1}
                                    value={exportFps}
                                    onChange={(e) =>
                                      setExportFps(
                                        Math.min(60, Math.max(10, Number(e.target.value) || 30))
                                      )
                                    }
                                  />
                                </label>
                              </div>
                              <div>
                                <div className="ctrl-head">
                                  <span>Codec H.264 · Encoder preset</span>
                                  <span className="ctrl-val">{encoderPreset}</span>
                                </div>
                                <div className="seg-wrap">
                                  {["superfast", "veryfast", "fast", "medium", "slow"].map((id) => (
                                    <button
                                      key={id}
                                      className={"seg-btn" + (encoderPreset === id ? " on" : "")}
                                      title="Chậm hơn = nén tốt hơn, xuất lâu hơn"
                                      onClick={() => setEncoderPreset(id)}
                                    >
                                      {id}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="seg-grid cols-2">
                                <button
                                  className={"seg-btn" + (rateMode === "crf" ? " on" : "")}
                                  onClick={() => setRateMode("crf")}
                                >
                                  Theo CRF
                                </button>
                                <button
                                  className={"seg-btn" + (rateMode === "bitrate" ? " on" : "")}
                                  onClick={() => setRateMode("bitrate")}
                                >
                                  Bitrate đích
                                </button>
                              </div>
                              {rateMode === "bitrate" && (
                                <SliderRow
                                  label="Bitrate đích"
                                  valueText={`${bitrateMbps.toFixed(0)} Mbps`}
                                  min={2}
                                  max={50}
                                  step={1}
                                  value={bitrateMbps}
                                  onChange={setBitrateMbps}
                                />
                              )}
                              {duration > 0 && exportFormat === "mp4" && (
                                <p className="hint-text" style={{ marginTop: 0 }}>
                                  Ước lượng dung lượng:{" "}
                                  {rateMode === "bitrate"
                                    ? `~${(((bitrateMbps + 0.192) * outDuration) / 8).toFixed(1)} MB`
                                    : `~${(
                                        (Math.pow(
                                          2,
                                          (23 -
                                            (compression === "custom"
                                              ? crfValue
                                              : compression === "quality"
                                              ? 17
                                              : compression === "light"
                                              ? 28
                                              : 23)) /
                                            6
                                        ) *
                                          (exportResolution === "720"
                                            ? 4
                                            : exportResolution === "1440"
                                            ? 18
                                            : 9) *
                                          (exportFps / 30) *
                                          outDuration) /
                                        8
                                      ).toFixed(1)} MB (ước lượng theo CRF)`}
                                </p>
                              )}
                            </div>
                          )}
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
                              <button
                                className="mini-btn danger"
                                onClick={cancelExport}
                                style={{ marginTop: 8 }}
                              >
                                Hủy xuất
                              </button>
                            )}
                          </div>
                        )}

                        <button
                          className="export-cta"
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
                          <span>
                            {exportFormat === "gif" ? "Xuất tệp GIF" : "Xuất video MP4"}
                            {duration > 0 ? ` · ${outDuration.toFixed(1)}s` : ""}
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </aside>
          </>
        )}
      </div>

      {showShortcuts && (
        <div className="modal-backdrop" onClick={() => setShowShortcuts(false)}>
          <div className="shortcuts-card" onClick={(e) => e.stopPropagation()}>
            <div className="shortcuts-head">
              <b>Phím tắt</b>
              <button className="mini-btn" onClick={() => setShowShortcuts(false)}>
                Đóng (Esc)
              </button>
            </div>
            {[
              ["Space / K", "Phát / tạm dừng"],
              ["J / L", "Tua lùi / tiến 2s (giữ để tua nhanh dần)"],
              ["← / →", "Từng frame (1/30s)"],
              ["Shift + ← / →", "Nhảy 1s"],
              ["Alt + ← / →", "Nhảy 5s"],
              ["I / O", "Đánh dấu đầu / cuối đoạn chọn"],
              ["Shift + kéo timeline", "Chọn đoạn để xóa"],
              ["Ctrl + B", "Tách đoạn tại vị trí phát"],
              ["X / Delete", "Xóa đoạn đã chọn (ripple)"],
              ["Ctrl + scroll", "Zoom timeline"],
              ["T", "Thêm chữ tại vị trí phát"],
              ["Ctrl + Z / Ctrl + Shift + Z", "Hoàn tác / làm lại"],
              ["Ctrl + S / Ctrl + Shift + S", "Lưu project / lưu thành"],
              ["Ctrl + O", "Mở project"],
              ["Delete", "Xóa đoạn chọn / mốc click đang chọn"],
              ["?", "Mở / đóng bảng này"],
            ].map(([keys, desc]) => (
              <div key={keys} className="shortcut-row">
                <kbd>{keys}</kbd>
                <span>{desc}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-card">
            <b>Thả file vào đây</b>
            <span>
              .ssrproj mở project · ảnh/video chèn lên khung hình · video làm video chính nếu chưa
              có
            </span>
          </div>
        </div>
      )}

      {/* COUNTDOWN 3-2-1 OVERLAY */}
      {countdown !== null && (
        <div
          className="countdown-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={`Đếm ngược bắt đầu quay: ${countdown}`}
        >
          <div className="countdown-card">
            <div key={countdown} className="countdown-num">
              {countdown}
            </div>
            <div className="countdown-label">Chuẩn bị quay màn hình…</div>
            <button
              type="button"
              className="countdown-cancel-btn"
              onClick={() => cancelCountdown()}
            >
              Hủy (Esc)
            </button>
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
