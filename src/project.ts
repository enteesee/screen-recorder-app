/**
 * Định dạng file project (.ssrproj) — JSON có version.
 * Lưu đường dẫn video gốc + toàn bộ sự kiện chuột/click + toàn bộ trạng thái editor
 * để mở lại khôi phục đúng phiên chỉnh sửa.
 */

import {
  COLOR_PRESETS,
  DEFAULT_COLOR_GRADE,
  applyColorMatrixRgb,
  clampColorParam,
  colorMatrixToSvgValues,
  colorPresetLabel,
  computeColorMatrix,
  detectColorPreset,
  gradeFromPreset,
  isColorGradeIdentity,
  normalizeColorGrade,
  patchColorGrade,
  type ColorGrade,
  type ColorMatrix3x4,
  type ColorPresetDef,
  type ColorPresetId,
} from "./colorFilter";

export {
  COLOR_PRESETS,
  DEFAULT_COLOR_GRADE,
  applyColorMatrixRgb,
  clampColorParam,
  colorMatrixToSvgValues,
  colorPresetLabel,
  computeColorMatrix,
  detectColorPreset,
  gradeFromPreset,
  isColorGradeIdentity,
  normalizeColorGrade,
  patchColorGrade,
  type ColorGrade,
  type ColorMatrix3x4,
  type ColorPresetDef,
  type ColorPresetId,
};

export type ProjectCursorEvent = {
  t: number;
  x: number;
  y: number;
  kind: string;
  /** Tổ hợp phím tắt khi kind === "key" (vd "Ctrl+S"). Chỉ ghi tổ hợp có
   *  Ctrl/Alt — không bao giờ ghi phím gõ thường/mật khẩu. */
  key?: string;
};

/** Một đoạn bị xóa khỏi bản xuất (ripple delete): nội dung còn lại dồn lại. */
export type ProjectCutRange = { id: number; start: number; end: number };

/** Một đoạn tốc độ riêng (thời gian nguồn, giây): speed ghi đè tốc độ toàn cục
 *  trong [start, end]. Các đoạn không chồng nhau (normalizeSpeedSegments). */
export type ProjectSpeedSegment = { id: number; start: number; end: number; speed: number };

/** Một đoạn thời gian lọc màu riêng: trong [start, end], thông số đoạn GHI ĐÈ
 *  bộ lọc toàn video (không cộng dồn). Các đoạn không chồng nhau (normalizeColorSegments). */
export type ProjectColorSegment = ColorGrade & {
  id: number;
  start: number;
  end: number;
};

/** Một vùng khoanh màn hình lọc màu: x/y/w/h chuẩn hóa 0–1 theo MÀN HÌNH NGUỒN
 *  (screen space), chỉ áp dụng trong vùng và trong [start, end], chồng TRÊN kết quả
 *  toàn video / đoạn thời gian theo thứ tự danh sách. */
