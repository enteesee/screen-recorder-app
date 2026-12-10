import { Fragment, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog, ask as askDialog } from "@tauri-apps/plugin-dialog";
import {
  COLOR_PRESETS,
  DEFAULT_COLOR_GRADE,
  activeBlurRegions,
  activeColorRegions,
  activeHighlightRegions,
  activeKeycapAt,
  canonicalProject,
  clampSpeed,
  colorMatrixToSvgValues,
  colorPresetLabel,
  computeColorMatrix,
  cutAt,
  effectiveColorAt,
  effectiveSpeedAt,
  filterPointerEvents,
  formatCoordPercent,
  freezeSceneTimeClamped,
  gradeFromPreset,
  highlightFadeAlpha,
  highlightPreviewTime,
  isColorGradeIdentity,
  isColorRegionActive,
  isHighlightRegionActive,
  keptSegments,
  normalizeColorSegments,
  normalizeCutRanges,
  normalizeProject,
  normalizeSpeedSegments,
  outputDuration,
  parseCoordPercent,
  parseProject,
  projectNameFromPath,
  safeCssUrl,
  screenCoordsFromStagePoint,
  serializeProject,
  sourceToOutputClamped,
  updateEventPosition,
  type ColorGrade,
  type ProjectBlurRegion,
  type ProjectColorRegion,
  type ProjectColorSegment,
  type ProjectHighlightRegion,
  type ProjectCutRange,
  type ProjectEditorState,
  type ProjectFile,
  type ProjectMediaOverlay,
  type ProjectSpeedSegment,
} from "./project";
import {
  ATTRIBUTE_GROUPS,
  cloneTimedItem,
  computeDraggedSpan,
  defaultSelectedAttributeGroups,
  pasteAttributesToTarget,
  snapTime,
  timelineKindLabel,
  type TimelineClipboard,
  type TimelineItemKind,
} from "./timelineOps";
import { ColorGradeControls } from "./components/ColorGradeControls";
import { PasteAttributesModal } from "./components/PasteAttributesModal";
import { ExportModal } from "./components/ExportModal";
import { HelpModal } from "./components/HelpModal";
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
type ColorSegment = ProjectColorSegment;
type ColorRegion = ProjectColorRegion;
type LeftTabId = "record" | "add" | "color" | "frame" | "layers";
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
  const [helpState, setHelpState] = useState<{ open: boolean; topicId: string | null }>({
    open: false,
    topicId: null,
  });
  const [showExportModal, setShowExportModal] = useState(false);
  const [showCameraDetails, setShowCameraDetails] = useState(false);
  const [showCursorDetails, setShowCursorDetails] = useState(false);
  const [showTlMoreMenu, setShowTlMoreMenu] = useState(false);
  const [textOverlays, setTextOverlays] = useState<TextOverlay[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<number | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [lastSavedCanonical, setLastSavedCanonical] = useState("");
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [leftTab, setLeftTab] = useState<LeftTabId>(() => {
    try {
      const v = localStorage.getItem("ssr.leftTab");
      if (v === "record" || v === "add" || v === "color" || v === "frame" || v === "layers") return v;
      if (v === "style") return "frame";
      if (v === "objects") return "layers";
    } catch { /* bỏ qua */ }
    return "record";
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
      return Number.isFinite(v) && v > 0 ? v : 260;
    } catch {
      return 260;
    }
  });
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ssr.rightCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const [objGroups, setObjGroups] = useState({
    text: true,
    media: true,
    blur: true,
    highlight: true,
    colorSegment: true,
    colorRegion: true,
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
  // Bộ lọc màu: toàn video + đoạn thời gian + vùng khoanh màn hình.
  const [colorFilter, setColorFilter] = useState<ColorGrade>({ ...DEFAULT_COLOR_GRADE });
  const [colorSegments, setColorSegments] = useState<ColorSegment[]>([]);
  const [selectedColorSegmentId, setSelectedColorSegmentId] = useState<number | null>(null);
  const [colorRegions, setColorRegions] = useState<ColorRegion[]>([]);
  const [selectedColorRegionId, setSelectedColorRegionId] = useState<number | null>(null);
  const [drawingColorRegion, setDrawingColorRegion] = useState(false);
  const [colorRegionDraft, setColorRegionDraft] = useState<{
    x: number; y: number; w: number; h: number;
  } | null>(null);
  // DaVinci Resolve timeline: clipboard, snapping, paste attributes, context menu, drag state.
  const [clipboard, setClipboard] = useState<TimelineClipboard | null>(null);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [pasteAttrModal, setPasteAttrModal] = useState<{
    kind: TimelineItemKind;
    selectedGroups: string[];
  } | null>(null);
  const [tlContextMenu, setTlContextMenu] = useState<{
    x: number;
    y: number;
    kind: TimelineItemKind;
    id: number | null;
    clickEvent?: CursorEvent;
  } | null>(null);
  const [tlBlockDrag, setTlBlockDrag] = useState<{
    kind: TimelineItemKind;
    id: number;
    clickTarget?: CursorEvent;
    mode: "move" | "trim-start" | "trim-end";
    isAltDuplicate: boolean;
    origStart: number;
    origEnd: number;
    curStart: number;
    curEnd: number;
    snappedTo: number | null;
    startClientX: number;
    moved: boolean;
    label: string;
  } | null>(null);
  const tlBlockDragRef = useRef<typeof tlBlockDrag>(null);
  tlBlockDragRef.current = tlBlockDrag;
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
  const [encoderPreset, setEncoderPreset] = useState("auto");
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
  const pendingMetaBaselineRef = useRef(false);
  const virtualTRef = useRef(0);
  const highlightDraftRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const colorRegionDraftRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const colorRegionDrawRef = useRef<{ x: number; y: number } | null>(null);
  const colorRegionDragRef = useRef<{
    id: number;
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: ColorRegion;
    rect: DOMRect;
  } | null>(null);
  const tlMoreMenuRef = useRef<HTMLDivElement>(null);
  const activeContextKindRef = useRef<string | null>(null);
  const copySelectedRef = useRef<() => void>(() => {});
  const pasteClipboardRef = useRef<() => void>(() => {});
  const duplicateSelectedRef = useRef<() => void>(() => {});
  const openPasteAttributesRef = useRef<() => void>(() => {});
  const deleteSelectedObjectRef = useRef<() => void>(() => {});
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
  const pointerEvents = useMemo(() => filterPointerEvents(sortedEvents), [sortedEvents]);
  const activeEvents = useMemo(() => {
    if (duration <= 0) return pointerEvents;
    return pointerEvents.filter((e) => {
      if (e.kind !== "click") return true;
      const ct = e.t / 1000;
      return (
        ct >= activeTrimStart - 0.001 &&
        ct <= activeTrimEnd + 0.001 &&
        !cutAt(ct, cutRanges)
      );
    });
  }, [pointerEvents, duration, activeTrimStart, activeTrimEnd, cutRanges]);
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
        colorFilter,
        colorSegments,
        colorRegions,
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
      splitPoints, globalSpeed, speedSegments, blurRegions, highlightRegions,
      colorFilter, colorSegments, colorRegions,
      keystrokesEnabled, keystrokeSize, textOverlays,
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
    highlightRegions.length > 0 ||
    !isColorGradeIdentity(colorFilter) ||
    colorSegments.length > 0 ||
    colorRegions.length > 0;
  const projectDirty = hasProjectContent && currentCanonical !== lastSavedCanonical;
  const projectName = projectPath ? projectNameFromPath(projectPath) : "Project mới";

  useEffect(() => {
    document.title = `${projectDirty ? "● " : ""}${projectName} — Smart Screen Recorder`;
  }, [projectDirty, projectName]);

  // ── Undo/redo: snapshot toàn bộ editor + events (cài đặt + mốc zoom/click + chữ + media + trim) ──
  const editorJson = useMemo(
    () => JSON.stringify({ editor: currentProject.editor, events: currentProject.events }),
    [currentProject]
  );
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
    setColorFilter(e.colorFilter ?? { ...DEFAULT_COLOR_GRADE });
    setColorSegments(e.colorSegments ?? []);
    setColorRegions(e.colorRegions ?? []);
    setMouseZoomEnabled(e.mouseZoomEnabled);
    setKeystrokesEnabled(e.keystrokesEnabled);
    setKeystrokeSize(e.keystrokeSize);
    setTextOverlays(e.textOverlays);
    setMediaOverlays(e.mediaOverlays);
    setMonitorIndex(e.monitorIndex);
    setRoiEnabled(e.roiEnabled);
    setRoi(e.roi);
  }
  function applyHistorySnapshot(raw: string) {
    const parsed = JSON.parse(raw) as
      | { editor: ProjectEditorState; events?: CursorEvent[] }
      | ProjectEditorState;
    if ("editor" in parsed && parsed.editor) {
      applyEditorSnapshot(parsed.editor);
      if (Array.isArray(parsed.events)) {
        setEvents(parsed.events);
        selectedClickRef.current = null;
        setSelectedClick(null);
      }
    } else {
      applyEditorSnapshot(parsed as ProjectEditorState);
    }
  }
  function undoEditor() {
    flushHistory();
    const h = historyRef.current;
    const prev = h.past.pop();
    if (prev === undefined || h.last === null) return;
    h.future.push(h.last);
    h.last = prev;
    setHistoryMeta({ past: h.past.length, future: h.future.length });
    applyHistorySnapshot(prev);
  }
  function redoEditor() {
    flushHistory();
    const h = historyRef.current;
    const next = h.future.pop();
    if (next === undefined || h.last === null) return;
    h.past.push(h.last);
    h.last = next;
    setHistoryMeta({ past: h.past.length, future: h.future.length });
    applyHistorySnapshot(next);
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
    setSelectedColorSegmentId(null);
    setSelectedColorRegionId(null);
    setSelectedSpeedId(null);
    selectedClickRef.current = null;
    setSelectedClick(null);
    setSelRange(null);
  }
  function selectText(id: number | null) {
    setSelectedTextId(id);
    if (id !== null) {
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectMedia(id: number | null) {
    setSelectedMediaId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectBlur(id: number | null) {
    setSelectedBlurId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectHighlight(id: number | null) {
    setSelectedHighlightId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectColorSegment(id: number | null) {
    setSelectedColorSegmentId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectColorRegion(id: number | null) {
    setSelectedColorRegionId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
    }
  }
  function selectSpeed(id: number | null) {
    setSelectedSpeedId(id);
    if (id !== null) {
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setSelRange(null);
      setRightCollapsed(false);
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
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      setSelRange(null);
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
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setSelectedSpeedId(null);
      selectedClickRef.current = null;
      setSelectedClick(null);
      setRightCollapsed(false);
    }
  }

  // Đóng menu "…", menu timeline và context menu khi bấm ra ngoài.
  useEffect(() => {
    if (!showMoreMenu && !showTlMoreMenu && !tlContextMenu) return;
    const onDown = (e: MouseEvent) => {
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
      if (showTlMoreMenu && tlMoreMenuRef.current && !tlMoreMenuRef.current.contains(e.target as Node)) {
        setShowTlMoreMenu(false);
      }
      if (tlContextMenu && !(e.target as HTMLElement | null)?.closest(".tl-ctx-menu")) {
        setTlContextMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [showMoreMenu, showTlMoreMenu, tlContextMenu]);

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
    setColorFilter(e.colorFilter ?? { ...DEFAULT_COLOR_GRADE });
    setColorSegments(e.colorSegments ?? []);
    setColorRegions(e.colorRegions ?? []);
    setMouseZoomEnabled(e.mouseZoomEnabled);
    setKeystrokesEnabled(e.keystrokesEnabled);
    setKeystrokeSize(e.keystrokeSize);
    setTextOverlays(e.textOverlays);
    setMediaOverlays(e.mediaOverlays);
    setMonitorIndex(e.monitorIndex);
    setRoiEnabled(e.roiEnabled);
    setRoi(e.roi);
    setSelectedClick(null);
    selectedClickRef.current = null;
    setSelectedTextId(null);
    setSelectedMediaId(null);
    setSelectedBlurId(null);
    setSelectedHighlightId(null);
    setSelectedColorSegmentId(null);
    setSelectedColorRegionId(null);
    setDrawingHighlight(false);
    setHighlightDraft(null);
    highlightDraftRef.current = null;
    highlightDrawRef.current = null;
    setDrawingColorRegion(false);
    setColorRegionDraft(null);
    colorRegionDraftRef.current = null;
    colorRegionDrawRef.current = null;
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
      invoke("clear_draft").catch(() => {});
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
      } else if (key === "c" || key === "v" || key === "d") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        const selText = window.getSelection?.()?.toString();
        if (key === "c" && selText && selText.length > 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (key === "c") copySelectedRef.current();
        else if (key === "v") pasteClipboardRef.current();
        else if (key === "d") duplicateSelectedRef.current();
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

  // Autosave draft (debounce) — chỉ ghi khi có thay đổi chưa lưu để Ctrl+S xong
  // lần mở lại không báo nhầm "chưa lưu" (P1-8).
  useEffect(() => {
    if (!draftReadyRef.current || recording || !hasProjectContent || !projectDirty) return;
    const id = setTimeout(() => {
      invoke("save_draft", {
        contents: JSON.stringify({ projectPath, project: currentProject }),
      }).catch(() => {});
    }, 1200);
    return () => clearTimeout(id);
  }, [currentProject, projectPath, recording, hasProjectContent, projectDirty]);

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
      const key = e.key.toLowerCase();
      if (e.altKey) {
        if (key === "v") {
          e.preventDefault();
          openPasteAttributesRef.current();
          return;
        }
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      }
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
        setHelpState((v) => ({ open: !v.open, topicId: v.open ? null : "__shortcuts__" }));
      } else if (e.key === "Escape") {
        setHelpState({ open: false, topicId: null });
        setShowExportModal(false);
        setPasteAttrModal(null);
        setTlContextMenu(null);
        setShowMoreMenu(false);
        setShowTlMoreMenu(false);
        if (drawingHighlight) {
          setDrawingHighlight(false);
          setHighlightDraft(null);
          highlightDraftRef.current = null;
          highlightDrawRef.current = null;
        }
        if (drawingColorRegion) {
          setDrawingColorRegion(false);
          setColorRegionDraft(null);
          colorRegionDraftRef.current = null;
          colorRegionDrawRef.current = null;
        }
      } else if (key === "n" && videoUrl) {
        e.preventDefault();
        setSnapEnabled((v) => {
          const next = !v;
          setStatus({
            text: next ? "Đã bật Bắt dính (Snapping) trên timeline (phím N)." : "Đã tắt Bắt dính (Snapping) trên timeline (phím N).",
            tone: "idle",
          });
          return next;
        });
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
        setRightCollapsed(false);
      } else if (key === "o" && videoUrl && duration > 0) {
        e.preventDefault();
        setSelRange((prev) => ({
          start: prev && prev.start < time ? prev.start : Math.max(0, time - 1),
          end: Math.max(time, prev && prev.start < time ? prev.start + 0.05 : 0),
        }));
        setSelectedClick(null);
        setRightCollapsed(false);
      } else if (key === "x" && selRange) {
        e.preventDefault();
        deleteSelectedSegmentRef.current();
      } else if (key === "t" && videoUrl) {
        e.preventDefault();
        addTextOverlay();
      } else if ((e.key === "Backspace" || e.key === "Delete") && activeContextKindRef.current) {
        // Phím Delete/Backspace xóa ĐÚNG đối tượng đang hiện trong Inspector (P1-7),
        // không cắt nhầm đoạn video khi đang chọn Click/Tốc độ/Chữ/Vùng.
        e.preventDefault();
        deleteSelectedObjectRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    videoUrl,
    time,
    duration,
    selectedClick,
    selectedTextId,
    selectedMediaId,
    selectedBlurId,
    selectedHighlightId,
    selectedColorSegmentId,
    selectedColorRegionId,
    selectedSpeedId,
    activeTrimStart,
    activeTrimEnd,
    selRange,
    drawingHighlight,
    drawingColorRegion,
  ]);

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
      // Đồng hồ ảo dùng ref (`virtualTRef`) để seekTo() khi đang phát trong vùng
      // đóng băng hình vẫn tua thoát được ngay thay vì bị kéo giật lại (P1-3).
      virtualTRef.current = startPos;
      let lastPerf = performance.now();
      const startFreeze = freezeSceneTimeClamped(
        highlightRegionsRef.current,
        startPos,
        activeTrimStart,
        cutRanges
      );
      if (startFreeze) {
        v.pause();
        if (Math.abs(v.currentTime - startFreeze.sceneTime) > 0.04) {
          v.currentTime = startFreeze.sceneTime;
        }
      } else {
        if (Math.abs(v.currentTime - startPos) > 0.04) v.currentTime = startPos;
        v.play().catch(() => {});
      }
      const tickVideo = () => {
        const now = performance.now();
        const dt = Math.min(0.25, Math.max(0, (now - lastPerf) / 1000));
        lastPerf = now;
        const freeze = freezeSceneTimeClamped(
          highlightRegionsRef.current,
          virtualTRef.current,
          activeTrimStart,
          cutRanges
        );
        let curT: number;
        if (freeze) {
          if (!v.paused) v.pause();
          if (Math.abs(v.currentTime - freeze.sceneTime) > 0.04) {
            v.currentTime = freeze.sceneTime;
          }
          const sp = speedRef.current;
          virtualTRef.current +=
            dt * effectiveSpeedAt(virtualTRef.current, sp.globalSpeed, sp.speedSegments);
          curT = virtualTRef.current;
        } else {
          if (v.paused && !v.ended) {
            if (Math.abs(v.currentTime - virtualTRef.current) > 0.04) {
              v.currentTime = virtualTRef.current;
            }
            v.play().catch(() => {});
          }
          curT = v.currentTime;
          virtualTRef.current = curT;
        }
        // Phát qua đoạn cắt ripple: nhảy thẳng tới cuối đoạn cắt; nếu đoạn cắt
        // chạm cuối clip (cut.end >= activeTrimEnd) thì dừng ngay tại đầu đoạn cắt.
        const cut = cutAt(curT, cutRanges);
        if (cut) {
          if (cut.end >= activeTrimEnd - 0.001) {
            const endAt = Math.max(activeTrimStart, cut.start);
            virtualTRef.current = endAt;
            setTime(endAt);
            v.currentTime = endAt;
            setPlaying(false);
            return;
          }
          virtualTRef.current = cut.end + 0.001;
          curT = virtualTRef.current;
          const f2 = freezeSceneTimeClamped(
            highlightRegionsRef.current,
            curT,
            activeTrimStart,
            cutRanges
          );
          v.currentTime = f2 ? f2.sceneTime : curT;
          if (!f2 && v.paused) v.play().catch(() => {});
        }
        const stopAt = duration > 0 ? activeTrimEnd : duration;
        if ((!freeze && v.ended) || (stopAt > 0 && curT >= stopAt)) {
          virtualTRef.current = stopAt;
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
    const freeze = freezeSceneTimeClamped(highlightRegions, time, activeTrimStart, cutRanges);
    const target = freeze ? freeze.sceneTime : time;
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
    virtualTRef.current = clamped;
    setTime(clamped);
    const v = videoRef.current;
    if (v && videoUrl) {
      const freeze = freezeSceneTimeClamped(
        highlightRegionsRef.current,
        clamped,
        activeTrimStart,
        cutRanges
      );
      v.currentTime = freeze ? freeze.sceneTime : clamped;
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
  const activeFreeze = freezeSceneTimeClamped(highlightRegions, time, activeTrimStart, cutRanges);
  const activeHighlights = activeHighlightRegions(highlightRegions, time);
  const sceneTime = activeFreeze ? activeFreeze.sceneTime : time;
  const cam = cameraAt(clusters, sceneTime, camCfg);
  const { scale, cxEff, cyEff, k } = cam;
  const cur = cursorAt(pointerEvents, activeClicks, sceneTime, smoothing);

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
    let hi = pointerEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pointerEvents[mid].t / 1000 <= sceneTime) lo = mid + 1;
      else hi = mid;
    }
    let steps = 0;
    for (let i = lo - 1; i >= 0 && steps < 4000; i -= 1, steps += 1) {
      const e = pointerEvents[i];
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
    setHighlightRegions((prev) =>
      prev
        .map((o) => (o.id === id ? { ...o, ...patch } : o))
        .sort((a, b) => a.start - b.start)
    );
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
    // Tua tới điểm đã qua fade-in để thấy ngay dim/blur/viền khi vừa tạo (P1-1).
    seekTo(highlightPreviewTime(item));
    setStatus({
      text: "Đã thêm vùng nổi bật — kéo để di chuyển, kéo góc để đổi cỡ, chỉnh viền/nền ở panel.",
      tone: "ok",
    });
  }
  function startDrawingHighlight() {
    if (!videoUrl) return;
    setDrawingColorRegion(false);
    setColorRegionDraft(null);
    colorRegionDraftRef.current = null;
    colorRegionDrawRef.current = null;
    setDrawingHighlight(true);
    setHighlightDraft(null);
    highlightDraftRef.current = null;
    highlightDrawRef.current = null;
    setStatus({
      text: "Kéo chuột trên khung hình để khoanh vùng muốn làm nổi bật (Esc để hủy).",
      tone: "idle",
    });
  }

  // ── Bộ lọc màu: đoạn thời gian (ghi đè toàn video) & vùng khoanh màn hình ──
  function addColorSegment(preset: "none" | "vivid" | "warm" | "cool" | "bw" | "sepia" = "vivid") {
    if (!videoUrl || duration <= 0) return;
    const baseStart = selRange
      ? Math.max(activeTrimStart, selRange.start)
      : Math.max(0, Math.min(time, Math.max(0, duration - 0.5)));
    const baseEnd = selRange
      ? Math.min(activeTrimEnd, selRange.end)
      : Math.min(duration, baseStart + 3);
    if (baseEnd - baseStart <= 0.05) return;
    const seg: ColorSegment = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start: Math.round(baseStart * 1000) / 1000,
      end: Math.round(baseEnd * 1000) / 1000,
      ...gradeFromPreset(preset),
    };
    const next = normalizeColorSegments([...colorSegments, seg]);
    setColorSegments(next);
    const mid = (seg.start + seg.end) / 2;
    const found = next.find((o) => mid >= o.start && mid < o.end);
    selectColorSegment(found?.id ?? seg.id);
    seekTo(seg.start);
    setStatus({
      text: `Đã thêm đoạn màu ${fmtTimecode(seg.start)}–${fmtTimecode(seg.end)} (ghi đè bộ lọc toàn video trong đoạn này).`,
      tone: "ok",
    });
  }
  function patchColorSegment(id: number, patch: Partial<ColorSegment>) {
    setColorSegments((prev) =>
      normalizeColorSegments(
        prev.map((o) =>
          o.id === id
            ? {
                ...o,
                ...patch,
                start: Math.max(0, patch.start ?? o.start),
                end: Math.max(0, patch.end ?? o.end),
              }
            : o
        )
      )
    );
  }
  function addColorRegion(rect?: { x: number; y: number; w: number; h: number }) {
    if (!videoUrl) return;
    const start = Math.max(0, Math.min(time, Math.max(0, duration - 0.5)));
    const item: ColorRegion = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      start,
      end: Math.min(duration > 0 ? duration : start + 3, start + 3),
      x: rect?.x ?? 0.25,
      y: rect?.y ?? 0.25,
      w: rect?.w ?? 0.45,
      h: rect?.h ?? 0.35,
      ...gradeFromPreset("vivid"),
    };
    setColorRegions((prev) => [...prev, item]);
    selectColorRegion(item.id);
    setStatus({
      text: "Đã thêm vùng lọc màu — kéo để di chuyển, kéo góc để đổi cỡ, chỉnh bộ lọc ở Inspector bên phải.",
      tone: "ok",
    });
  }
  function patchColorRegion(id: number, patch: Partial<ColorRegion>) {
    setColorRegions((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }
  function startDrawingColorRegion() {
    if (!videoUrl) return;
    setDrawingHighlight(false);
    setHighlightDraft(null);
    highlightDraftRef.current = null;
    highlightDrawRef.current = null;
    setDrawingColorRegion(true);
    setColorRegionDraft(null);
    colorRegionDraftRef.current = null;
    colorRegionDrawRef.current = null;
    setStatus({
      text: "Kéo chuột trên khung hình để khoanh vùng áp bộ lọc màu (Esc để hủy).",
      tone: "idle",
    });
  }

  // Keycap phím tắt đang hiện tại playhead (hiện 1.4s, lọc ngoài trim và trong đoạn cắt — P1-10).
  const activeKeycap = keystrokesEnabled
    ? activeKeycapAt(sortedEvents, time, activeTrimStart, activeTrimEnd, cutRanges)
    : null;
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
    pendingMetaBaselineRef.current = true;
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
    setColorFilter({ ...DEFAULT_COLOR_GRADE });
    setColorSegments([]);
    setColorRegions([]);
    setSelRange(null);
    setSelectedBlurId(null);
    setSelectedHighlightId(null);
    setSelectedColorSegmentId(null);
    setSelectedColorRegionId(null);
    setDrawingHighlight(false);
    setHighlightDraft(null);
    highlightDraftRef.current = null;
    highlightDrawRef.current = null;
    setDrawingColorRegion(false);
    setColorRegionDraft(null);
    colorRegionDraftRef.current = null;
    colorRegionDrawRef.current = null;
    setMissingMediaIds([]);
    setSelectedClick(null);
    selectedClickRef.current = null;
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
        setColorFilter({ ...DEFAULT_COLOR_GRADE });
        setColorSegments([]);
        setColorRegions([]);
        setSelRange(null);
        setSelectedBlurId(null);
        setSelectedHighlightId(null);
        setSelectedColorSegmentId(null);
        setSelectedColorRegionId(null);
        setDrawingHighlight(false);
        setHighlightDraft(null);
        highlightDraftRef.current = null;
        highlightDrawRef.current = null;
        setDrawingColorRegion(false);
        setColorRegionDraft(null);
        colorRegionDraftRef.current = null;
        colorRegionDrawRef.current = null;
        setSelectedTextId(null);
        setSelectedMediaId(null);
        setSelectedClick(null);
        selectedClickRef.current = null;
        pendingMetaBaselineRef.current = true;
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
      setColorFilter({ ...DEFAULT_COLOR_GRADE });
      setColorSegments([]);
      setColorRegions([]);
      setSelRange(null);
      setSelectedBlurId(null);
      setSelectedHighlightId(null);
      setSelectedColorSegmentId(null);
      setSelectedColorRegionId(null);
      setDrawingHighlight(false);
      setHighlightDraft(null);
      highlightDraftRef.current = null;
      highlightDrawRef.current = null;
      setDrawingColorRegion(false);
      setColorRegionDraft(null);
      colorRegionDraftRef.current = null;
      colorRegionDrawRef.current = null;
      setSelectedTextId(null);
      setSelectedMediaId(null);
      setSelectedClick(null);
      selectedClickRef.current = null;
      pendingMetaBaselineRef.current = true;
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
        colorFilter,
        colorSegments,
        colorRegions,
        mouseZoomEnabled,
        keystrokesEnabled,
        keystrokeSize,
        resolution: exportResolution,
        crfCustom: compression === "custom" ? crfValue : null,
        bgImagePath: bgImagePath || null,
        bgPresetId: bgPresetId || null,
        shadowEnabled,
        shadowStrength,
        encoderPreset: encoderPreset === "auto" ? "" : encoderPreset,
        rateMode,
        bitrateMbps,
        durationHint: duration > 0 ? duration : null,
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
  const selectedColorSegment =
    colorSegments.find((o) => o.id === selectedColorSegmentId) ?? null;
  const selectedColorRegion =
    colorRegions.find((o) => o.id === selectedColorRegionId) ?? null;
  const selectedSpeed = speedSegments.find((o) => o.id === selectedSpeedId) ?? null;
  const totalObjects =
    textOverlays.length +
    mediaOverlays.length +
    blurRegions.length +
    highlightRegions.length +
    colorSegments.length +
    colorRegions.length +
    cutRanges.length +
    speedSegments.length;

  // Bộ lọc màu đang áp dụng cho khung hình nguồn tại playhead:
  // đoạn thời gian GHI ĐÈ toàn video; các vùng khoanh đang active áp TRÊN kết quả đó theo thứ tự.
  const activeBaseColor = effectiveColorAt(time, colorFilter, colorSegments);
  const activeColorRegs = activeColorRegions(colorRegions, time);
  const activeNonIdentityColorRegs = activeColorRegs.filter((r) => !isColorGradeIdentity(r));
  const hasVideoColorFilter =
    !isColorGradeIdentity(activeBaseColor) || activeNonIdentityColorRegs.length > 0;
  const colorFilterSig = hasVideoColorFilter
    ? [
        activeBaseColor.brightness,
        activeBaseColor.contrast,
        activeBaseColor.saturation,
        activeBaseColor.temperature,
        ...activeNonIdentityColorRegs.map(
          (r) => `${r.id}:${r.x.toFixed(3)},${r.y.toFixed(3)},${r.w.toFixed(3)},${r.h.toFixed(3)}:${r.brightness},${r.contrast},${r.saturation},${r.temperature}`
        ),
      ].join("|")
    : "";
  const colorFilterGenRef = useRef<{ sig: string; id: number }>({ sig: "", id: 0 });
  if (colorFilterSig !== colorFilterGenRef.current.sig) {
    colorFilterGenRef.current = { sig: colorFilterSig, id: colorFilterGenRef.current.id + 1 };
  }
  const colorSvgFilterId = `ssr-vc-${colorFilterGenRef.current.id}`;

  const activeContextKind:
    | "text" | "media" | "blur" | "highlight" | "colorSegment" | "colorRegion" | "speed" | "click" | "range" | null =
    selectedText
      ? "text"
      : selectedMediaEntry
      ? "media"
      : selectedBlur
      ? "blur"
      : selectedHighlight
      ? "highlight"
      : selectedColorSegment
      ? "colorSegment"
      : selectedColorRegion
      ? "colorRegion"
      : selectedSpeed
      ? "speed"
      : selectedClick
      ? "click"
      : selRange
      ? "range"
      : null;
  activeContextKindRef.current = activeContextKind;

  const activeContextLabel =
    activeContextKind === "text"
      ? `Chữ: ${selectedText?.text.trim() || "(trống)"}`
      : activeContextKind === "media"
      ? `${selectedMediaEntry?.o.kind === "video" ? "Video" : "Ảnh"}: ${selectedMediaEntry?.o.name ?? ""}`
      : activeContextKind === "blur"
      ? `Vùng mờ (${selectedBlur?.mode === "pixelate" ? "Pixelate" : "Blur"})`
      : activeContextKind === "highlight"
      ? "Vùng nổi bật"
      : activeContextKind === "colorSegment"
      ? `Đoạn màu (${colorPresetLabel(selectedColorSegment?.preset ?? "none")})`
      : activeContextKind === "colorRegion"
      ? `Vùng lọc màu (${colorPresetLabel(selectedColorRegion?.preset ?? "none")})`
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
    ? `${safeCssUrl(convertFileSrc(bgImagePath))} center / cover no-repeat`
    : activeWovenBg
    ? `${safeCssUrl(activeWovenBg.src)} center / cover no-repeat`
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

  function openLeftTab(tab: LeftTabId) {
    if (leftTab === tab && !leftCollapsed) {
      setLeftCollapsed(true);
    } else {
      setLeftTab(tab);
      setLeftCollapsed(false);
    }
  }

  function openHelp(topicId?: string) {
    setHelpState({ open: true, topicId: topicId ?? "record" });
  }

  // ── DaVinci Resolve Timeline Ops: Copy / Paste / Duplicate / Paste Attributes / Drag ──
  function getSelectedClipboard(): TimelineClipboard | null {
    if (selectedText) return { kind: "text", item: { ...selectedText } };
    if (selectedMediaEntry) return { kind: "media", item: { ...selectedMediaEntry.o } };
    if (selectedBlur) return { kind: "blur", item: { ...selectedBlur } };
    if (selectedHighlight) return { kind: "highlight", item: { ...selectedHighlight } };
    if (selectedColorSegment) return { kind: "colorSegment", item: { ...selectedColorSegment } };
    if (selectedColorRegion) return { kind: "colorRegion", item: { ...selectedColorRegion } };
    if (selectedSpeed) return { kind: "speed", item: { ...selectedSpeed } };
    if (selectedClick) return { kind: "click", item: { ...selectedClick } };
    return null;
  }

  function getClipboardFor(kind: TimelineItemKind, id: number | null, clickEvent?: CursorEvent): TimelineClipboard | null {
    if (kind === "click") {
      const target = clickEvent ?? selectedClick;
      return target ? { kind: "click", item: { ...target } } : null;
    }
    if (id === null) return null;
    if (kind === "text") {
      const o = textOverlays.find((x) => x.id === id);
      return o ? { kind: "text", item: { ...o } } : null;
    }
    if (kind === "media") {
      const o = mediaOverlays.find((x) => x.id === id);
      return o ? { kind: "media", item: { ...o } } : null;
    }
    if (kind === "blur") {
      const o = blurRegions.find((x) => x.id === id);
      return o ? { kind: "blur", item: { ...o } } : null;
    }
    if (kind === "highlight") {
      const o = highlightRegions.find((x) => x.id === id);
      return o ? { kind: "highlight", item: { ...o } } : null;
    }
    if (kind === "colorSegment") {
      const o = colorSegments.find((x) => x.id === id);
      return o ? { kind: "colorSegment", item: { ...o } } : null;
    }
    if (kind === "colorRegion") {
      const o = colorRegions.find((x) => x.id === id);
      return o ? { kind: "colorRegion", item: { ...o } } : null;
    }
    if (kind === "speed") {
      const o = speedSegments.find((x) => x.id === id);
      return o ? { kind: "speed", item: { ...o } } : null;
    }
    return null;
  }

  function copySelectedItem(override?: TimelineClipboard | null) {
    const entry = override ?? getSelectedClipboard();
    if (!entry) {
      setStatus({ text: "Chọn một mục trên timeline hoặc preview trước khi sao chép.", tone: "idle" });
      return;
    }
    setClipboard(entry);
    setStatus({
      text: `Đã sao chép ${timelineKindLabel(entry.kind)} (Ctrl+V để dán tại playhead · Alt+V để dán thuộc tính).`,
      tone: "ok",
    });
  }

  function insertClonedEntry(entry: TimelineClipboard, targetStart: number, verb: string) {
    const newId = Date.now() + Math.floor(Math.random() * 10000);
    if (entry.kind === "click") {
      const maxT = duration > 0 ? duration : Math.max(targetStart, entry.item.t / 1000 + 0.5);
      const tSec = clampNum(targetStart, 0, maxT);
      const pt: CursorEvent = { ...entry.item, t: Math.round(tSec * 1000), kind: "click" };
      setEvents((prev) => [...prev, pt].sort((a, b) => a.t - b.t));
      selectClick(pt);
      seekTo(tSec);
      setStatus({ text: `${verb} mốc click/zoom tại ${fmtTimecode(tSec)} (giữ nguyên X/Y).`, tone: "ok" });
      return;
    }
    if (entry.kind === "text") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) return;
      setTextOverlays((prev) => [...prev, copy]);
      selectText(copy.id);
      seekTo(copy.start);
      setStatus({ text: `${verb} chữ tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)}.`, tone: "ok" });
      return;
    }
    if (entry.kind === "media") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) return;
      setMediaOverlays((prev) => [...prev, copy]);
      selectMedia(copy.id);
      seekTo(copy.start);
      setStatus({ text: `${verb} ảnh/video tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)}.`, tone: "ok" });
      return;
    }
    if (entry.kind === "blur") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) return;
      setBlurRegions((prev) => [...prev, copy].sort((a, b) => a.start - b.start));
      selectBlur(copy.id);
      seekTo(copy.start);
      setStatus({ text: `${verb} vùng mờ tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)}.`, tone: "ok" });
      return;
    }
    if (entry.kind === "highlight") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) return;
      setHighlightRegions((prev) => [...prev, copy].sort((a, b) => a.start - b.start));
      selectHighlight(copy.id);
      seekTo(highlightPreviewTime(copy));
      setStatus({ text: `${verb} vùng nổi bật tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)}.`, tone: "ok" });
      return;
    }
    if (entry.kind === "colorRegion") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) return;
      setColorRegions((prev) => [...prev, copy]);
      selectColorRegion(copy.id);
      seekTo(copy.start);
      setStatus({ text: `${verb} vùng lọc màu tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)}.`, tone: "ok" });
      return;
    }
    if (entry.kind === "speed") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) {
        setStatus({ text: "Không đủ khoảng trống trong thời lượng video để đặt đoạn tốc độ.", tone: "err" });
        return;
      }
      const next = normalizeSpeedSegments([...speedSegments, copy]);
      setSpeedSegments(next);
      const mid = (copy.start + copy.end) / 2;
      const placed = next.find((o) => mid >= o.start && mid < o.end);
      selectSpeed(placed?.id ?? copy.id);
      seekTo(copy.start);
      setStatus({
        text: `${verb} đoạn tốc độ ${copy.speed}× tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)} (tự cắt gọn phần chồng nếu có).`,
        tone: "ok",
      });
      return;
    }
    if (entry.kind === "colorSegment") {
      const copy = cloneTimedItem(entry.item, targetStart, duration, newId);
      if (!copy) {
        setStatus({ text: "Không đủ khoảng trống trong thời lượng video để đặt đoạn màu.", tone: "err" });
        return;
      }
      const next = normalizeColorSegments([...colorSegments, copy]);
      setColorSegments(next);
      const mid = (copy.start + copy.end) / 2;
      const placed = next.find((o) => mid >= o.start && mid < o.end);
      selectColorSegment(placed?.id ?? copy.id);
      seekTo(copy.start);
      setStatus({
        text: `${verb} đoạn màu tại ${fmtTimecode(copy.start)}–${fmtTimecode(copy.end)} (tự cắt gọn phần chồng nếu có).`,
        tone: "ok",
      });
    }
  }

  function pasteClipboardAtPlayhead() {
    if (!clipboard) {
      setStatus({ text: "Clipboard trống — bấm Ctrl+C trên một mục trước khi dán.", tone: "idle" });
      return;
    }
    insertClonedEntry(clipboard, time, "Đã dán");
  }

  function duplicateSelectedItem(override?: TimelineClipboard | null) {
    const entry = override ?? getSelectedClipboard();
    if (!entry) {
      setStatus({ text: "Chọn một mục để nhân đôi (Ctrl+D).", tone: "idle" });
      return;
    }
    if (entry.kind === "click") {
      const nextT = Math.min(duration > 0 ? duration : entry.item.t / 1000 + 0.5, entry.item.t / 1000 + 0.5);
      insertClonedEntry(entry, nextT, "Đã nhân đôi");
      return;
    }
    const len = Math.max(0.1, entry.item.end - entry.item.start);
    const afterEnd = entry.item.end;
    const fitsAfter = duration <= 0 || afterEnd + 0.1 <= duration;
    const targetStart = fitsAfter ? afterEnd : Math.max(0, entry.item.start - len);
    insertClonedEntry(entry, targetStart, "Đã nhân đôi");
  }

  function openPasteAttributesModal(targetOverride?: TimelineClipboard | null) {
    const target = targetOverride ?? getSelectedClipboard();
    if (!clipboard) {
      setStatus({ text: "Chưa sao chép mục nguồn — chọn mục mẫu rồi bấm Ctrl+C trước.", tone: "idle" });
      return;
    }
    if (!target) {
      setStatus({ text: "Chọn mục đích cùng loại rồi bấm Alt+V để dán thuộc tính.", tone: "idle" });
      return;
    }
    if (clipboard.kind !== target.kind) {
      setStatus({
        text: `Không thể dán thuộc tính từ ${timelineKindLabel(clipboard.kind)} sang ${timelineKindLabel(target.kind)} — hãy chọn mục cùng loại.`,
        tone: "err",
      });
      return;
    }
    setPasteAttrModal({
      kind: target.kind,
      selectedGroups: defaultSelectedAttributeGroups(target.kind),
    });
  }

  function applyPasteAttributes() {
    if (!pasteAttrModal || !clipboard) return;
    const target = getSelectedClipboard();
    if (!target || target.kind !== clipboard.kind) {
      setPasteAttrModal(null);
      return;
    }
    const res = pasteAttributesToTarget(clipboard, target, pasteAttrModal.selectedGroups);
    if (!res) {
      setPasteAttrModal(null);
      return;
    }
    if (res.kind === "text") {
      setTextOverlays((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
    } else if (res.kind === "media") {
      setMediaOverlays((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
    } else if (res.kind === "blur") {
      setBlurRegions((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
    } else if (res.kind === "highlight") {
      setHighlightRegions((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
    } else if (res.kind === "speed") {
      setSpeedSegments((prev) => normalizeSpeedSegments(prev.map((x) => (x.id === res.item.id ? res.item : x))));
    } else if (res.kind === "colorSegment") {
      setColorSegments((prev) => normalizeColorSegments(prev.map((x) => (x.id === res.item.id ? res.item : x))));
    } else if (res.kind === "colorRegion") {
      setColorRegions((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
    } else if (res.kind === "click" && selectedClick) {
      patchSelectedClick({ x: res.item.x, y: res.item.y });
    }
    setPasteAttrModal(null);
    setStatus({
      text: `Đã dán thuộc tính sang ${timelineKindLabel(res.kind)} (giữ nguyên thời điểm & độ dài). Ctrl+Z để hoàn tác.`,
      tone: "ok",
    });
  }

  function deleteSelectedObject() {
    const kind = activeContextKindRef.current;
    if (kind === "text" && selectedTextId !== null) {
      setTextOverlays((prev) => prev.filter((x) => x.id !== selectedTextId));
      selectText(null);
    } else if (kind === "media" && selectedMediaId !== null) {
      setMediaOverlays((prev) => prev.filter((x) => x.id !== selectedMediaId));
      selectMedia(null);
    } else if (kind === "blur" && selectedBlurId !== null) {
      setBlurRegions((prev) => prev.filter((x) => x.id !== selectedBlurId));
      selectBlur(null);
    } else if (kind === "highlight" && selectedHighlightId !== null) {
      setHighlightRegions((prev) => prev.filter((x) => x.id !== selectedHighlightId));
      selectHighlight(null);
    } else if (kind === "colorSegment" && selectedColorSegmentId !== null) {
      setColorSegments((prev) => prev.filter((x) => x.id !== selectedColorSegmentId));
      selectColorSegment(null);
    } else if (kind === "colorRegion" && selectedColorRegionId !== null) {
      setColorRegions((prev) => prev.filter((x) => x.id !== selectedColorRegionId));
      selectColorRegion(null);
    } else if (kind === "speed" && selectedSpeedId !== null) {
      setSpeedSegments((prev) => prev.filter((x) => x.id !== selectedSpeedId));
      selectSpeed(null);
    } else if (kind === "click" && selectedClick) {
      deleteSelectedClick();
    } else if (kind === "range" && selRange) {
      deleteSelectedSegmentRef.current();
    }
  }

  copySelectedRef.current = () => copySelectedItem();
  pasteClipboardRef.current = pasteClipboardAtPlayhead;
  duplicateSelectedRef.current = () => duplicateSelectedItem();
  openPasteAttributesRef.current = () => openPasteAttributesModal();
  deleteSelectedObjectRef.current = deleteSelectedObject;

  function collectSnapPoints(excludeKind?: TimelineItemKind, excludeId?: number): number[] {
    const pts: number[] = [0, time, activeTrimStart, activeTrimEnd, ...splitPoints];
    for (const c of cutRanges) pts.push(c.start, c.end);
    for (const o of textOverlays) if (!(excludeKind === "text" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of mediaOverlays) if (!(excludeKind === "media" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of blurRegions) if (!(excludeKind === "blur" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of highlightRegions) if (!(excludeKind === "highlight" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of colorSegments) if (!(excludeKind === "colorSegment" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of colorRegions) if (!(excludeKind === "colorRegion" && o.id === excludeId)) pts.push(o.start, o.end);
    for (const o of speedSegments) if (!(excludeKind === "speed" && o.id === excludeId)) pts.push(o.start, o.end);
    return pts;
  }

  function selectTimelineItem(kind: TimelineItemKind, id: number, clickTarget?: CursorEvent) {
    if (kind === "text") selectText(id);
    else if (kind === "media") selectMedia(id);
    else if (kind === "blur") selectBlur(id);
    else if (kind === "highlight") selectHighlight(id);
    else if (kind === "colorSegment") selectColorSegment(id);
    else if (kind === "colorRegion") selectColorRegion(id);
    else if (kind === "speed") selectSpeed(id);
    else if (kind === "click" && clickTarget) selectClick(clickTarget);
  }

  function startTimelineBlockDrag(
    e: ReactPointerEvent<HTMLElement>,
    opts: {
      kind: TimelineItemKind;
      id: number;
      clickTarget?: CursorEvent;
      mode: "move" | "trim-start" | "trim-end";
      start: number;
      end: number;
      label: string;
    }
  ) {
    if (e.button !== 0 || duration <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectTimelineItem(opts.kind, opts.id, opts.clickTarget);
    const isAltDuplicate = opts.mode === "move" && e.altKey;
    const init = {
      kind: opts.kind,
      id: opts.id,
      clickTarget: opts.clickTarget,
      mode: opts.mode,
      isAltDuplicate,
      origStart: opts.start,
      origEnd: opts.end,
      curStart: opts.start,
      curEnd: opts.end,
      snappedTo: null as number | null,
      startClientX: e.clientX,
      moved: false,
      label: opts.label,
    };
    tlBlockDragRef.current = init;
    setTlBlockDrag(init);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveTimelineBlockDrag(e: ReactPointerEvent<HTMLElement>) {
    const d = tlBlockDragRef.current;
    if (!d || duration <= 0) return;
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.width - LANE_LABEL_W);
    const dxPx = e.clientX - d.startClientX;
    if (!d.moved && Math.abs(dxPx) < 3) return;
    const deltaSec = (dxPx / usable) * duration;
    const snapThresholdSec = (9 / usable) * duration;
    const isAlt = d.mode === "move" ? (d.isAltDuplicate || e.altKey) : false;
    const snapPts = collectSnapPoints(isAlt ? undefined : d.kind, isAlt ? undefined : d.id);

    let nextStart = d.origStart;
    let nextEnd = d.origEnd;
    let snappedTo: number | null = null;
    if (d.kind === "click") {
      const raw = clampNum(d.origStart + deltaSec, 0, duration);
      const sn = snapTime(raw, snapPts, snapThresholdSec, snapEnabled);
      nextStart = Math.round(clampNum(sn.time, 0, duration) * 1000) / 1000;
      nextEnd = nextStart;
      snappedTo = sn.snappedTo;
    } else {
      const res = computeDraggedSpan(
        d.mode,
        d.origStart,
        d.origEnd,
        deltaSec,
        duration,
        snapPts,
        snapThresholdSec,
        snapEnabled,
        0.1
      );
      nextStart = res.start;
      nextEnd = res.end;
      snappedTo = res.snappedTo;
    }
    const updated = {
      ...d,
      isAltDuplicate: isAlt,
      curStart: nextStart,
      curEnd: nextEnd,
      snappedTo,
      moved: true,
    };
    tlBlockDragRef.current = updated;
    setTlBlockDrag(updated);
  }

  function endTimelineBlockDrag(cancelled = false) {
    const d = tlBlockDragRef.current;
    tlBlockDragRef.current = null;
    setTlBlockDrag(null);
    if (!d || cancelled) return;
    if (!d.moved) {
      // Click thuần: seek vào mục (với highlight: seek qua fade-in để thấy ngay hiệu ứng — P1-1).
      if (d.kind === "highlight") {
        seekTo(highlightPreviewTime({ start: d.origStart, end: d.origEnd }));
      } else {
        seekTo(d.origStart);
      }
      return;
    }
    // Alt/Option + kéo: tạo bản sao ở vị trí thả, giữ nguyên mục gốc!
    if (d.isAltDuplicate) {
      const entry = getClipboardFor(d.kind, d.id, d.clickTarget);
      if (entry) {
        insertClonedEntry(entry, d.curStart, "Đã nhân đôi (Alt+kéo)");
      }
      return;
    }
    // Di chuyển / trim chính mục đang kéo:
    if (d.kind === "click" && d.clickTarget) {
      const movedPt: CursorEvent = { ...d.clickTarget, t: Math.round(d.curStart * 1000) };
      setEvents((prev) =>
        prev.map((ev) => (ev === d.clickTarget ? movedPt : ev)).sort((a, b) => a.t - b.t)
      );
      selectClick(movedPt);
      seekTo(d.curStart);
      return;
    }
    if (d.kind === "text") {
      patchText(d.id, { start: d.curStart, end: d.curEnd });
    } else if (d.kind === "media") {
      patchMedia(d.id, { start: d.curStart, end: d.curEnd });
    } else if (d.kind === "blur") {
      patchBlur(d.id, { start: d.curStart, end: d.curEnd });
    } else if (d.kind === "highlight") {
      patchHighlight(d.id, { start: d.curStart, end: d.curEnd });
    } else if (d.kind === "colorRegion") {
      patchColorRegion(d.id, { start: d.curStart, end: d.curEnd });
    } else if (d.kind === "speed") {
      const orig = speedSegments.find((x) => x.id === d.id);
      if (orig) {
        const updated = { ...orig, start: d.curStart, end: d.curEnd };
        const next = normalizeSpeedSegments([...speedSegments.filter((x) => x.id !== d.id), updated]);
        setSpeedSegments(next);
        const mid = (d.curStart + d.curEnd) / 2;
        selectSpeed(next.find((o) => mid >= o.start && mid < o.end)?.id ?? d.id);
      }
    } else if (d.kind === "colorSegment") {
      const orig = colorSegments.find((x) => x.id === d.id);
      if (orig) {
        const updated = { ...orig, start: d.curStart, end: d.curEnd };
        const next = normalizeColorSegments([...colorSegments.filter((x) => x.id !== d.id), updated]);
        setColorSegments(next);
        const mid = (d.curStart + d.curEnd) / 2;
        selectColorSegment(next.find((o) => mid >= o.start && mid < o.end)?.id ?? d.id);
      }
    }
  }

  function openTimelineContextMenu(
    e: React.MouseEvent,
    kind: TimelineItemKind,
    id: number | null,
    clickEvent?: CursorEvent
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (id !== null || clickEvent) selectTimelineItem(kind, id ?? 0, clickEvent);
    const menuW = 196;
    const menuH = 190;
    const x = Math.min(window.innerWidth - menuW - 8, Math.max(8, e.clientX));
    const y = Math.min(window.innerHeight - menuH - 8, Math.max(8, e.clientY));
    setTlContextMenu({ x, y, kind, id, clickEvent });
  }

  function renderColorSegmentDetail(o: ColorSegment) {
    return (
      <div className="text-detail">
        <div className="text-times">
          <label>
            Bắt đầu (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              max={Math.max(0, o.end - 0.1)}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) => {
                const v = Math.max(0, Math.min(o.end - 0.1, Number(e.target.value) || 0));
                patchColorSegment(o.id, { start: v });
              }}
            />
          </label>
          <label>
            Kết thúc (s)
            <input
              type="number"
              className="pro-input small"
              min={o.start + 0.1}
              max={duration || 9999}
              step={0.1}
              value={Number(o.end.toFixed(1))}
              onChange={(e) => {
                const v = Math.max(
                  o.start + 0.1,
                  Math.min(duration || 9999, Number(e.target.value) || o.start + 0.5)
                );
                patchColorSegment(o.id, { end: v });
              }}
            />
          </label>
        </div>
        <p className="hint-text" style={{ marginTop: 0 }}>
          Trong đoạn này, bộ lọc bên dưới <b>ghi đè</b> bộ lọc toàn video (không cộng dồn).
        </p>
        <ColorGradeControls
          title="Màu đoạn thời gian"
          grade={{
            preset: o.preset,
            brightness: o.brightness,
            contrast: o.contrast,
            saturation: o.saturation,
            temperature: o.temperature,
          }}
          onChange={(next) => patchColorSegment(o.id, next)}
          onHelp={() => openHelp("color")}
        />
      </div>
    );
  }

  function renderColorRegionDetail(o: ColorRegion) {
    return (
      <div className="text-detail">
        <div className="text-times">
          <label>
            Bắt đầu (s)
            <input
              type="number"
              className="pro-input small"
              min={0}
              max={Math.max(0, o.end - 0.1)}
              step={0.1}
              value={Number(o.start.toFixed(1))}
              onChange={(e) => {
                const v = Math.max(0, Math.min(o.end - 0.1, Number(e.target.value) || 0));
                patchColorRegion(o.id, { start: v });
              }}
            />
          </label>
          <label>
            Kết thúc (s)
            <input
              type="number"
              className="pro-input small"
              min={o.start + 0.1}
              max={duration || 9999}
              step={0.1}
              value={Number(o.end.toFixed(1))}
              onChange={(e) => {
                const v = Math.max(
                  o.start + 0.1,
                  Math.min(duration || 9999, Number(e.target.value) || o.start + 0.5)
                );
                patchColorRegion(o.id, { end: v });
              }}
            />
          </label>
        </div>
        <p className="hint-text" style={{ marginTop: 0 }}>
          Áp dụng bên trong vùng khoanh trên kết quả toàn video/đoạn; bám nội dung khi zoom/pan.
        </p>
        <ColorGradeControls
          title="Màu vùng khoanh"
          grade={{
            preset: o.preset,
            brightness: o.brightness,
            contrast: o.contrast,
            saturation: o.saturation,
            temperature: o.temperature,
          }}
          onChange={(next) => patchColorRegion(o.id, next)}
          onHelp={() => openHelp("color")}
        />
      </div>
    );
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
          <button
            className="mini-btn"
            title={o.path}
            onClick={() => void relocateMedia(o)}
          >
            Chọn lại file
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
            className={"tb-icon-btn" + (helpState.open ? " on" : "")}
            title="Hướng dẫn sử dụng & Phím tắt (?)"
            aria-label="Trợ giúp"
            onClick={() => openHelp()}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </button>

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
            title="Mở bảng xuất MP4 / GIF"
            onClick={() => setShowExportModal(true)}
            disabled={countdownStage !== "idle"}
          >
            {busy && exportProgress !== null ? (
              <span className="spinner" />
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            )}
            <span>
              {busy && exportProgress !== null
                ? `Xuất ${Math.round(exportProgress)}%`
                : "Xuất"}
            </span>
          </button>
        </div>
      </header>

      {/* WORKSPACE: [LEFT RAIL] [LEFT DRAWER?] [CENTER] [RIGHT INSPECTOR?] */}
      <div className="workspace" style={{ gridTemplateColumns: workspaceCols }}>
        {/* LEFT ICON RAIL — đúng 5 nhóm duy nhất: Quay / Thêm / Màu / Khung / Lớp */}
        <nav className="left-rail" aria-label="Công cụ chính">
          <div className="rail-top">
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "record" ? " on" : "")}
              title="Màn hình quay, ROI, đếm ngược, zoom theo chuột, con trỏ và keycap"
              onClick={() => openLeftTab("record")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="20" height="14" rx="2.5" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
              <span>Quay</span>
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "add" ? " on" : "")}
              title="Thêm chữ, ảnh/video, vùng nổi bật, vùng mờ, mốc zoom, đoạn/vùng màu"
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
              className={"rail-btn" + (!leftCollapsed && leftTab === "color" ? " on" : "")}
              title="Bộ lọc màu toàn video (Sáng, Tương phản, Bão hòa, Ấm/lạnh, Preset)"
              onClick={() => openLeftTab("color")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 3a9 9 0 0 0 0 18V3z" fill="currentColor" fillOpacity="0.18" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>Màu</span>
              {!isColorGradeIdentity(colorFilter) && <span className="rail-dot" />}
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "frame" ? " on" : "")}
              title="Phong cách, tỉ lệ khung, nền, lề, bo góc, bóng đổ và tốc độ toàn video"
              onClick={() => openLeftTab("frame")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <rect x="7" y="7" width="10" height="10" rx="1.5" />
              </svg>
              <span>Khung</span>
            </button>
            <button
              className={"rail-btn" + (!leftCollapsed && leftTab === "layers" ? " on" : "")}
              title="Danh sách đối tượng theo thời gian (bấm để chọn và chỉnh ở Inspector bên phải)"
              onClick={() => openLeftTab("layers")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="12 2 2 7 12 12 22 7 12 2" />
                <polyline points="2 17 12 22 22 17" />
                <polyline points="2 12 12 17 22 12" />
              </svg>
              <span>Lớp</span>
              {totalObjects > 0 && <span className="rail-badge">{totalObjects}</span>}
            </button>
          </div>

          <div className="rail-bottom">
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
                  {leftTab === "record"
                    ? "Quay, Zoom & Con trỏ"
                    : leftTab === "add"
                    ? "Thêm vào video"
                    : leftTab === "color"
                    ? "Màu & Bộ lọc"
                    : leftTab === "frame"
                    ? "Khung, Nền & Tốc độ"
                    : "Danh sách lớp"}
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
                {/* TAB 1: QUAY — nguồn quay, ROI, đếm ngược, zoom theo chuột, con trỏ, keycap */}
                {leftTab === "record" && (
                  <>
                    <div className="panel-section">
                      <div className="ctrl-head" style={{ marginBottom: 6 }}>
                        <span className="insp-title inline" style={{ marginBottom: 0 }}>
                          Màn hình & Vùng quay
                          <button
                            type="button"
                            className="inline-help-btn"
                            title="Hướng dẫn quay màn hình & ROI"
                            onClick={() => openHelp("record")}
                          >
                            ?
                          </button>
                        </span>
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
                        <div className="sub-group">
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
                        </div>
                      )}
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={countdownEnabled}
                          disabled={recording || countdownStage !== "idle"}
                          onChange={(e) => setCountdownEnabled(e.target.checked)}
                        />
                        <span>Đếm ngược 3-2-1 trước khi quay</span>
                      </label>
                    </div>

                    <div className="panel-section">
                      <div className="ctrl-head" style={{ marginBottom: 6 }}>
                        <span className="insp-title inline" style={{ marginBottom: 0 }}>
                          Zoom theo chuột
                          <button
                            type="button"
                            className="inline-help-btn"
                            title="Hướng dẫn Zoom theo chuột & mốc zoom X/Y"
                            onClick={() => openHelp("zoom")}
                          >
                            ?
                          </button>
                        </span>
                        <span className="ctrl-val">
                          {mouseZoomEnabled ? `${zoom.toFixed(2)}× · ${clusters.length} cụm` : "Tắt"}
                        </span>
                      </div>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={mouseZoomEnabled}
                          disabled={recording || countdownStage !== "idle"}
                          onChange={(e) => setMouseZoomEnabled(e.target.checked)}
                        />
                        <span>Tự động zoom &amp; lia theo cú click</span>
                      </label>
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
                        <button
                          type="button"
                          className="advanced-toggle"
                          onClick={() => setShowCameraDetails((v) => !v)}
                        >
                          <span>{showCameraDetails ? "▾" : "▸"} Chi tiết camera</span>
                          <span className="ctrl-val">{Math.round(stability * 100)}% ổn định</span>
                        </button>
                        {showCameraDetails && (
                          <div className="advanced-box">
                            <SliderRow
                              label="Độ ổn định camera"
                              valueText={`${Math.round(stability * 100)}%`}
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
                        )}
                      </div>
                    </div>

                    <div className="panel-section">
                      <div className="ctrl-head" style={{ marginBottom: 6 }}>
                        <span className="insp-title inline" style={{ marginBottom: 0 }}>
                          Con trỏ &amp; Vòng click
                        </span>
                        <span className="ctrl-val">{cursorStyleDef.label}</span>
                      </div>
                      <div className="seg-grid cols-4" style={{ marginBottom: 10 }}>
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
                      <SliderRow
                        label="Cỡ con trỏ"
                        valueText={`${Math.round(cursorSize * 100)}%`}
                        min={0.6}
                        max={2}
                        step={0.1}
                        value={cursorSize}
                        onChange={setCursorSize}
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
                          <span>Màu vòng click</span>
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
                      <button
                        type="button"
                        className="advanced-toggle"
                        onClick={() => setShowCursorDetails((v) => !v)}
                      >
                        <span>{showCursorDetails ? "▾" : "▸"} Tùy chọn con trỏ nâng cao</span>
                        <span className="ctrl-val">{Math.round(smoothing * 100)}% mượt</span>
                      </button>
                      {showCursorDetails && (
                        <div className="advanced-box">
                          <SliderRow
                            label="Làm mượt quỹ đạo chuột"
                            valueText={`${Math.round(smoothing * 100)}%`}
                            min={0}
                            max={1}
                            step={0.05}
                            value={smoothing}
                            onChange={setSmoothing}
                          />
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
                            <span>Ẩn chuột khi đứng yên &gt;1.2s</span>
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="panel-section">
                      <div className="insp-title">Phím tắt trên video (Keycap)</div>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={keystrokesEnabled}
                          onChange={(e) => setKeystrokesEnabled(e.target.checked)}
                        />
                        <span>Ghi &amp; hiện tổ hợp phím (Ctrl/Alt)</span>
                      </label>
                      {keystrokesEnabled && (
                        <div style={{ marginTop: 8 }}>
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
                      {keyEventCount > 0 && (
                        <p className="hint-text">Bản ghi này có {keyEventCount} tổ hợp phím.</p>
                      )}
                    </div>
                  </>
                )}

                {/* TAB 2: THÊM — chèn đối tượng theo thời điểm tại playhead / vùng chọn */}
                {leftTab === "add" && (
                  <div className="panel-section">
                    <div className="insp-title">Chèn tại {fmtTimecode(time)}</div>
                    <div className="add-stack">
                      <button className="add-card" disabled={!videoUrl} onClick={addTextOverlay}>
                        <div className="add-card-icon text-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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

                      <button className="add-card" disabled={!videoUrl} onClick={() => void addMediaOverlay()}>
                        <div className="add-card-icon media-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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

                      <button className="add-card" disabled={!videoUrl} onClick={startDrawingHighlight}>
                        <div className="add-card-icon highlight-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 9V5a1 1 0 0 1 1-1h4" />
                            <path d="M15 4h4a1 1 0 0 1 1 1v4" />
                            <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
                            <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
                            <rect x="9" y="9" width="6" height="6" rx="1" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Vùng nổi bật</b>
                          <span>Khoanh vùng rõ nét, phủ tối/mờ nền</span>
                        </div>
                      </button>

                      <button className="add-card" disabled={!videoUrl} onClick={addBlurRegion}>
                        <div className="add-card-icon blur-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="3" strokeDasharray="3 3" />
                            <circle cx="12" cy="12" r="3" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Vùng mờ (Blur/Pixelate)</b>
                          <span>Che mật khẩu &amp; dữ liệu nhạy cảm</span>
                        </div>
                      </button>

                      <button className="add-card" disabled={!videoUrl || duration <= 0} onClick={addZoomPoint}>
                        <div className="add-card-icon zoom-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="11" cy="11" r="7" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                            <line x1="11" y1="8" x2="11" y2="14" />
                            <line x1="8" y1="11" x2="14" y2="11" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Mốc zoom / click</b>
                          <span>Tạo điểm nhấn camera tại playhead</span>
                        </div>
                      </button>

                      <button className="add-card" disabled={!videoUrl || duration <= 0} onClick={() => addColorSegment("vivid")}>
                        <div className="add-card-icon color-seg-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="6" width="18" height="12" rx="2" />
                            <line x1="9" y1="6" x2="9" y2="18" />
                            <line x1="15" y1="6" x2="15" y2="18" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Đoạn lọc màu</b>
                          <span>Ghi đè màu toàn video theo khoảng thời gian</span>
                        </div>
                      </button>

                      <button className="add-card" disabled={!videoUrl} onClick={startDrawingColorRegion}>
                        <div className="add-card-icon color-reg-ic">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="8" />
                            <path d="M12 4a8 8 0 0 0 0 16V4z" fill="currentColor" fillOpacity="0.2" />
                          </svg>
                        </div>
                        <div className="add-card-body">
                          <b>Vùng khoanh lọc màu</b>
                          <span>Chỉnh sáng/màu riêng cho 1 vùng màn hình</span>
                        </div>
                      </button>
                    </div>
                    {!videoUrl ? (
                      <p className="hint-text">Quay màn hình hoặc nạp video trước để chèn đối tượng.</p>
                    ) : (
                      <p className="hint-text">
                        Mẹo: kéo-thả ảnh, video hoặc file .ssrproj trực tiếp vào cửa sổ để chèn nhanh.
                      </p>
                    )}
                  </div>
                )}

                {/* TAB 3: MÀU — bộ lọc màu toàn video + preset */}
                {leftTab === "color" && (
                  <div className="panel-section">
                    <ColorGradeControls
                      title="Màu toàn video"
                      grade={colorFilter}
                      onChange={setColorFilter}
                      onHelp={() => openHelp("color")}
                    />
                    <p className="hint-text">
                      Chỉ tác động hình video nguồn (không đổi màu nền canvas, chữ, con trỏ hay ảnh/video chèn).
                    </p>
                    <p className="hint-text">
                      Muốn chỉnh màu theo <b>đoạn thời gian</b> hoặc <b>vùng khoanh màn hình</b>? Mở tab <b>Thêm</b> → <b>Đoạn lọc màu</b> / <b>Vùng khoanh lọc màu</b>.
                    </p>
                  </div>
                )}

                {/* TAB 4: KHUNG — phong cách, tỉ lệ khung, nền, lề, bo góc, bóng đổ, tốc độ toàn video */}
                {leftTab === "frame" && (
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
                              title={`${preset.name} — áp nhanh nền, lề, bo góc, zoom và con trỏ`}
                              onClick={() => applyLookPreset(preset)}
                            >
                              <span>{preset.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="panel-section">
                      <div className="ctrl-head" style={{ marginBottom: 6 }}>
                        <span className="insp-title inline" style={{ marginBottom: 0 }}>Tỉ lệ khung hình</span>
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
                      <div className="bg-group-label">Gradient &amp; Màu đơn</div>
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
                    </div>

                    <div className="panel-section">
                      <div className="insp-title">Lề, Bo góc &amp; Bóng đổ</div>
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

                    <div className="panel-section">
                      <div className="ctrl-head" style={{ marginBottom: 6 }}>
                        <span className="insp-title inline" style={{ marginBottom: 0 }}>Tốc độ phát toàn video</span>
                        <span className="ctrl-val">{globalSpeed}×</span>
                      </div>
                      <div className="seg-grid cols-5" style={{ marginBottom: 8 }}>
                        {SPEED_PRESETS.map((v) => (
                          <button
                            key={v}
                            className={"seg-btn" + (Math.abs(globalSpeed - v) < 0.001 ? " on" : "")}
                            onClick={() => setGlobalSpeed(v)}
                          >
                            {v}×
                          </button>
                        ))}
                      </div>
                      <SliderRow
                        label="Tùy chỉnh tốc độ"
                        valueText={`${globalSpeed}×`}
                        min={0.5}
                        max={4}
                        step={0.05}
                        value={globalSpeed}
                        onChange={(v) => setGlobalSpeed(clampSpeed(Math.round(v * 100) / 100))}
                      />
                    </div>
                  </>
                )}

                {/* TAB 5: LỚP — danh sách gọn theo thời gian; bấm mục mở Inspector bên phải (KHÔNG lặp form sửa) */}
                {leftTab === "layers" && (
                  <>
                    <div className="layers-hint">
                      Bấm một lớp để chọn và chỉnh thuộc tính ở Inspector bên phải.
                    </div>

                    {/* Chữ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, text: !g.text }))}
                        >
                          <span className={"obj-chev" + (objGroups.text ? " open" : "")}>▸</span>
                          <span>Chữ</span>
                          <span className="obj-count">{textOverlays.length}</span>
                        </button>
                      </div>
                      {objGroups.text && (
                        <div className="obj-group-body">
                          {textOverlays.length === 0 ? (
                            <p className="hint-text">Chưa có chữ.</p>
                          ) : (
                            [...textOverlays]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => (
                                <button
                                  key={o.id}
                                  className={"layer-row" + (selectedTextId === o.id ? " on" : "")}
                                  onClick={() => {
                                    selectText(o.id);
                                    seekTo(o.start);
                                  }}
                                >
                                  <span className="layer-row-name truncate">{o.text.trim() || "(trống)"}</span>
                                  <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                                </button>
                              ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Ảnh/Video */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, media: !g.media }))}
                        >
                          <span className={"obj-chev" + (objGroups.media ? " open" : "")}>▸</span>
                          <span>Ảnh / Video</span>
                          <span className="obj-count">{mediaOverlays.length}</span>
                        </button>
                      </div>
                      {objGroups.media && (
                        <div className="obj-group-body">
                          {mediaOverlays.length === 0 ? (
                            <p className="hint-text">Chưa có ảnh hoặc video chèn.</p>
                          ) : (
                            mediaOverlays.map((o) => (
                              <button
                                key={o.id}
                                className={"layer-row" + (selectedMediaId === o.id ? " on" : "")}
                                onClick={() => {
                                  selectMedia(o.id);
                                  seekTo(o.start);
                                }}
                              >
                                <span className="layer-row-name truncate">
                                  {o.kind === "video" ? "Video" : "Ảnh"} · {o.name}
                                </span>
                                <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Vùng nổi bật */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, highlight: !g.highlight }))}
                        >
                          <span className={"obj-chev" + (objGroups.highlight ? " open" : "")}>▸</span>
                          <span>Vùng nổi bật</span>
                          <span className="obj-count">{highlightRegions.length}</span>
                        </button>
                      </div>
                      {objGroups.highlight && (
                        <div className="obj-group-body">
                          {highlightRegions.length === 0 ? (
                            <p className="hint-text">Chưa có vùng nổi bật.</p>
                          ) : (
                            [...highlightRegions]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => (
                                <button
                                  key={o.id}
                                  className={"layer-row" + (selectedHighlightId === o.id ? " on" : "")}
                                  onClick={() => {
                                    selectHighlight(o.id);
                                    if (!isHighlightRegionActive(o, time) || highlightFadeAlpha(o, time) < 0.5) {
                                      seekTo(highlightPreviewTime(o));
                                    }
                                  }}
                                >
                                  <span className="layer-row-name truncate">
                                    <span className="layer-swatch" style={{ borderColor: o.borderColor }} />
                                    {o.freezeFrame ? "Đóng băng" : "Nổi bật"}
                                  </span>
                                  <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                                </button>
                              ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Vùng mờ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, blur: !g.blur }))}
                        >
                          <span className={"obj-chev" + (objGroups.blur ? " open" : "")}>▸</span>
                          <span>Vùng mờ</span>
                          <span className="obj-count">{blurRegions.length}</span>
                        </button>
                      </div>
                      {objGroups.blur && (
                        <div className="obj-group-body">
                          {blurRegions.length === 0 ? (
                            <p className="hint-text">Chưa có vùng mờ.</p>
                          ) : (
                            [...blurRegions]
                              .sort((a, b) => a.start - b.start)
                              .map((o) => (
                                <button
                                  key={o.id}
                                  className={"layer-row" + (selectedBlurId === o.id ? " on" : "")}
                                  onClick={() => {
                                    selectBlur(o.id);
                                    seekTo(o.start);
                                  }}
                                >
                                  <span className="layer-row-name truncate">
                                    {o.mode === "pixelate" ? "Pixelate" : "Blur"} · {Math.round(o.strength)}
                                  </span>
                                  <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                                </button>
                              ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Đoạn màu */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, colorSegment: !g.colorSegment }))}
                        >
                          <span className={"obj-chev" + (objGroups.colorSegment ? " open" : "")}>▸</span>
                          <span>Đoạn màu</span>
                          <span className="obj-count">{colorSegments.length}</span>
                        </button>
                      </div>
                      {objGroups.colorSegment && (
                        <div className="obj-group-body">
                          {colorSegments.length === 0 ? (
                            <p className="hint-text">Chưa có đoạn màu.</p>
                          ) : (
                            colorSegments.map((o) => (
                              <button
                                key={o.id}
                                className={"layer-row" + (selectedColorSegmentId === o.id ? " on" : "")}
                                onClick={() => {
                                  selectColorSegment(o.id);
                                  seekTo(o.start);
                                }}
                              >
                                <span className="layer-row-name truncate">{colorPresetLabel(o.preset)}</span>
                                <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Vùng lọc màu */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, colorRegion: !g.colorRegion }))}
                        >
                          <span className={"obj-chev" + (objGroups.colorRegion ? " open" : "")}>▸</span>
                          <span>Vùng lọc màu</span>
                          <span className="obj-count">{colorRegions.length}</span>
                        </button>
                      </div>
                      {objGroups.colorRegion && (
                        <div className="obj-group-body">
                          {colorRegions.length === 0 ? (
                            <p className="hint-text">Chưa có vùng lọc màu.</p>
                          ) : (
                            colorRegions.map((o, idx) => (
                              <button
                                key={o.id}
                                className={"layer-row" + (selectedColorRegionId === o.id ? " on" : "")}
                                onClick={() => {
                                  selectColorRegion(o.id);
                                  if (!isColorRegionActive(o, time)) seekTo(o.start);
                                }}
                              >
                                <span className="layer-row-name truncate">
                                  #{idx + 1} · {colorPresetLabel(o.preset)}
                                </span>
                                <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Đoạn tốc độ */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, speed: !g.speed }))}
                        >
                          <span className={"obj-chev" + (objGroups.speed ? " open" : "")}>▸</span>
                          <span>Đoạn tốc độ</span>
                          <span className="obj-count">{speedSegments.length}</span>
                        </button>
                      </div>
                      {objGroups.speed && (
                        <div className="obj-group-body">
                          {speedSegments.length === 0 ? (
                            <p className="hint-text">Chưa có đoạn tốc độ riêng.</p>
                          ) : (
                            speedSegments.map((o) => (
                              <button
                                key={o.id}
                                className={"layer-row" + (selectedSpeedId === o.id ? " on" : "")}
                                onClick={() => {
                                  selectSpeed(o.id);
                                  seekTo(o.start);
                                }}
                              >
                                <span className="layer-row-name truncate">{o.speed}×</span>
                                <span className="text-row-time">{fmtTimecode(o.start)}–{fmtTimecode(o.end)}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Đoạn đã cắt ripple */}
                    <div className="obj-group">
                      <div className="obj-group-head">
                        <button
                          className="obj-group-toggle"
                          onClick={() => setObjGroups((g) => ({ ...g, cut: !g.cut }))}
                        >
                          <span className={"obj-chev" + (objGroups.cut ? " open" : "")}>▸</span>
                          <span>Đoạn đã cắt</span>
                          <span className="obj-count">{cutRanges.length}</span>
                        </button>
                      </div>
                      {objGroups.cut && (
                        <div className="obj-group-body">
                          {cutRanges.length === 0 ? (
                            <p className="hint-text">Chưa có đoạn cắt ripple.</p>
                          ) : (
                            cutRanges.map((c) => (
                              <div key={c.id} className="cut-item-row">
                                <span>{fmtTimecode(c.start)}–{fmtTimecode(c.end)}</span>
                                <button
                                  className="mini-btn"
                                  onClick={() => setCutRanges((prev) => prev.filter((x) => x.id !== c.id))}
                                >
                                  Khôi phục
                                </button>
                              </div>
                            ))
                          )}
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
                !target.closest(".highlight-region") &&
                !target.closest(".color-region-box")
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
                        {hasVideoColorFilter && (
                          <svg
                            width="0"
                            height="0"
                            aria-hidden="true"
                            style={{ position: "absolute", width: 0, height: 0, pointerEvents: "none" }}
                          >
                            <defs>
                              <filter
                                id={colorSvgFilterId}
                                filterUnits="objectBoundingBox"
                                primitiveUnits="objectBoundingBox"
                                x="0"
                                y="0"
                                width="1"
                                height="1"
                                colorInterpolationFilters="sRGB"
                              >
                                <feColorMatrix
                                  in="SourceGraphic"
                                  type="matrix"
                                  values={colorMatrixToSvgValues(computeColorMatrix(activeBaseColor))}
                                  result="c0"
                                />
                                {activeNonIdentityColorRegs.map((r, idx) => (
                                  <Fragment key={r.id}>
                                    <feColorMatrix
                                      in={`c${idx}`}
                                      type="matrix"
                                      values={colorMatrixToSvgValues(computeColorMatrix(r))}
                                      x={r.x}
                                      y={r.y}
                                      width={r.w}
                                      height={r.h}
                                      result={`r${idx}`}
                                    />
                                    <feMerge x="0" y="0" width="1" height="1" result={`c${idx + 1}`}>
                                      <feMergeNode in={`c${idx}`} />
                                      <feMergeNode in={`r${idx}`} />
                                    </feMerge>
                                  </Fragment>
                                ))}
                              </filter>
                            </defs>
                          </svg>
                        )}
                        <video
                          ref={videoRef}
                          src={videoUrl}
                          muted
                          playsInline
                          style={{
                            filter: hasVideoColorFilter ? `url(#${colorSvgFilterId})` : undefined,
                          }}
                          onLoadedMetadata={(e) => {
                            const v = e.currentTarget;
                            if (v.duration && isFinite(v.duration)) {
                              setDuration(v.duration);
                              if (preserveTrimRef.current) {
                                preserveTrimRef.current = false;
                              } else {
                                setTrimStart(0);
                                setTrimEnd(v.duration);
                                if (pendingMetaBaselineRef.current) {
                                  pendingMetaBaselineRef.current = false;
                                  resetHistoryBaseline();
                                }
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
                          const active = activeHighlights;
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
                        {activeHighlights.map((o) => {
                            const fade = highlightFadeAlpha(o, time);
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
                            title="Kéo chuột để khoanh vùng nổi bật (Esc để hủy)"
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const screenEl = (e.currentTarget.closest(".screen") ?? e.currentTarget) as HTMLElement;
                              const { x: sx, y: sy } = screenCoordsFromStagePoint(
                                e.clientX,
                                e.clientY,
                                screenEl.getBoundingClientRect(),
                                cxEff,
                                cyEff,
                                scale
                              );
                              highlightDrawRef.current = { x: sx, y: sy };
                              const draft = { x: sx, y: sy, w: 0, h: 0 };
                              highlightDraftRef.current = draft;
                              setHighlightDraft(draft);
                              e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                              const a = highlightDrawRef.current;
                              if (!a) return;
                              const screenEl = (e.currentTarget.closest(".screen") ?? e.currentTarget) as HTMLElement;
                              const { x: sx, y: sy } = screenCoordsFromStagePoint(
                                e.clientX,
                                e.clientY,
                                screenEl.getBoundingClientRect(),
                                cxEff,
                                cyEff,
                                scale
                              );
                              const draft = {
                                x: Math.min(a.x, sx),
                                y: Math.min(a.y, sy),
                                w: Math.abs(sx - a.x),
                                h: Math.abs(sy - a.y),
                              };
                              highlightDraftRef.current = draft;
                              setHighlightDraft(draft);
                            }}
                            onPointerUp={() => {
                              const draft = highlightDraftRef.current;
                              highlightDrawRef.current = null;
                              highlightDraftRef.current = null;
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
                              highlightDraftRef.current = null;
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
                        {activeBlurRegions(blurRegions, time).map((o) => {
                          const cellPx = Math.max(4, Math.round(o.strength * 0.7));
                          const pixelateBg =
                            o.mode === "pixelate"
                              ? {
                                  backgroundImage: `linear-gradient(to right, rgba(15,23,42,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.22) 1px, transparent 1px), repeating-conic-gradient(rgba(148,163,184,0.28) 0% 25%, rgba(15,23,42,0.24) 0% 50%)`,
                                  backgroundSize: `${cellPx}px ${cellPx}px, ${cellPx}px ${cellPx}px, ${cellPx * 2}px ${cellPx * 2}px`,
                                }
                              : {};
                          return (
                            <div
                              key={o.id}
                              className={
                                "blur-region" +
                                (o.mode === "pixelate" ? " pixelate" : "") +
                                (selectedBlurId === o.id ? " selected" : "")
                              }
                              title={`Vùng ${o.mode === "pixelate" ? "pixelate" : "mờ"} dữ liệu nhạy cảm — kéo để di chuyển, kéo góc để đổi cỡ`}
                              style={{
                                left: `${o.x * 100}%`,
                                top: `${o.y * 100}%`,
                                width: `${o.w * 100}%`,
                                height: `${o.h * 100}%`,
                                backdropFilter: `blur(${Math.max(2, o.strength / (o.mode === "pixelate" ? 2.2 : 1.6))}px)`,
                                WebkitBackdropFilter: `blur(${Math.max(2, o.strength / (o.mode === "pixelate" ? 2.2 : 1.6))}px)`,
                                ...pixelateBg,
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
                          );
                        })}
                        {activeColorRegs.map((o) => (
                          <div
                            key={o.id}
                            className={"color-region-box" + (selectedColorRegionId === o.id ? " selected" : "")}
                            title={`Vùng lọc màu (${colorPresetLabel(o.preset)}) — kéo để di chuyển, kéo góc để đổi cỡ`}
                            style={{
                              left: `${o.x * 100}%`,
                              top: `${o.y * 100}%`,
                              width: `${o.w * 100}%`,
                              height: `${o.h * 100}%`,
                            }}
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              selectColorRegion(o.id);
                              const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                              colorRegionDragRef.current = {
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
                              const d = colorRegionDragRef.current;
                              if (!d || d.id !== o.id) return;
                              const dx = (e.clientX - d.startX) / Math.max(1, d.rect.width) / scale;
                              const dy = (e.clientY - d.startY) / Math.max(1, d.rect.height) / scale;
                              if (d.mode === "resize") {
                                patchColorRegion(o.id, {
                                  w: clampNum(d.orig.w + dx, 0.03, 1 - d.orig.x),
                                  h: clampNum(d.orig.h + dy, 0.03, 1 - d.orig.y),
                                });
                              } else {
                                patchColorRegion(o.id, {
                                  x: clampNum(d.orig.x + dx, 0, 1 - d.orig.w),
                                  y: clampNum(d.orig.y + dy, 0, 1 - d.orig.h),
                                });
                              }
                            }}
                            onPointerUp={() => {
                              colorRegionDragRef.current = null;
                            }}
                            onPointerCancel={() => {
                              colorRegionDragRef.current = null;
                            }}
                          >
                            {selectedColorRegionId === o.id && (
                              <>
                                <span className="color-region-tag">{colorPresetLabel(o.preset)}</span>
                                <div
                                  className="media-resize-handle"
                                  title="Kéo để đổi cỡ vùng lọc màu"
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const screenEl = e.currentTarget.closest(".screen") as HTMLElement;
                                    colorRegionDragRef.current = {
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
                              </>
                            )}
                          </div>
                        ))}
                        {drawingColorRegion && (
                          <div
                            className="highlight-draw-overlay color-draw"
                            title="Kéo chuột để khoanh vùng lọc màu (Esc để hủy)"
                            onPointerDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const screenEl = (e.currentTarget.closest(".screen") ?? e.currentTarget) as HTMLElement;
                              const { x: sx, y: sy } = screenCoordsFromStagePoint(
                                e.clientX,
                                e.clientY,
                                screenEl.getBoundingClientRect(),
                                cxEff,
                                cyEff,
                                scale
                              );
                              colorRegionDrawRef.current = { x: sx, y: sy };
                              const draft = { x: sx, y: sy, w: 0, h: 0 };
                              colorRegionDraftRef.current = draft;
                              setColorRegionDraft(draft);
                              e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                              const a = colorRegionDrawRef.current;
                              if (!a) return;
                              const screenEl = (e.currentTarget.closest(".screen") ?? e.currentTarget) as HTMLElement;
                              const { x: sx, y: sy } = screenCoordsFromStagePoint(
                                e.clientX,
                                e.clientY,
                                screenEl.getBoundingClientRect(),
                                cxEff,
                                cyEff,
                                scale
                              );
                              const draft = {
                                x: Math.min(a.x, sx),
                                y: Math.min(a.y, sy),
                                w: Math.abs(sx - a.x),
                                h: Math.abs(sy - a.y),
                              };
                              colorRegionDraftRef.current = draft;
                              setColorRegionDraft(draft);
                            }}
                            onPointerUp={() => {
                              const draft = colorRegionDraftRef.current;
                              colorRegionDrawRef.current = null;
                              colorRegionDraftRef.current = null;
                              setDrawingColorRegion(false);
                              setColorRegionDraft(null);
                              if (draft && draft.w >= 0.03 && draft.h >= 0.03) {
                                addColorRegion(draft);
                              } else {
                                setStatus({
                                  text: "Vùng lọc màu quá nhỏ — đã hủy. Bấm Khoanh vùng lọc màu rồi kéo rộng hơn.",
                                  tone: "err",
                                });
                              }
                            }}
                            onPointerCancel={() => {
                              colorRegionDrawRef.current = null;
                              colorRegionDraftRef.current = null;
                              setDrawingColorRegion(false);
                              setColorRegionDraft(null);
                            }}
                          >
                            {colorRegionDraft && (
                              <div
                                className="highlight-draft color-draft"
                                style={{
                                  left: `${colorRegionDraft.x * 100}%`,
                                  top: `${colorRegionDraft.y * 100}%`,
                                  width: `${colorRegionDraft.w * 100}%`,
                                  height: `${colorRegionDraft.h * 100}%`,
                                }}
                              />
                            )}
                          </div>
                        )}
                        {pointerEvents.length > 0 && cursorVisible && (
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
                title="Đổi tỉ lệ khung ở tab Khung"
                onClick={() => openLeftTab("frame")}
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

          {/* TIMELINE DOCK — thao tác biên tập kiểu DaVinci Resolve */}
          <div className="timeline-dock" style={{ height: timelineH }}>
            <div className="tl-toolbar">
              <div className="tl-actions">
                <button
                  className="mini-btn"
                  disabled={!videoUrl || duration <= 0}
                  title="Tách đoạn tại playhead (Ctrl+B)"
                  onClick={splitAtPlayhead}
                >
                  Tách
                </button>
                {selRange && (
                  <button
                    className="mini-btn danger"
                    title="Xóa đoạn chọn ripple (X / Delete)"
                    onClick={deleteSelectedSegment}
                  >
                    Xóa đoạn
                  </button>
                )}

                <span className="tl-div" />

                <button
                  className="mini-btn"
                  disabled={!getSelectedClipboard()}
                  title="Nhân đôi mục đang chọn (Ctrl+D) · Hoặc giữ Alt/Option + kéo khối trên timeline"
                  onClick={() => duplicateSelectedItem()}
                >
                  Nhân đôi
                </button>
                <button
                  className="mini-btn"
                  disabled={!getSelectedClipboard()}
                  title="Sao chép mục đang chọn (Ctrl+C)"
                  onClick={() => copySelectedItem()}
                >
                  Chép
                </button>
                <button
                  className="mini-btn"
                  disabled={!clipboard || !videoUrl}
                  title={
                    clipboard
                      ? `Dán ${timelineKindLabel(clipboard.kind)} tại playhead (Ctrl+V)`
                      : "Clipboard trống — bấm Ctrl+C trước"
                  }
                  onClick={pasteClipboardAtPlayhead}
                >
                  Dán
                </button>
                <button
                  className="mini-btn"
                  disabled={!clipboard || !getSelectedClipboard() || clipboard.kind !== getSelectedClipboard()?.kind}
                  title="Dán thuộc tính kiểu DaVinci sang mục đích cùng loại (Alt/Option+V)"
                  onClick={() => openPasteAttributesModal()}
                >
                  Dán thuộc tính
                </button>

                <span className="tl-div" />

                <button
                  className={"mini-btn" + (snapEnabled ? " active-toggle" : "")}
                  title="Bật/tắt Bắt dính (Snapping) vào playhead, mép mục khác và điểm tách (phím N)"
                  onClick={() => setSnapEnabled((v) => !v)}
                >
                  Bắt dính
                </button>

                <div className="tl-more-wrap" ref={tlMoreMenuRef}>
                  <button
                    className={"mini-btn" + (showTlMoreMenu ? " active-toggle" : "")}
                    title="Thao tác trim & tách khác"
                    onClick={() => setShowTlMoreMenu((v) => !v)}
                  >
                    Khác ▾
                  </button>
                  {showTlMoreMenu && (
                    <div className="tl-more-menu">
                      <button
                        className="menu-item"
                        disabled={!videoUrl || duration <= 0}
                        onClick={() => {
                          setShowTlMoreMenu(false);
                          setTrimStart(Math.min(activeTrimEnd - 0.3, Math.max(0, time)));
                        }}
                      >
                        <span>Đặt đầu trim tại playhead</span>
                      </button>
                      <button
                        className="menu-item"
                        disabled={!videoUrl || duration <= 0}
                        onClick={() => {
                          setShowTlMoreMenu(false);
                          setTrimEnd(Math.max(activeTrimStart + 0.3, Math.min(duration, time)));
                        }}
                      >
                        <span>Đặt cuối trim tại playhead</span>
                      </button>
                      {isTrimmed && (
                        <button
                          className="menu-item"
                          onClick={() => {
                            setShowTlMoreMenu(false);
                            resetTrimForDuration(duration);
                          }}
                        >
                          <span>Bỏ cắt trim đầu/cuối</span>
                        </button>
                      )}
                      {splitPoints.length > 0 && (
                        <button
                          className="menu-item"
                          onClick={() => {
                            setShowTlMoreMenu(false);
                            setSplitPoints([]);
                          }}
                        >
                          <span>Xóa mọi điểm tách ({splitPoints.length})</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="inline-help-btn"
                  title="Hướng dẫn kéo thả, Alt+kéo nhân đôi và Dán thuộc tính"
                  onClick={() => openHelp("timeline-davinci")}
                >
                  ?
                </button>
              </div>

              <div className="tl-meta">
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
              title="Kéo thân khối để dời · kéo 2 mép để đổi độ dài · Alt/Option+kéo để nhân đôi · Chuột phải mở menu"
              onPointerDown={(e) => {
                if (!videoUrl || duration <= 0) return;
                if (e.shiftKey) {
                  dragModeRef.current = "select";
                  selectAnchorRef.current = timeFromClientX(e.clientX);
                  setSelectedClick(null);
                  setRightCollapsed(false);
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
                        title={`Đoạn đã xóa ${fmtTimecode(c.start)}–${fmtTimecode(c.end)} — khôi phục ở tab Lớp`}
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

                {/* Helper render khối timeline kéo/trim/Alt+kéo/chuột phải thống nhất */}
                {(() => {
                  const renderDraggableBlock = (p: {
                    kind: TimelineItemKind;
                    id: number;
                    start: number;
                    end: number;
                    label: string;
                    className: string;
                    active: boolean;
                    borderColor?: string;
                    title: string;
                  }) => {
                    const draggingSelf =
                      tlBlockDrag !== null &&
                      tlBlockDrag.kind === p.kind &&
                      tlBlockDrag.id === p.id &&
                      tlBlockDrag.moved;
                    const showStart = draggingSelf && !tlBlockDrag!.isAltDuplicate ? tlBlockDrag!.curStart : p.start;
                    const showEnd = draggingSelf && !tlBlockDrag!.isAltDuplicate ? tlBlockDrag!.curEnd : p.end;
                    return (
                      <Fragment key={p.id}>
                        <div
                          role="button"
                          tabIndex={0}
                          className={
                            p.className +
                            " tl-draggable" +
                            (p.active ? " active" : "") +
                            (draggingSelf && !tlBlockDrag!.isAltDuplicate ? " dragging" : "")
                          }
                          title={`${p.title} · Kéo thân để dời, kéo mép để đổi độ dài, Alt/Option+kéo để nhân đôi`}
                          style={{
                            left: `${(showStart / duration) * 100}%`,
                            width: `${Math.max(1.8, ((showEnd - showStart) / duration) * 100)}%`,
                            ...(p.borderColor ? { borderColor: p.borderColor } : {}),
                          }}
                          onPointerDown={(e) =>
                            startTimelineBlockDrag(e, {
                              kind: p.kind,
                              id: p.id,
                              mode: "move",
                              start: p.start,
                              end: p.end,
                              label: p.label,
                            })
                          }
                          onPointerMove={moveTimelineBlockDrag}
                          onPointerUp={() => endTimelineBlockDrag(false)}
                          onPointerCancel={() => endTimelineBlockDrag(true)}
                          onContextMenu={(e) => openTimelineContextMenu(e, p.kind, p.id)}
                        >
                          <span
                            className="tl-edge left"
                            title="Kéo để đổi điểm bắt đầu"
                            onPointerDown={(e) =>
                              startTimelineBlockDrag(e, {
                                kind: p.kind,
                                id: p.id,
                                mode: "trim-start",
                                start: p.start,
                                end: p.end,
                                label: p.label,
                              })
                            }
                            onPointerMove={moveTimelineBlockDrag}
                            onPointerUp={() => endTimelineBlockDrag(false)}
                            onPointerCancel={() => endTimelineBlockDrag(true)}
                          />
                          <span className="tl-block-label">{p.label}</span>
                          <span
                            className="tl-edge right"
                            title="Kéo để đổi điểm kết thúc"
                            onPointerDown={(e) =>
                              startTimelineBlockDrag(e, {
                                kind: p.kind,
                                id: p.id,
                                mode: "trim-end",
                                start: p.start,
                                end: p.end,
                                label: p.label,
                              })
                            }
                            onPointerMove={moveTimelineBlockDrag}
                            onPointerUp={() => endTimelineBlockDrag(false)}
                            onPointerCancel={() => endTimelineBlockDrag(true)}
                          />
                        </div>
                        {draggingSelf && tlBlockDrag!.isAltDuplicate && (
                          <div
                            className={p.className + " tl-ghost-copy"}
                            style={{
                              left: `${(tlBlockDrag!.curStart / duration) * 100}%`,
                              width: `${Math.max(1.8, ((tlBlockDrag!.curEnd - tlBlockDrag!.curStart) / duration) * 100)}%`,
                            }}
                          >
                            <span className="tl-copy-badge">+ Bản sao</span>
                            <span className="tl-block-label">{p.label}</span>
                          </div>
                        )}
                      </Fragment>
                    );
                  };

                  return (
                    <>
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

                      {/* Lane: Tốc độ */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Tốc độ</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            speedSegments.map((o) =>
                              renderDraggableBlock({
                                kind: "speed",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: `${o.speed}×`,
                                className: "tl-speed-block",
                                active: selectedSpeedId === o.id,
                                title: `Tốc độ ${o.speed}× (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                          {duration > 0 && speedSegments.length === 0 && Math.abs(globalSpeed - 1) > 0.001 && (
                            <div className="lane-empty-hint">Toàn video {globalSpeed}×</div>
                          )}
                        </div>
                      </div>

                      {/* Lane: Màu (đoạn thời gian) */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Màu</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            colorSegments.map((o) =>
                              renderDraggableBlock({
                                kind: "colorSegment",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: colorPresetLabel(o.preset),
                                className: "tl-color-seg-block",
                                active: selectedColorSegmentId === o.id,
                                title: `Đoạn màu ${colorPresetLabel(o.preset)} (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                          {duration > 0 && colorSegments.length === 0 && !isColorGradeIdentity(colorFilter) && (
                            <div className="lane-empty-hint">Toàn video: {colorPresetLabel(colorFilter.preset)}</div>
                          )}
                        </div>
                      </div>

                      {/* Lane: Lọc vùng (vùng khoanh màu) */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Lọc vùng</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            colorRegions.map((o, idx) =>
                              renderDraggableBlock({
                                kind: "colorRegion",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: `#${idx + 1} ${colorPresetLabel(o.preset)}`,
                                className: "tl-color-reg-block",
                                active: selectedColorRegionId === o.id,
                                title: `Vùng lọc màu #${idx + 1} ${colorPresetLabel(o.preset)} (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                        </div>
                      </div>

                      {/* Lane: Camera (cụm zoom) */}
                      <div className="tl-lane">
                        <span className="lane-label">Camera</span>
                        <div className="lane-track">
                          {duration <= 0 && (
                            <div className="lane-empty-hint">
                              Quay màn hình hoặc nạp video để bắt đầu biên tập trên timeline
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

                      {/* Lane: Click keyframes (kéo dời + Alt+kéo nhân đôi + chuột phải) */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Click</span>
                        <div className="lane-track clicks-track">
                          {duration > 0 &&
                            clicks.map((c, i) => {
                              const isSel = selectedClick === c;
                              const draggingThis =
                                tlBlockDrag !== null &&
                                tlBlockDrag.kind === "click" &&
                                tlBlockDrag.clickTarget === c &&
                                tlBlockDrag.moved;
                              const showT =
                                draggingThis && !tlBlockDrag!.isAltDuplicate
                                  ? tlBlockDrag!.curStart
                                  : c.t / 1000;
                              return (
                                <Fragment key={`${c.t}-${i}`}>
                                  <button
                                    className={"tl-keyframe" + (isSel ? " active" : "")}
                                    title={`Click tại ${fmtTimecode(c.t / 1000)} (${formatCoordPercent(c.x)}% × ${formatCoordPercent(c.y)}%) · Kéo để dời, Alt+kéo để nhân đôi`}
                                    style={{ left: `${(showT / duration) * 100}%` }}
                                    onPointerDown={(e) =>
                                      startTimelineBlockDrag(e, {
                                        kind: "click",
                                        id: i,
                                        clickTarget: c,
                                        mode: "move",
                                        start: c.t / 1000,
                                        end: c.t / 1000,
                                        label: `Click ${fmtTimecode(c.t / 1000)}`,
                                      })
                                    }
                                    onPointerMove={moveTimelineBlockDrag}
                                    onPointerUp={() => endTimelineBlockDrag(false)}
                                    onPointerCancel={() => endTimelineBlockDrag(true)}
                                    onContextMenu={(e) => openTimelineContextMenu(e, "click", i, c)}
                                  />
                                  {draggingThis && tlBlockDrag!.isAltDuplicate && (
                                    <span
                                      className="tl-keyframe ghost"
                                      style={{ left: `${(tlBlockDrag!.curStart / duration) * 100}%` }}
                                    />
                                  )}
                                </Fragment>
                              );
                            })}
                        </div>
                      </div>

                      {/* Lane: Chữ */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Chữ</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            textOverlays.map((o) =>
                              renderDraggableBlock({
                                kind: "text",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: o.text || "(trống)",
                                className: "tl-text-block",
                                active: selectedTextId === o.id,
                                title: `Chữ "${o.text}" (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                        </div>
                      </div>

                      {/* Lane: Ảnh/video */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Ảnh/video</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            mediaOverlays.map((o) =>
                              renderDraggableBlock({
                                kind: "media",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: o.name,
                                className: "tl-media-block",
                                active: selectedMediaId === o.id,
                                title: `${o.name} (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                        </div>
                      </div>

                      {/* Lane: Vùng mờ */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Mờ</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            blurRegions.map((o) =>
                              renderDraggableBlock({
                                kind: "blur",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: o.mode === "pixelate" ? "Pixelate" : "Mờ",
                                className: "tl-blur-block",
                                active: selectedBlurId === o.id,
                                title: `Vùng mờ (${o.mode}) (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                        </div>
                      </div>

                      {/* Lane: Vùng nổi bật */}
                      <div className="tl-lane compact">
                        <span className="lane-label">Nổi bật</span>
                        <div className="lane-track">
                          {duration > 0 &&
                            highlightRegions.map((o) =>
                              renderDraggableBlock({
                                kind: "highlight",
                                id: o.id,
                                start: o.start,
                                end: o.end,
                                label: o.freezeFrame ? "Đóng băng" : "Nổi bật",
                                className: "tl-highlight-block",
                                active: selectedHighlightId === o.id,
                                borderColor: o.borderColor,
                                title: `Vùng nổi bật${o.freezeFrame ? " (đóng băng)" : ""} (${fmtTimecode(o.start)}–${fmtTimecode(o.end)})`,
                              })
                            )}
                        </div>
                      </div>
                    </>
                  );
                })()}

                {/* Đường gióng Snap dọc khi kéo khối */}
                {duration > 0 && tlBlockDrag?.moved && tlBlockDrag.snappedTo !== null && (
                  <div
                    className="tl-snap-line"
                    style={{
                      left: `calc(${LANE_LABEL_W}px + (100% - ${LANE_LABEL_W}px) * ${Math.min(1, Math.max(0, tlBlockDrag.snappedTo / duration))})`,
                    }}
                  />
                )}

                {/* Tooltip thời gian trực tiếp khi kéo/trim/Alt+kéo */}
                {duration > 0 && tlBlockDrag?.moved && (
                  <div
                    className={"tl-drag-tooltip" + (tlBlockDrag.isAltDuplicate ? " copy" : "")}
                    style={{
                      left: `calc(${LANE_LABEL_W}px + (100% - ${LANE_LABEL_W}px) * ${Math.min(0.92, Math.max(0.06, tlBlockDrag.curStart / duration))})`,
                    }}
                  >
                    {tlBlockDrag.isAltDuplicate && <span className="tl-tip-copy">Bản sao</span>}
                    {tlBlockDrag.kind === "click" ? (
                      <span>{fmtTimecode(tlBlockDrag.curStart)}</span>
                    ) : (
                      <span>
                        {fmtTimecode(tlBlockDrag.curStart)}–{fmtTimecode(tlBlockDrag.curEnd)} ·{" "}
                        {(tlBlockDrag.curEnd - tlBlockDrag.curStart).toFixed(1)}s
                      </span>
                    )}
                  </div>
                )}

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

        {/* RIGHT CONTEXTUAL INSPECTOR — CHỈ thuộc tính đối tượng đang chọn hoặc tóm tắt ngắn */}
        {!rightCollapsed && (
          <>
            <div
              className="split-divider vertical"
              title="Kéo để chỉnh bề ngang inspector · Nhấn đúp để về mặc định"
              {...dividerHandlers("inspector")}
            />
            <aside className="inspector">
              <div className="panel-head">
                <span className="panel-head-title">
                  {activeContextKind ? "Thuộc tính đối tượng" : "Thông tin dự án"}
                </span>
                {activeContextKind && (
                  <button
                    className="mini-btn"
                    title="Bỏ chọn đối tượng"
                    onClick={() => clearObjectSelection()}
                  >
                    Xong
                  </button>
                )}
              </div>

              <div className="panel-scroll">
                {activeContextKind ? (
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
                            : activeContextKind === "colorSegment"
                            ? "ĐOẠN MÀU"
                            : activeContextKind === "colorRegion"
                            ? "LỌC VÙNG"
                            : activeContextKind === "speed"
                            ? "TỐC ĐỘ"
                            : activeContextKind === "click"
                            ? "CLICK"
                            : "ĐOẠN CHỌN"}
                        </span>
                        <b className="truncate">{activeContextLabel}</b>
                      </div>
                    </div>

                    {/* Thanh thao tác DaVinci thống nhất cho mọi đối tượng timeline */}
                    {activeContextKind !== "range" && (
                      <div className="insp-quick-bar">
                        <button
                          type="button"
                          className="mini-btn"
                          title="Nhân đôi (Ctrl+D)"
                          onClick={() => duplicateSelectedItem()}
                        >
                          Nhân đôi
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          title="Sao chép (Ctrl+C)"
                          onClick={() => copySelectedItem()}
                        >
                          Chép
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={!clipboard || clipboard.kind !== activeContextKind}
                          title="Dán thuộc tính từ mục đã sao chép (Alt+V)"
                          onClick={() => openPasteAttributesModal()}
                        >
                          Dán TT
                        </button>
                        <button
                          type="button"
                          className="mini-btn danger"
                          title="Xóa đối tượng đang chọn (Delete)"
                          onClick={deleteSelectedObject}
                        >
                          Xóa
                        </button>
                      </div>
                    )}

                    {activeContextKind === "text" && selectedText && renderTextDetail(selectedText)}
                    {activeContextKind === "media" &&
                      selectedMediaEntry &&
                      renderMediaDetail(selectedMediaEntry.o, selectedMediaEntry.layerIdx)}
                    {activeContextKind === "blur" && selectedBlur && renderBlurDetail(selectedBlur)}
                    {activeContextKind === "highlight" &&
                      selectedHighlight &&
                      renderHighlightDetail(selectedHighlight)}
                    {activeContextKind === "colorSegment" &&
                      selectedColorSegment &&
                      renderColorSegmentDetail(selectedColorSegment)}
                    {activeContextKind === "colorRegion" &&
                      selectedColorRegion &&
                      renderColorRegionDetail(selectedColorRegion)}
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
                              min={0}
                              max={100}
                              step={0.5}
                              aria-label="Vị trí X (%)"
                              value={clickXText}
                              onFocus={() => {
                                editingClickAxisRef.current = "x";
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setClickXText(raw);
                                const parsed = parseCoordPercent(raw);
                                if (parsed !== null) patchSelectedClick({ x: parsed });
                              }}
                              onBlur={() => {
                                editingClickAxisRef.current = null;
                                const parsed = parseCoordPercent(clickXText);
                                if (parsed !== null) {
                                  patchSelectedClick({ x: parsed });
                                  setClickXText(formatCoordPercent(parsed));
                                } else if (selectedClickRef.current) {
                                  setClickXText(formatCoordPercent(selectedClickRef.current.x));
                                }
                              }}
                            />
                          </label>
                          <label>
                            Vị trí Y (%)
                            <input
                              type="number"
                              className="pro-input small"
                              min={0}
                              max={100}
                              step={0.5}
                              aria-label="Vị trí Y (%)"
                              value={clickYText}
                              onFocus={() => {
                                editingClickAxisRef.current = "y";
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setClickYText(raw);
                                const parsed = parseCoordPercent(raw);
                                if (parsed !== null) patchSelectedClick({ y: parsed });
                              }}
                              onBlur={() => {
                                editingClickAxisRef.current = null;
                                const parsed = parseCoordPercent(clickYText);
                                if (parsed !== null) {
                                  patchSelectedClick({ y: parsed });
                                  setClickYText(formatCoordPercent(parsed));
                                } else if (selectedClickRef.current) {
                                  setClickYText(formatCoordPercent(selectedClickRef.current.y));
                                }
                              }}
                            />
                          </label>
                        </div>
                        <p className="hint-text" style={{ marginTop: 0 }}>
                          {mouseZoomEnabled
                            ? "Camera sẽ lấy nét vào tọa độ X/Y này quanh cú click (0% = trái/trên, 100% = phải/dưới)."
                            : "Đang tắt Zoom theo chuột — bật lại ở tab Quay bên trái để áp dụng."}
                        </p>
                      </div>
                    )}

                    {activeContextKind === "range" && selRange && (
                      <div className="text-detail">
                        <div className="spec-row">
                          <span>Khoảng chọn</span>
                          <b>
                            {fmtTimecode(selRange.start)} – {fmtTimecode(selRange.end)}
                          </b>
                        </div>
                        <div className="spec-row">
                          <span>Độ dài</span>
                          <b>{(selRange.end - selRange.start).toFixed(1)}s</b>
                        </div>
                        <div className="ctrl-row" style={{ marginTop: 4 }}>
                          <div className="ctrl-head">
                            <span>Đặt tốc độ riêng cho đoạn này</span>
                            <span className="ctrl-val">ghi đè toàn video</span>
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
                        <div className="media-actions" style={{ marginTop: 6 }}>
                          <button
                            className="mini-btn"
                            onClick={() => addColorSegment("vivid")}
                          >
                            + Đoạn màu
                          </button>
                          <button className="mini-btn danger" onClick={deleteSelectedSegment}>
                            Xóa đoạn (ripple)
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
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
                            : "Chưa có video"}
                        </b>
                      </div>
                      <div className="spec-row">
                        <span>Định dạng &amp; tỉ lệ</span>
                        <b>
                          {exportFormat.toUpperCase()}{" "}
                          {exportResolution === "source" ? "Gốc" : `${exportResolution}p`} ·{" "}
                          {exportFormat === "gif" ? Math.min(exportFps, 30) : exportFps}fps ·{" "}
                          {exportAspect === "original" ? "Gốc" : exportAspect}
                        </b>
                      </div>
                      <div className="spec-row">
                        <span>Bộ lọc màu</span>
                        <b>
                          {colorPresetLabel(colorFilter.preset)}
                          {colorSegments.length + colorRegions.length > 0
                            ? ` · +${colorSegments.length} đoạn, ${colorRegions.length} vùng`
                            : ""}
                        </b>
                      </div>
                      <div className="spec-row">
                        <span>Nội dung</span>
                        <b>
                          {activeClicks.length} click · {clusters.length} cụm · {totalObjects} lớp
                        </b>
                      </div>
                    </div>

                    <div className="empty-guide-box">
                      <div className="insp-title" style={{ marginBottom: 6 }}>
                        {videoUrl ? "Chưa chọn đối tượng nào" : "Bắt đầu nhanh"}
                      </div>
                      {videoUrl ? (
                        <ul className="empty-guide-list">
                          <li>Bấm một mục trên <b>timeline</b> hoặc <b>preview</b> để chỉnh thuộc tính tại đây.</li>
                          <li>Giữ <b>Alt/Option + kéo</b> trên timeline để nhân đôi khối sang vị trí khác.</li>
                          <li>Cài đặt toàn video nằm ở 5 tab bên trái; cài đặt xuất nằm ở nút <b>Xuất</b> trên thanh trên.</li>
                        </ul>
                      ) : (
                        <ol className="empty-guide-list">
                          <li>Chọn màn hình/ROI ở tab <b>Quay</b> rồi bấm <b>Quay màn hình</b> (hoặc mở <b>⋯ → Nạp video</b>).</li>
                          <li>Thêm chữ, vùng nổi bật, vùng mờ hoặc lọc màu từ panel bên trái.</li>
                          <li>Bấm <b>Xuất</b> ở góc trên phải để lưu MP4 hoặc GIF.</li>
                        </ol>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </>
        )}
      </div>

      {/* CONTEXT MENU CHUỘT PHẢI TIMELINE (DaVinci Resolve) */}
      {tlContextMenu && (
        <div
          className="tl-ctx-menu"
          style={{ left: tlContextMenu.x, top: tlContextMenu.y }}
          role="menu"
        >
          <button
            className="menu-item"
            onClick={() => {
              const entry = getClipboardFor(tlContextMenu.kind, tlContextMenu.id, tlContextMenu.clickEvent);
              setTlContextMenu(null);
              copySelectedItem(entry);
            }}
          >
            <span>Sao chép</span>
            <kbd>Ctrl+C</kbd>
          </button>
          <button
            className="menu-item"
            disabled={!clipboard}
            onClick={() => {
              setTlContextMenu(null);
              pasteClipboardAtPlayhead();
            }}
          >
            <span>Dán tại playhead</span>
            <kbd>Ctrl+V</kbd>
          </button>
          <button
            className="menu-item"
            disabled={!clipboard || clipboard.kind !== tlContextMenu.kind}
            onClick={() => {
              const target = getClipboardFor(tlContextMenu.kind, tlContextMenu.id, tlContextMenu.clickEvent);
              setTlContextMenu(null);
              openPasteAttributesModal(target);
            }}
          >
            <span>Dán thuộc tính…</span>
            <kbd>Alt+V</kbd>
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const entry = getClipboardFor(tlContextMenu.kind, tlContextMenu.id, tlContextMenu.clickEvent);
              setTlContextMenu(null);
              duplicateSelectedItem(entry);
            }}
          >
            <span>Nhân đôi</span>
            <kbd>Ctrl+D</kbd>
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item danger"
            onClick={() => {
              setTlContextMenu(null);
              deleteSelectedObject();
            }}
          >
            <span>Xóa</span>
            <kbd>Del</kbd>
          </button>
        </div>
      )}

      {/* MODAL XUẤT TỆP RIÊNG (1 nhà duy nhất cho mọi cài đặt xuất) */}
      <ExportModal
        open={showExportModal}
        onClose={() => setShowExportModal(false)}
        onHelp={() => openHelp("export")}
        videoPath={videoPath}
        duration={duration}
        outDuration={outDuration}
        exportAspect={exportAspect}
        exportFormat={exportFormat}
        setExportFormat={setExportFormat}
        exportFps={exportFps}
        setExportFps={setExportFps}
        exportResolution={exportResolution}
        setExportResolution={setExportResolution}
        compression={compression}
        setCompression={setCompression}
        crfValue={crfValue}
        setCrfValue={setCrfValue}
        encoderPreset={encoderPreset}
        setEncoderPreset={setEncoderPreset}
        rateMode={rateMode}
        setRateMode={setRateMode}
        bitrateMbps={bitrateMbps}
        setBitrateMbps={setBitrateMbps}
        showAdvanced={showAdvanced}
        setShowAdvanced={setShowAdvanced}
        exportPresetId={exportPresetId ?? ""}
        exportPresets={EXPORT_PRESETS}
        applyExportPreset={(preset) => {
          setExportPresetId(preset.id);
          setExportAspect(preset.aspect as ExportAspect);
          setExportFormat(preset.format);
          setExportFps(preset.fps);
          setCompression(preset.compression);
          try {
            localStorage.setItem("ssr.exportPreset", preset.id);
          } catch { /* ignore */ }
        }}
        compressions={COMPRESSIONS}
        busy={busy}
        exportProgress={exportProgress}
        lastExportPath={lastExportPath}
        onExport={() => void exportVideo()}
        onCancelExport={() => void cancelExport()}
        onOpenFolder={() => {
          invoke<string>("open_recordings_folder").catch((e) =>
            setStatus({ text: String(e), tone: "err" })
          );
        }}
      />

      {/* MODAL DÁN THUỘC TÍNH KIỂU DAVINCI */}
      {pasteAttrModal && (
        <PasteAttributesModal
          kind={pasteAttrModal.kind}
          selectedGroups={pasteAttrModal.selectedGroups}
          onToggleGroup={(id) =>
            setPasteAttrModal((prev) => {
              if (!prev) return null;
              const exists = prev.selectedGroups.includes(id);
              return {
                ...prev,
                selectedGroups: exists
                  ? prev.selectedGroups.filter((x) => x !== id)
                  : [...prev.selectedGroups, id],
              };
            })
          }
          onSelectAll={() =>
            setPasteAttrModal((prev) =>
              prev ? { ...prev, selectedGroups: ATTRIBUTE_GROUPS[prev.kind].map((g) => g.id) } : null
            )
          }
          onClearAll={() =>
            setPasteAttrModal((prev) => (prev ? { ...prev, selectedGroups: [] } : null))
          }
          onApply={applyPasteAttributes}
          onClose={() => setPasteAttrModal(null)}
        />
      )}

      {/* MODAL TRỢ GIÚP "?" */}
      <HelpModal
        open={helpState.open}
        initialTopicId={helpState.topicId}
        onClose={() => setHelpState({ open: false, topicId: null })}
      />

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
