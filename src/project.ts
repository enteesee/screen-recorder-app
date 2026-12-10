/**
 * Định dạng file project (.ssrproj) — JSON có version.
 * Lưu đường dẫn video gốc + toàn bộ sự kiện chuột/click + toàn bộ trạng thái editor
 * để mở lại khôi phục đúng phiên chỉnh sửa.
 */

export type ProjectCursorEvent = { t: number; x: number; y: number; kind: string };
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

export type ProjectEditorState = {
  // Camera & zoom
  zoom: number;
  stability: number;
  zoomIn: number;
  zoomOut: number;
  hold: number;
  anticipate: boolean;
  zoomLead: number;
  // Con trỏ & highlight
  smoothing: number;
  highlight: number;
  cursorStyle: string;
  cursorSize: number;
  highlightColor: string;
  cursorVisibility: string;
  // Khung hình & xuất
  bg: string;
  paddingPct: number;
  borderRadius: number;
  exportAspect: string;
  exportFormat: string;
  exportFps: number;
  compression: string;
  // Cắt đoạn
  trimStart: number;
  trimEnd: number;
  // Chữ theo thời điểm
  textOverlays: ProjectTextOverlay[];
  // Ảnh/video overlay chèn lên video chính — tính năng đợt sau;
  // để sẵn trường rỗng để file cũ không vỡ khi mở bằng bản mới.
  mediaOverlays: unknown[];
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
    .map((x) => ({
      t: Math.max(0, Math.round(num(x.t, 0))),
      x: clamp(num(x.x, 0.5), 0, 1),
      y: clamp(num(x.y, 0.5), 0, 1),
      kind: str(x.kind, "move"),
    }))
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
      smoothing: clamp(num(e.smoothing, 0.55), 0, 1),
      highlight: clamp(num(e.highlight, 64), 0, 200),
      cursorStyle: str(e.cursorStyle, "classic"),
      cursorSize: clamp(num(e.cursorSize, 1), 0.3, 3),
      highlightColor: str(e.highlightColor, "#facc15"),
      cursorVisibility: str(e.cursorVisibility, "always"),
      bg: str(e.bg, "linear-gradient(135deg,#1e1b4b,#4338ca 52%,#7e22ce)"),
      paddingPct: clamp(num(e.paddingPct, 5), 0, 30),
      borderRadius: clamp(num(e.borderRadius, 16), 0, 64),
      exportAspect: str(e.exportAspect, "original"),
      exportFormat: str(e.exportFormat, "mp4"),
      exportFps: clamp(Math.round(num(e.exportFps, 30)), 1, 120),
      compression: str(e.compression, "balanced"),
      trimStart: Math.max(0, num(e.trimStart, 0)),
      trimEnd: Math.max(0, num(e.trimEnd, 0)),
      textOverlays,
      mediaOverlays: Array.isArray(e.mediaOverlays) ? e.mediaOverlays : [],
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