export type ProjectColorRegion = ColorGrade & {
  id: number;
  start: number;
  end: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** Vùng làm mờ dữ liệu nhạy cảm. x/y/w/h chuẩn hóa 0–1 theo MÀN HÌNH NGUỒN
 *  (screen space) nên vùng bám theo nội dung khi camera zoom/pan. */
export type ProjectBlurRegion = {
  id: number;
  start: number;
  end: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Cường độ 1–40 (bán kính blur / cỡ ô pixelate ở thang canvas 1280). */
  strength: number;
  mode: "blur" | "pixelate";
};
/** Vùng nổi bật: vùng chọn giữ nét + viền màu, nền NGOÀI vùng bị làm mờ
 *  (tùy chọn) và/hoặc phủ màu tối. x/y/w/h chuẩn hóa 0–1 theo MÀN HÌNH NGUỒN
 *  (screen space) như vùng mờ nên bám theo nội dung khi camera zoom/pan. */
export type ProjectHighlightRegion = {
  id: number;
  start: number;
  end: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Làm mờ nền ngoài vùng — tuỳ chọn bổ sung, mặc định TẮT.
   *  Hiệu ứng chính là dim nền + viền; dim/blur độc lập nhau. */
  blurEnabled: boolean;
  /** Cường độ mờ nền 1–40 (thang canvas 1280, mặc định 12). */
  blurStrength: number;
  /** Phủ tối/màu nền ngoài vùng — mặc định BẬT. */
  dimEnabled: boolean;
  /** Màu phủ nền ngoài vùng (#rrggbb). */
  dimColor: string;
  /** Độ đậm màu phủ nền 0–0.85 (mặc định 0.55). */
  dimOpacity: number;
  /** Màu viền vùng (#rrggbb, mặc định #35a7ff). */
  borderColor: string;
  /** Độ dày viền px ở thang canvas 1280 (mặc định 2, 0 = không viền). */
  borderWidth: number;
  /** Bo góc vùng px ở thang canvas 1280 (mặc định 6). */
  borderRadius: number;
  borderStyle: "solid" | "dashed";
  /** Đóng băng hình nguồn tại start trong lúc vùng hiện (mặc định false =
   *  video chạy tiếp). Chữ/media chèn vẫn theo timeline; camera/con trỏ đóng
   *  băng cùng khung hình. */
  freezeFrame: boolean;
};

export type ProjectTextOverlay = {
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
  bgRadius: number; // em, 0 = vuông góc
  bold: boolean;
  italic: boolean;
};

export type ProjectMediaOverlay = {
  id: number;
  kind: "image" | "video";
  path: string;
  name: string;
  start: number;
  end: number;
  // x/y/w/h chuẩn hóa 0–1 theo góc trên-trái của canvas (khung xuất).
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number; // px ở thang canvas rộng 1280 (như cỡ chữ)
  opacity: number; // 0–1
  shadow: boolean;
  volume: number; // 0–1 (video)
  muted: boolean;
  loop: boolean;
  trimStart: number; // giây trong file nguồn (video)
  naturalW: number;
  naturalH: number;
  sourceDuration: number; // giây, 0 với ảnh
};

export type ProjectEditorState = {
  // Camera & zoom
  zoom: number;
  stability: number;
  zoomIn: number;
  zoomOut: number;
  hold: number;
  anticipate: boolean;
  zoomLead: number;
  /** Zoom theo chuột/click: tắt = quay/chiếu màn hình bình thường, không cụm zoom. */
  mouseZoomEnabled: boolean;
  // Con trỏ & highlight
  smoothing: number;
  highlight: number;
  cursorStyle: string;
  cursorSize: number;
  highlightColor: string;
  cursorVisibility: string;
  cursorHideIdle: boolean;
  // Khung hình & xuất
  bg: string;
  paddingPct: number;
  borderRadius: number;
  exportAspect: string;
  exportFormat: string;
  exportFps: number;
  compression: string;
  /** Độ phân giải xuất: "720" | "1080" | "1440" | "source" (giữ nguồn, trần 2560). */
  exportResolution: string;
  /** CRF khi compression === "custom" (14–34). */
  crfValue: number;
  /** Ảnh nền tự chọn (rỗng = nền preset hoặc gradient/màu bg). */
  bgImagePath: string;
  /** ID nền dải màu dựng sẵn (rỗng = gradient/màu bg). */
  bgPresetId: string;
  shadowEnabled: boolean;
  shadowStrength: number;
  /** Preset encoder x264: superfast|veryfast|fast|medium|slow. */
  encoderPreset: string;
  /** "crf" | "bitrate" */
  rateMode: string;
  bitrateMbps: number;
  // Cắt đoạn
  trimStart: number;
  trimEnd: number;
  /** Đoạn xóa ripple trong khoảng trim (thời gian nguồn). */
  cutRanges: ProjectCutRange[];
  /** Điểm tách đoạn (Ctrl+B) — chỉ là mốc chia đoạn trên timeline. */
  splitPoints: number[];
  /** Tốc độ toàn cục 0.5–4x (1 = bình thường). */
  globalSpeed: number;
  /** Đoạn tốc độ riêng, ghi đè globalSpeed trong khoảng của nó. */
  speedSegments: ProjectSpeedSegment[];
  /** Vùng làm mờ dữ liệu nhạy cảm theo thời điểm. */
  blurRegions: ProjectBlurRegion[];
  /** Vùng nổi bật (nền ngoài vùng mờ/tối, vùng chọn giữ nét + viền màu). */
  highlightRegions: ProjectHighlightRegion[];
  /** Bộ lọc màu toàn video (mặc định Gốc = 0/0/0/0). */
  colorFilter: ColorGrade;
  /** Danh sách đoạn thời gian lọc màu (ghi đè toàn video trong [start, end]). */
  colorSegments: ProjectColorSegment[];
  /** Danh sách vùng khoanh màn hình lọc màu (áp dụng trên toàn video/đoạn theo thứ tự). */
  colorRegions: ProjectColorRegion[];
  /** Hiện tổ hợp phím tắt (keycap) trong preview + bản xuất. */
  keystrokesEnabled: boolean;
  keystrokeSize: number;
  // Chữ theo thời điểm
  textOverlays: ProjectTextOverlay[];
  // Ảnh/video chèn lên canvas theo thời điểm.
  mediaOverlays: ProjectMediaOverlay[];
  // Cài đặt quay (màn hình + ROI)
  monitorIndex: number;
  roiEnabled: boolean;
  roi: { x: number; y: number; width: number; height: number };
};

export type ProjectFile = {
  version: 1;
  app: "Smart Screen Recorder";
  savedAt: string;
  videoPath: string;
  duration: number;
  sourceAspect: number;
  events: ProjectCursorEvent[];
  editor: ProjectEditorState;
};

export const PROJECT_VERSION = 1;

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const str = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.length > 0 ? v : fallback;
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Chuẩn hóa project đọc từ JSON: điền mặc định cho trường thiếu, kẹp giá trị hợp lệ. */
export function normalizeProject(raw: unknown): ProjectFile {
  if (!raw || typeof raw !== "object") throw new Error("File project không hợp lệ.");
  const p = raw as Record<string, unknown>;
  const version = num(p.version, 0);
  if (version > PROJECT_VERSION) {
    throw new Error(
      `File project thuộc phiên bản mới hơn (v${version}). Hãy cập nhật Smart Screen Recorder.`
    );
  }
  const e = (p.editor && typeof p.editor === "object" ? p.editor : {}) as Record<string, unknown>;
  const roiRaw = (e.roi && typeof e.roi === "object" ? e.roi : {}) as Record<string, unknown>;
  const eventsRaw = Array.isArray(p.events) ? p.events : [];
  const events: ProjectCursorEvent[] = eventsRaw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x) => {
      const ev: ProjectCursorEvent = {
        t: Math.max(0, Math.round(num(x.t, 0))),
        x: clamp(num(x.x, 0.5), 0, 1),
        y: clamp(num(x.y, 0.5), 0, 1),
        kind: str(x.kind, "move"),
      };
      if (typeof x.key === "string" && x.key.length > 0) ev.key = x.key.slice(0, 40);
      return ev;
    })
    .sort((a, b) => a.t - b.t);
  const overlaysRaw = Array.isArray(e.textOverlays) ? e.textOverlays : [];
  const textOverlays: ProjectTextOverlay[] = overlaysRaw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x, i) => ({
      id: num(x.id, i + 1),
      text: typeof x.text === "string" ? x.text : "",
      start: Math.max(0, num(x.start, 0)),
      end: Math.max(0, num(x.end, 0)),
      x: clamp(num(x.x, 0.5), 0, 1),
      y: clamp(num(x.y, 0.85), 0, 1),
      size: clamp(num(x.size, 36), 8, 160),
      color: str(x.color, "#ffffff"),
      bgEnabled: bool(x.bgEnabled, true),
      bgColor: str(x.bgColor, "#000000"),
      bgRadius: clamp(num(x.bgRadius, 0.3), 0, 1),
      bold: bool(x.bold, true),
      italic: bool(x.italic, false),
    }));

  const mediaRaw = Array.isArray(e.mediaOverlays) ? e.mediaOverlays : [];
  const mediaOverlays: ProjectMediaOverlay[] = mediaRaw
    .filter(
      (x): x is Record<string, unknown> =>
        !!x && typeof x === "object" && typeof x.path === "string" && x.path.length > 0
    )
    .map((x, i) => {
      const path = x.path as string;
      const start = Math.max(0, num(x.start, 0));
      const endRaw = num(x.end, start + 3);
      return {
        id: num(x.id, i + 1),
        kind: x.kind === "video" ? ("video" as const) : ("image" as const),
        path,
        name: str(x.name, path.split(/[\\/]/).pop() ?? path),
        start,
        end: endRaw > start ? endRaw : start + 0.1,
        x: clamp(num(x.x, 0.325), 0, 1),
        y: clamp(num(x.y, 0.325), 0, 1),
        w: clamp(num(x.w, 0.35), 0.01, 1),
        h: clamp(num(x.h, 0.35), 0.01, 1),
        radius: clamp(num(x.radius, 16), 0, 256),
        opacity: clamp(num(x.opacity, 1), 0, 1),
        shadow: bool(x.shadow, true),
        volume: clamp(num(x.volume, 0.8), 0, 1),
        muted: bool(x.muted, true),
        loop: bool(x.loop, false),
        trimStart: Math.max(0, num(x.trimStart, 0)),
        naturalW: clamp(Math.round(num(x.naturalW, 0)), 0, 100000),
        naturalH: clamp(Math.round(num(x.naturalH, 0)), 0, 100000),
        sourceDuration: Math.max(0, num(x.sourceDuration, 0)),
      };
    });

  const cutsRaw = Array.isArray(e.cutRanges) ? e.cutRanges : [];
  const cutRanges = normalizeCutRanges(
    cutsRaw
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .map((x, i) => ({
        id: num(x.id, i + 1),
        start: Math.max(0, num(x.start, 0)),
        end: Math.max(0, num(x.end, 0)),
      }))
  );
  const speedRaw = Array.isArray(e.speedSegments) ? e.speedSegments : [];
  const speedSegments = normalizeSpeedSegments(
    speedRaw
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .map((x, i) => ({
        id: num(x.id, i + 1),
        start: Math.max(0, num(x.start, 0)),
        end: Math.max(0, num(x.end, 0)),
        speed: clampSpeed(num(x.speed, 1)),
      }))
  );
  const splitPoints = (Array.isArray(e.splitPoints) ? e.splitPoints : [])
    .map((v) => num(v, -1))
    .filter((v) => v >= 0)
    .sort((a, b) => a - b)
    .filter((v, i, arr) => i === 0 || v - arr[i - 1] > 0.05);
  const blurRaw = Array.isArray(e.blurRegions) ? e.blurRegions : [];
  const blurRegions: ProjectBlurRegion[] = blurRaw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x, i) => {
      const start = Math.max(0, num(x.start, 0));
      const endRaw = num(x.end, start + 3);
      return {
        id: num(x.id, i + 1),
        start,
        end: endRaw > start ? endRaw : start + 0.1,
        x: clamp(num(x.x, 0.35), 0, 1),
        y: clamp(num(x.y, 0.4), 0, 1),
        w: clamp(num(x.w, 0.3), 0.01, 1),
        h: clamp(num(x.h, 0.15), 0.01, 1),
        strength: clamp(num(x.strength, 16), 1, 40),
        mode: x.mode === "pixelate" ? ("pixelate" as const) : ("blur" as const),
      };
    });

  const hex = (v: unknown, fallback: string): string =>
    typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
  const hlRaw = Array.isArray(e.highlightRegions) ? e.highlightRegions : [];
  const highlightRegions: ProjectHighlightRegion[] = hlRaw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x, i) => {
      const start = Math.max(0, num(x.start, 0));
      const endRaw = num(x.end, start + 3);
      const hx = clamp(num(x.x, 0.25), 0, 0.98);
      const hy = clamp(num(x.y, 0.25), 0, 0.98);
      return {
        id: num(x.id, i + 1),
        start,
        end: endRaw > start ? endRaw : start + 0.1,
        x: hx,
        y: hy,
        w: clamp(num(x.w, 0.5), 0.02, 1 - hx),
        h: clamp(num(x.h, 0.5), 0.02, 1 - hy),
        blurEnabled: bool(x.blurEnabled, false),
        blurStrength: clamp(num(x.blurStrength, 12), 1, 40),
        dimEnabled: bool(x.dimEnabled, true),
        dimColor: hex(x.dimColor, "#000000"),
        dimOpacity: clamp(num(x.dimOpacity, 0.55), 0, 0.85),
        borderColor: hex(x.borderColor, "#35a7ff"),
        borderWidth: clamp(num(x.borderWidth, 2), 0, 16),
        borderRadius: clamp(num(x.borderRadius, 6), 0, 32),
        borderStyle: x.borderStyle === "dashed" ? ("dashed" as const) : ("solid" as const),
        freezeFrame: bool(x.freezeFrame, false),
      };
    });

  const colorFilter = normalizeColorGrade(e.colorFilter);
  const colorSegsRaw = Array.isArray(e.colorSegments) ? e.colorSegments : [];
  const colorSegments = normalizeColorSegments(
    colorSegsRaw
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .map((x, i) => ({
        id: num(x.id, i + 1),
        start: Math.max(0, num(x.start, 0)),
        end: Math.max(0, num(x.end, 0)),
        ...normalizeColorGrade(x),
      }))
  );
  const colorRegsRaw = Array.isArray(e.colorRegions) ? e.colorRegions : [];
  const colorRegions: ProjectColorRegion[] = colorRegsRaw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x, i) => {
      const start = Math.max(0, num(x.start, 0));
      const endRaw = num(x.end, start + 3);
      const rx = clamp(num(x.x, 0.25), 0, 0.98);
      const ry = clamp(num(x.y, 0.25), 0, 0.98);
      return {
        id: num(x.id, i + 1),
        start,
        end: endRaw > start ? endRaw : start + 0.1,
        x: rx,
        y: ry,
        w: clamp(num(x.w, 0.4), 0.02, 1 - rx),
        h: clamp(num(x.h, 0.35), 0.02, 1 - ry),
        ...normalizeColorGrade(x),
      };
    });

  return {
    version: 1,
    app: "Smart Screen Recorder",
    savedAt: typeof p.savedAt === "string" ? p.savedAt : "",
    videoPath: typeof p.videoPath === "string" ? p.videoPath : "",
    duration: Math.max(0, num(p.duration, 0)),
    sourceAspect: clamp(num(p.sourceAspect, 16 / 10), 0.1, 10),
    events,
    editor: {
      zoom: clamp(num(e.zoom, 1.65), 1, 3.5),
      stability: clamp(num(e.stability, 0.75), 0, 1),
      zoomIn: clamp(num(e.zoomIn, 1.0), 0.1, 3),
      zoomOut: clamp(num(e.zoomOut, 1.35), 0.1, 3),
      hold: clamp(num(e.hold, 1.8), 0, 10),
      anticipate: bool(e.anticipate, true),
      zoomLead: clamp(num(e.zoomLead, 0.7), 0.3, 1.5),
      mouseZoomEnabled: bool(e.mouseZoomEnabled, true),
      smoothing: clamp(num(e.smoothing, 0.55), 0, 1),
      highlight: clamp(num(e.highlight, 64), 0, 200),
      cursorStyle: str(e.cursorStyle, "classic"),
      cursorSize: clamp(num(e.cursorSize, 1), 0.3, 3),
      highlightColor: str(e.highlightColor, "#facc15"),
      cursorVisibility: str(e.cursorVisibility, "always"),
      cursorHideIdle: bool(e.cursorHideIdle, false),
      bg: str(e.bg, "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)"),
      paddingPct: clamp(num(e.paddingPct, 5), 0, 30),
      borderRadius: clamp(num(e.borderRadius, 16), 0, 64),
      exportAspect: str(e.exportAspect, "original"),
      exportFormat: str(e.exportFormat, "mp4"),
      exportFps: clamp(Math.round(num(e.exportFps, 30)), 1, 120),
      compression: str(e.compression, "balanced"),
      exportResolution: ["720", "1080", "1440", "source"].includes(
        typeof e.exportResolution === "string" ? e.exportResolution : ""
      )
        ? (e.exportResolution as string)
        : "source",
      crfValue: clamp(Math.round(num(e.crfValue, 23)), 14, 34),
      bgImagePath: typeof e.bgImagePath === "string" ? e.bgImagePath : "",
      bgPresetId: typeof e.bgPresetId === "string" ? e.bgPresetId : "",
      shadowEnabled: bool(e.shadowEnabled, true),
      shadowStrength: clamp(num(e.shadowStrength, 0.52), 0, 1),
      encoderPreset: ["auto", "superfast", "veryfast", "fast", "medium", "slow"].includes(
        typeof e.encoderPreset === "string" ? e.encoderPreset : ""
      )
        ? (e.encoderPreset as string)
        : "auto",
      rateMode: e.rateMode === "bitrate" ? "bitrate" : "crf",
      bitrateMbps: clamp(num(e.bitrateMbps, 12), 1, 80),
      trimStart: Math.max(0, num(e.trimStart, 0)),
      trimEnd: Math.max(0, num(e.trimEnd, 0)),
      cutRanges,
      splitPoints,
      globalSpeed: clampSpeed(num(e.globalSpeed, 1)),
      speedSegments,
      blurRegions,
      highlightRegions,
      colorFilter,
      colorSegments,
      colorRegions,
      keystrokesEnabled: bool(e.keystrokesEnabled, true),
      keystrokeSize: clamp(num(e.keystrokeSize, 30), 16, 64),
      textOverlays,
      mediaOverlays,
      monitorIndex: Math.max(0, Math.round(num(e.monitorIndex, 0))),
      roiEnabled: bool(e.roiEnabled, false),
      roi: {
        x: clamp(num(roiRaw.x, 0.1), 0, 0.99),
        y: clamp(num(roiRaw.y, 0.1), 0, 0.99),
        width: clamp(num(roiRaw.width, 0.8), 0.01, 1),
        height: clamp(num(roiRaw.height, 0.8), 0.01, 1),
      },
    },
  };
}

export function parseProject(json: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("File project bị hỏng (không đọc được JSON).");
  }
  return normalizeProject(raw);
}

export function serializeProject(p: ProjectFile): string {
  return JSON.stringify(p, null, 2);
}

/**
 * Chuỗi canonical để so sánh "có thay đổi chưa lưu" — bỏ savedAt/duration/sourceAspect
 * (duration có thể lệch nhẹ khi video nạp lại metadata).
 */
export function canonicalProject(p: ProjectFile): string {
  const { savedAt: _s, duration: _d, sourceAspect: _a, ...rest } = p;
  return JSON.stringify(rest);
}

export function projectNameFromPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.ssrproj$/i, "") || base;
}

// ── Ánh xạ thời gian ripple (dùng chung preview; export.rs có bản tương đương) ──

/** Gộp các đoạn cắt chồng/lấn nhau, bỏ đoạn quá ngắn, sắp xếp theo thời gian. */
export function normalizeCutRanges(cuts: ProjectCutRange[]): ProjectCutRange[] {
  const sorted = cuts
    .filter((c) => c.end - c.start > 0.05)
    .map((c) => ({ id: c.id, start: Math.max(0, c.start), end: Math.max(0, c.end) }))
    .sort((a, b) => a.start - b.start);
  const out: ProjectCutRange[] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.start <= last.end + 0.001) {
      last.end = Math.max(last.end, c.end);
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

/** Các đoạn còn giữ lại trong [trimStart, trimEnd] sau khi trừ đoạn cắt. */
export function keptSegments(
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[]
): { start: number; end: number }[] {
  const segs: { start: number; end: number }[] = [];
  let cur = trimStart;
  for (const c of normalizeCutRanges(cuts)) {
    const cs = Math.max(c.start, trimStart);
    const ce = Math.min(c.end, trimEnd);
    if (ce <= trimStart || cs >= trimEnd) continue;
    if (cs > cur + 0.001) segs.push({ start: cur, end: cs });
    cur = Math.max(cur, ce);
  }
  if (trimEnd > cur + 0.001) segs.push({ start: cur, end: trimEnd });
  return segs;
}

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 4;

/** Kẹp tốc độ vào 0.5–4x; giá trị hỏng -> 1x. */
export function clampSpeed(v: number): number {
  return Number.isFinite(v) ? clamp(v, MIN_SPEED, MAX_SPEED) : 1;
}

/**
 * Chuẩn hóa đoạn tốc độ: đoạn THÊM SAU thắng đoạn trước ở phần chồng nhau
 * (đoạn cũ bị cắt/tách quanh đoạn mới), bỏ đoạn quá ngắn, gộp đoạn kề nhau
 * cùng tốc độ, sắp xếp theo thời gian. Kết quả không bao giờ chồng nhau.
 */
export function normalizeSpeedSegments(segs: ProjectSpeedSegment[]): ProjectSpeedSegment[] {
  let out: ProjectSpeedSegment[] = [];
  let nextId = segs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  for (const raw of segs) {
    const seg: ProjectSpeedSegment = {
      id: raw.id,
      start: Math.max(0, raw.start),
      end: Math.max(0, raw.end),
      speed: clampSpeed(raw.speed),
    };
    if (seg.end - seg.start <= 0.05) continue;
    const next: ProjectSpeedSegment[] = [];
    for (const o of out) {
      if (o.end <= seg.start + 0.001 || o.start >= seg.end - 0.001) {
        next.push(o);
        continue;
      }
      // Phần của đoạn cũ nằm ngoài đoạn mới được giữ lại (có thể thành 2 mảnh).
      if (o.start < seg.start - 0.001) next.push({ ...o, end: seg.start });
      // Mảnh sau điểm tách nhận id mới để không trùng key/lựa chọn trong UI.
      if (o.end > seg.end + 0.001) next.push({ ...o, id: nextId++, start: seg.end });
    }
    next.push(seg);
    out = next.filter((o) => o.end - o.start > 0.05);
  }
  out.sort((a, b) => a.start - b.start);
  const merged: ProjectSpeedSegment[] = [];
  for (const o of out) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.speed - o.speed) < 1e-9 && o.start <= last.end + 0.001) {
      last.end = Math.max(last.end, o.end);
    } else {
      merged.push({ ...o });
    }
  }
  return merged;
}

/** Tốc độ hiệu dụng tại thời điểm nguồn t: đoạn riêng thắng toàn cục. */
export function effectiveSpeedAt(
  t: number,
  globalSpeed: number,
  speedSegments: ProjectSpeedSegment[]
): number {
  const seg = speedSegments.find((s) => t >= s.start && t < s.end);
  return clampSpeed(seg ? seg.speed : globalSpeed);
}

/** Một mảnh thời gian còn giữ có tốc độ không đổi, kèm mốc thời gian bản xuất. */
export type SpeedSpan = {
  start: number;
  end: number;
  speed: number;
  outStart: number;
  outEnd: number;
};

/**
 * Ánh xạ thời gian duy nhất (preview + export.rs bản tương đương):
 * keptSegments (trim trừ cắt ripple) được chia tại mọi biên đoạn tốc độ;
 * thời gian xuất = tích phân thời gian nguồn còn giữ / tốc độ hiệu dụng.
 */
export function speedSpans(
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[],
  globalSpeed = 1,
  speedSegments: ProjectSpeedSegment[] = []
): SpeedSpan[] {
  const segs = normalizeSpeedSegments(speedSegments);
  const spans: SpeedSpan[] = [];
  let out = 0;
  for (const kept of keptSegments(trimStart, trimEnd, cuts)) {
    const bounds = [kept.start, kept.end];
    for (const s of segs) {
      if (s.start > kept.start && s.start < kept.end) bounds.push(s.start);
      if (s.end > kept.start && s.end < kept.end) bounds.push(s.end);
    }
    bounds.sort((a, b) => a - b);
    for (let i = 0; i + 1 < bounds.length; i++) {
      const a = bounds[i];
      const b = bounds[i + 1];
      if (b - a <= 0.0005) continue;
      const speed = effectiveSpeedAt((a + b) / 2, globalSpeed, segs);
      const outEnd = out + (b - a) / speed;
      const last = spans[spans.length - 1];
      if (last && Math.abs(last.speed - speed) < 1e-9 && Math.abs(last.end - a) < 0.001) {
        last.end = b;
        last.outEnd = outEnd;
      } else {
        spans.push({ start: a, end: b, speed, outStart: out, outEnd });
      }
      out = outEnd;
    }
  }
  return spans;
}

export function outputDuration(
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[],
  globalSpeed = 1,
  speedSegments: ProjectSpeedSegment[] = []
): number {
  const spans = speedSpans(trimStart, trimEnd, cuts, globalSpeed, speedSegments);
  return spans.length ? spans[spans.length - 1].outEnd : 0;
}

/** Thời gian nguồn -> thời gian bản xuất (null nếu nằm trong đoạn cắt). */
export function sourceToOutput(
  t: number,
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[],
  globalSpeed = 1,
  speedSegments: ProjectSpeedSegment[] = []
): number | null {
  for (const s of speedSpans(trimStart, trimEnd, cuts, globalSpeed, speedSegments)) {
    if (t >= s.start && t <= s.end) return s.outStart + (t - s.start) / s.speed;
  }
  return null;
}

/**
 * Như sourceToOutput nhưng kẹp vào bản xuất: t trong đoạn cắt -> mốc xuất tại
 * điểm nối ripple; t ngoài trim -> ngoại suy theo tốc độ ở biên gần nhất.
 * Dùng cho cửa sổ overlay bắt đầu/kết thúc trong đoạn cắt hoặc ngoài trim.
 */
export function sourceToOutputClamped(
  t: number,
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[],
  globalSpeed = 1,
  speedSegments: ProjectSpeedSegment[] = []
): number {
  const spans = speedSpans(trimStart, trimEnd, cuts, globalSpeed, speedSegments);
  if (!spans.length) return 0;
  const first = spans[0];
  const last = spans[spans.length - 1];
  if (t <= first.start) return first.outStart - (first.start - t) / first.speed;
  if (t >= last.end) return last.outEnd + (t - last.end) / last.speed;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (t >= s.start && t <= s.end) return s.outStart + (t - s.start) / s.speed;
    const next = spans[i + 1];
    if (next && t > s.end && t < next.start) return s.outEnd;
  }
  return last.outEnd;
}

/** Thời gian bản xuất -> thời gian nguồn (null nếu ngoài bản xuất). */
export function outputToSource(
  outT: number,
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[],
  globalSpeed = 1,
  speedSegments: ProjectSpeedSegment[] = []
): number | null {
  const spans = speedSpans(trimStart, trimEnd, cuts, globalSpeed, speedSegments);
  for (const s of spans) {
    if (outT >= s.outStart && outT <= s.outEnd) {
      return s.start + (outT - s.outStart) * s.speed;
    }
  }
  return null;
}

export function cutAt(t: number, cuts: ProjectCutRange[]): ProjectCutRange | null {
  return normalizeCutRanges(cuts).find((c) => t >= c.start && t < c.end) ?? null;
}

// ── Chỉnh toạ độ mốc click/zoom (0–100% <-> 0–1) ─────────────────────────────

/**
 * Đọc chuỗi phần trăm (0–100) người dùng nhập thành toạ độ chuẩn hóa 0–1.
 * Trả về null khi rỗng hoặc không phải số hữu hạn để không làm hỏng state.
 */
export function parseCoordPercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clamp(parsed, 0, 100) / 100;
}

/** Định dạng toạ độ 0–1 thành chuỗi phần trăm 0–100 gọn (tối đa 1 chữ số thập phân). */
export function formatCoordPercent(norm: number): string {
  const safe = Number.isFinite(norm) ? clamp(norm, 0, 1) : 0.5;
  return String(Math.round(safe * 1000) / 10);
}

/**
 * Cập nhật bất biến toạ độ x/y (chuẩn hóa 0–1) của một mốc sự kiện cụ thể.
 * Giá trị ngoài 0–1 được kẹp; giá trị không hữu hạn bị bỏ qua.
 */
export function updateEventPosition<T extends ProjectCursorEvent>(
  events: T[],
  target: T,
  patch: { x?: number; y?: number }
): { events: T[]; updated: T } {
  const nextX =
    patch.x !== undefined && Number.isFinite(patch.x) ? clamp(patch.x, 0, 1) : target.x;
  const nextY =
    patch.y !== undefined && Number.isFinite(patch.y) ? clamp(patch.y, 0, 1) : target.y;
  if (nextX === target.x && nextY === target.y) {
    return { events, updated: target };
  }
  const updated: T = { ...target, x: nextX, y: nextY };
  return {
    events: events.map((ev) => (ev === target ? updated : ev)),
    updated,
  };
}

// ── Vùng nổi bật (highlight region): lọc theo thời gian + fade khớp export.rs ──

/** Kiểm tra vùng nổi bật có đang hoạt động tại thời điểm t hay không (khớp export.rs). */
export function isHighlightRegionActive(
  region: Pick<ProjectHighlightRegion, "start" | "end">,
  t: number
): boolean {
  if (!Number.isFinite(t) || !Number.isFinite(region.start) || !Number.isFinite(region.end)) {
    return false;
  }
  return region.end > region.start && t >= region.start && t <= region.end;
}

/** Lọc các vùng nổi bật đang hoạt động tại thời điểm t (dùng chung cho dim/blur + viền preview). */
export function activeHighlightRegions<T extends Pick<ProjectHighlightRegion, "start" | "end">>(
  regions: readonly T[],
  t: number
): T[] {
  return regions.filter((r) => isHighlightRegionActive(r, t));
}

/** Alpha fade vùng nổi bật: vào 180ms ease-out, ra 150ms ease-in (khớp export.rs::highlight_fade_alpha). */
export function highlightFadeAlpha(
  region: Pick<ProjectHighlightRegion, "start" | "end">,
  t: number
): number {
  if (!isHighlightRegionActive(region, t)) return 0;
  const dur = region.end - region.start;
  const fadeIn = Math.min(0.18, dur / 2);
  const fadeOut = Math.min(0.15, dur / 2);
  let alpha = 1;
  if (fadeIn > 0 && t < region.start + fadeIn) {
    const q = Math.min(1, Math.max(0, (t - region.start) / fadeIn));
    alpha = Math.min(alpha, 1 - Math.pow(1 - q, 3));
  }
  if (fadeOut > 0 && t > region.end - fadeOut) {
    const q = Math.min(1, Math.max(0, (t - (region.end - fadeOut)) / fadeOut));
    alpha = Math.min(alpha, 1 - Math.pow(q, 3));
  }
  return Math.min(1, Math.max(0, alpha));
}

/** Thời điểm preview lý tưởng khi chọn/tạo vùng nổi bật: sau fade-in để thấy ngay hiệu ứng (P1-1). */
export function highlightPreviewTime(
  region: Pick<ProjectHighlightRegion, "start" | "end">
): number {
  const dur = Math.max(0, region.end - region.start);
  if (dur <= 0) return region.start;
  return Math.min(region.end, region.start + Math.min(0.2, dur / 2));
}

/** Chuyển toạ độ chuột trên khung `.screen` sang screen-space 0..1 khi đang zoom/pan (P0-3). */
export function screenCoordsFromStagePoint(
  clientX: number,
  clientY: number,
  screenRect: { left: number; top: number; width: number; height: number },
  cxEff: number,
  cyEff: number,
  scale: number
): { x: number; y: number } {
  const s = Number.isFinite(scale) && scale > 0.01 ? scale : 1;
  const fx = (clientX - screenRect.left) / Math.max(1, screenRect.width);
  const fy = (clientY - screenRect.top) / Math.max(1, screenRect.height);
  return {
    x: clamp(cxEff + (fx - 0.5) / s, 0, 1),
    y: clamp(cyEff + (fy - 0.5) / s, 0, 1),
  };
}

/** Kiểm tra vùng mờ có đang hoạt động tại thời điểm t (P1-11, khớp export.rs). */
export function isBlurRegionActive(
  region: Pick<ProjectBlurRegion, "start" | "end">,
  t: number
): boolean {
  if (!Number.isFinite(t) || !Number.isFinite(region.start) || !Number.isFinite(region.end)) {
    return false;
  }
  return region.end > region.start && t >= region.start && t <= region.end;
}

export function activeBlurRegions<T extends Pick<ProjectBlurRegion, "start" | "end">>(
  regions: readonly T[],
  t: number
): T[] {
  return regions.filter((r) => isBlurRegionActive(r, t));
}

/** Vùng đóng băng hình đang kích hoạt tại t (P1-3): chọn vùng có start sớm nhất
 *  (đơn điệu, không giật lùi), kẹp >= trimStart, bỏ qua nếu start nằm trong đoạn cắt. */
export function freezeSceneTimeClamped(
  regions: readonly ProjectHighlightRegion[],
  t: number,
  trimStart = 0,
  cuts: ProjectCutRange[] = []
): { region: ProjectHighlightRegion; sceneTime: number } | null {
  let best: { region: ProjectHighlightRegion; sceneTime: number } | null = null;
  for (const r of regions) {
    if (!r.freezeFrame || r.end <= r.start || t < r.start || t >= r.end) continue;
    const clamped = Math.max(r.start, trimStart);
    if (clamped >= r.end || cutAt(clamped, cuts)) continue;
    if (!best || clamped < best.sceneTime) {
      best = { region: r, sceneTime: clamped };
    }
  }
  return best;
}

/** Lọc bỏ event phím tắt (kind === "key") để không kéo con trỏ về tâm (0.5, 0.5) (P1-5). */
export function filterPointerEvents<T extends ProjectCursorEvent>(events: readonly T[]): T[] {
  return events.filter((e) => e.kind !== "key");
}

/** Keycap phím tắt đang hiện tại thời điểm t: lọc ngoài trim và trong đoạn cắt (P1-10). */
export function activeKeycapAt(
  events: readonly ProjectCursorEvent[],
  t: number,
  trimStart: number,
  trimEnd: number,
  cuts: ProjectCutRange[]
): string | null {
  let label: string | null = null;
  for (const e of events) {
    if (e.kind !== "key" || !e.key) continue;
    const et = e.t / 1000;
    if (et > t) break;
    if (et < trimStart - 0.001 || (trimEnd > 0 && et > trimEnd + 0.001)) continue;
    if (cutAt(et, cuts)) continue;
    if (t - et <= 1.4) label = e.key;
  }
  return label;
}

/** Tạo biểu thức CSS `url("...")` an toàn cho đường dẫn chứa `(`, `)`, `'`, `"` (P2-6). */
export function safeCssUrl(url: string): string {
  return `url("${url.replace(/["\\]/g, "\\$&")}")`;
}

// ── Bộ lọc màu theo đoạn thời gian & vùng khoanh màn hình ──────────────────────

/**
 * Chuẩn hóa đoạn màu: đoạn thêm sau thắng phần chồng nhau (cắt/tách đoạn cũ
 * quanh đoạn mới), bỏ đoạn quá ngắn (<=0.05s), sắp xếp theo start.
 */
export function normalizeColorSegments(segs: ProjectColorSegment[]): ProjectColorSegment[] {
  let out: ProjectColorSegment[] = [];
  let nextId = segs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  for (const raw of segs) {
    const grade = normalizeColorGrade(raw);
    const seg: ProjectColorSegment = {
      id: raw.id,
      start: Math.max(0, Number.isFinite(raw.start) ? raw.start : 0),
      end: Math.max(0, Number.isFinite(raw.end) ? raw.end : 0),
      ...grade,
    };
    if (seg.end - seg.start <= 0.05) continue;
    const next: ProjectColorSegment[] = [];
    for (const o of out) {
      if (o.end <= seg.start + 0.001 || o.start >= seg.end - 0.001) {
        next.push(o);
        continue;
      }
      if (o.start < seg.start - 0.001) next.push({ ...o, end: seg.start });
      if (o.end > seg.end + 0.001) next.push({ ...o, id: nextId++, start: seg.end });
    }
    next.push(seg);
    out = next.filter((o) => o.end - o.start > 0.05);
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/** Bộ lọc cơ sở tại thời điểm t: đoạn màu (nếu có) GHI ĐÈ toàn video (không cộng dồn). */
export function effectiveColorAt(
  t: number,
  globalColor: ColorGrade,
  colorSegments: readonly ProjectColorSegment[]
): ColorGrade {
  const seg = colorSegments.find((s) => s.end > s.start && t >= s.start && t < s.end);
  return seg
    ? {
        preset: seg.preset,
        brightness: seg.brightness,
        contrast: seg.contrast,
        saturation: seg.saturation,
        temperature: seg.temperature,
      }
    : globalColor;
}

/** Kiểm tra vùng lọc màu có đang hoạt động tại t (khớp export.rs). */
export function isColorRegionActive(
  region: Pick<ProjectColorRegion, "start" | "end">,
  t: number
): boolean {
  if (!Number.isFinite(t) || !Number.isFinite(region.start) || !Number.isFinite(region.end)) {
    return false;
  }
  return region.end > region.start && t >= region.start && t <= region.end;
}

/** Các vùng lọc màu đang hoạt động tại t, giữ nguyên thứ tự danh sách (áp tuần tự trên cơ sở). */
export function activeColorRegions<T extends Pick<ProjectColorRegion, "start" | "end">>(
  regions: readonly T[],
  t: number
): T[] {
  return regions.filter((r) => isColorRegionActive(r, t));
}
