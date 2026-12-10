/**
 * Thao tác timeline kiểu DaVinci Resolve (thuần hàm, dùng chung cho UI + test):
 * - Sao chép / Dán tại playhead / Nhân đôi cho 8 loại đối tượng timeline
 * - Dán thuộc tính (Paste Attributes) chọn lọc theo nhóm thuộc tính hợp lệ,
 *   giữ nguyên id, start/end (hoặc t của mốc click) của mục đích
 * - Kéo thân (move), kéo 2 mép (trim-start / trim-end), Alt/Option+kéo nhân đôi
 * - Snapping hút vào playhead, mép mục khác, điểm tách, trim in/out
 */

import type {
  ProjectBlurRegion,
  ProjectColorRegion,
  ProjectColorSegment,
  ProjectCursorEvent,
  ProjectHighlightRegion,
  ProjectMediaOverlay,
  ProjectSpeedSegment,
  ProjectTextOverlay,
} from "./project";

export type TimelineItemKind =
  | "text"
  | "media"
  | "blur"
  | "highlight"
  | "speed"
  | "colorSegment"
  | "colorRegion"
  | "click";

export type TimelineClipboard =
  | { kind: "text"; item: ProjectTextOverlay }
  | { kind: "media"; item: ProjectMediaOverlay }
  | { kind: "blur"; item: ProjectBlurRegion }
  | { kind: "highlight"; item: ProjectHighlightRegion }
  | { kind: "speed"; item: ProjectSpeedSegment }
  | { kind: "colorSegment"; item: ProjectColorSegment }
  | { kind: "colorRegion"; item: ProjectColorRegion }
  | { kind: "click"; item: ProjectCursorEvent };

export type AttributeGroupDef = {
  id: string;
  label: string;
  desc: string;
  defaultChecked: boolean;
};

export const ATTRIBUTE_GROUPS: Record<TimelineItemKind, readonly AttributeGroupDef[]> = {
  text: [
    { id: "content", label: "Nội dung chữ", desc: "Đoạn văn bản hiển thị", defaultChecked: false },
    { id: "typography", label: "Kiểu chữ", desc: "Đậm / nghiêng", defaultChecked: true },
    { id: "sizeColor", label: "Cỡ & màu chữ", desc: "Cỡ chữ và màu sắc", defaultChecked: true },
    { id: "position", label: "Vị trí", desc: "Tọa độ X/Y trên khung hình", defaultChecked: true },
    { id: "background", label: "Nền chữ", desc: "Bật/tắt nền, màu nền, bo góc", defaultChecked: true },
  ],
  media: [
    { id: "geometry", label: "Vị trí & kích thước", desc: "Tọa độ X/Y và kích thước W/H", defaultChecked: true },
    { id: "appearance", label: "Bo góc, độ mờ & bóng", desc: "Radius, opacity, shadow", defaultChecked: true },
    { id: "playback", label: "Âm lượng & lặp", desc: "Âm lượng, tắt tiếng, lặp, cắt đầu nguồn", defaultChecked: true },
  ],
  highlight: [
    { id: "dim", label: "Phủ tối nền", desc: "Bật/tắt, màu phủ và độ đậm", defaultChecked: true },
    { id: "blur", label: "Làm mờ nền", desc: "Bật/tắt và cường độ mờ nền", defaultChecked: true },
    { id: "border", label: "Viền & bo góc", desc: "Màu, độ dày, nét liền/đứt, bo góc", defaultChecked: true },
    { id: "freeze", label: "Đóng băng hình", desc: "Giữ khung hình tại điểm bắt đầu", defaultChecked: true },
    { id: "geometry", label: "Hình học vùng", desc: "Tọa độ và kích thước X/Y/W/H", defaultChecked: false },
  ],
  blur: [
    { id: "style", label: "Kiểu & cường độ", desc: "Blur / Pixelate và mức cường độ", defaultChecked: true },
    { id: "geometry", label: "Hình học vùng", desc: "Tọa độ và kích thước X/Y/W/H", defaultChecked: false },
  ],
  speed: [
    { id: "speed", label: "Giá trị tốc độ", desc: "Hệ số tốc độ 0.5×–4×", defaultChecked: true },
  ],
  colorSegment: [
    { id: "color", label: "Bộ lọc màu", desc: "Preset và 4 thanh Sáng / Tương phản / Bão hòa / Ấm-lạnh", defaultChecked: true },
  ],
  colorRegion: [
    { id: "color", label: "Bộ lọc màu", desc: "Preset và 4 thanh Sáng / Tương phản / Bão hòa / Ấm-lạnh", defaultChecked: true },
    { id: "geometry", label: "Hình học vùng", desc: "Tọa độ và kích thước X/Y/W/H", defaultChecked: false },
  ],
  click: [
    { id: "position", label: "Tọa độ tâm zoom X/Y", desc: "Sao chép vị trí X/Y sang mốc click đích", defaultChecked: true },
  ],
};

export function timelineKindLabel(kind: TimelineItemKind): string {
  switch (kind) {
    case "text": return "Chữ";
    case "media": return "Ảnh / Video";
    case "blur": return "Vùng mờ";
    case "highlight": return "Vùng nổi bật";
    case "speed": return "Đoạn tốc độ";
    case "colorSegment": return "Đoạn màu";
    case "colorRegion": return "Vùng lọc màu";
    case "click": return "Mốc click / zoom";
  }
}

export function defaultSelectedAttributeGroups(kind: TimelineItemKind): string[] {
  return ATTRIBUTE_GROUPS[kind].filter((g) => g.defaultChecked).map((g) => g.id);
}

/**
 * Dán thuộc tính kiểu DaVinci Resolve: chỉ chép các nhóm thuộc tính được chọn
 * từ `source` sang `target` (cùng loại), tuyệt đối KHÔNG đổi id, start/end (hoặc t).
 */
export function pasteAttributesToTarget(
  clipboard: TimelineClipboard,
  target: TimelineClipboard,
  selectedGroups: readonly string[]
): TimelineClipboard | null {
  if (clipboard.kind !== target.kind) return null;
  const has = (id: string) => selectedGroups.includes(id);

  switch (clipboard.kind) {
    case "text": {
      const src = clipboard.item;
      const dst = (target as { kind: "text"; item: ProjectTextOverlay }).item;
      return {
        kind: "text",
        item: {
          ...dst,
          ...(has("content") ? { text: src.text } : {}),
          ...(has("typography") ? { bold: src.bold, italic: src.italic } : {}),
          ...(has("sizeColor") ? { size: src.size, color: src.color } : {}),
          ...(has("position") ? { x: src.x, y: src.y } : {}),
          ...(has("background")
            ? { bgEnabled: src.bgEnabled, bgColor: src.bgColor, bgRadius: src.bgRadius }
            : {}),
        },
      };
    }
    case "media": {
      const src = clipboard.item;
      const dst = (target as { kind: "media"; item: ProjectMediaOverlay }).item;
      return {
        kind: "media",
        item: {
          ...dst,
          ...(has("geometry") ? { x: src.x, y: src.y, w: src.w, h: src.h } : {}),
          ...(has("appearance")
            ? { radius: src.radius, opacity: src.opacity, shadow: src.shadow }
            : {}),
          ...(has("playback")
            ? { volume: src.volume, muted: src.muted, loop: src.loop, trimStart: src.trimStart }
            : {}),
        },
      };
    }
    case "highlight": {
      const src = clipboard.item;
      const dst = (target as { kind: "highlight"; item: ProjectHighlightRegion }).item;
      return {
        kind: "highlight",
        item: {
          ...dst,
          ...(has("dim")
            ? { dimEnabled: src.dimEnabled, dimColor: src.dimColor, dimOpacity: src.dimOpacity }
            : {}),
          ...(has("blur")
            ? { blurEnabled: src.blurEnabled, blurStrength: src.blurStrength }
            : {}),
          ...(has("border")
            ? {
                borderColor: src.borderColor,
                borderWidth: src.borderWidth,
                borderRadius: src.borderRadius,
                borderStyle: src.borderStyle,
              }
            : {}),
          ...(has("freeze") ? { freezeFrame: src.freezeFrame } : {}),
          ...(has("geometry") ? { x: src.x, y: src.y, w: src.w, h: src.h } : {}),
        },
      };
    }
    case "blur": {
      const src = clipboard.item;
      const dst = (target as { kind: "blur"; item: ProjectBlurRegion }).item;
      return {
        kind: "blur",
        item: {
          ...dst,
          ...(has("style") ? { strength: src.strength, mode: src.mode } : {}),
          ...(has("geometry") ? { x: src.x, y: src.y, w: src.w, h: src.h } : {}),
        },
      };
    }
    case "speed": {
      const src = clipboard.item;
      const dst = (target as { kind: "speed"; item: ProjectSpeedSegment }).item;
      return {
        kind: "speed",
        item: {
          ...dst,
          ...(has("speed") ? { speed: src.speed } : {}),
        },
      };
    }
    case "colorSegment": {
      const src = clipboard.item;
      const dst = (target as { kind: "colorSegment"; item: ProjectColorSegment }).item;
      return {
        kind: "colorSegment",
        item: {
          ...dst,
          ...(has("color")
            ? {
                preset: src.preset,
                brightness: src.brightness,
                contrast: src.contrast,
                saturation: src.saturation,
                temperature: src.temperature,
              }
            : {}),
        },
      };
    }
    case "colorRegion": {
      const src = clipboard.item;
      const dst = (target as { kind: "colorRegion"; item: ProjectColorRegion }).item;
      return {
        kind: "colorRegion",
        item: {
          ...dst,
          ...(has("color")
            ? {
                preset: src.preset,
                brightness: src.brightness,
                contrast: src.contrast,
                saturation: src.saturation,
                temperature: src.temperature,
              }
            : {}),
          ...(has("geometry") ? { x: src.x, y: src.y, w: src.w, h: src.h } : {}),
        },
      };
    }
    case "click": {
      const src = clipboard.item;
      const dst = (target as { kind: "click"; item: ProjectCursorEvent }).item;
      return {
        kind: "click",
        item: {
          ...dst,
          ...(has("position") ? { x: src.x, y: src.y } : {}),
        },
      };
    }
  }
}

/** Tính khoảng [start, end] kẹp trong [0, duration] giữ tối đa độ dài gốc. */
export function clampSpanInDuration(
  desiredStart: number,
  spanLen: number,
  duration: number,
  minLen = 0.1
): { start: number; end: number } | null {
  const maxDur = duration > 0 ? duration : Math.max(desiredStart + spanLen, minLen);
  if (maxDur < minLen) return null;
  const len = Math.min(Math.max(minLen, spanLen), maxDur);
  const start = Math.max(0, Math.min(desiredStart, maxDur - len));
  const end = Math.min(maxDur, start + len);
  if (end - start < minLen - 1e-6) return null;
  return {
    start: Math.round(start * 1000) / 1000,
    end: Math.round(end * 1000) / 1000,
  };
}

/** Nhân đôi một mục có khoảng [start, end] đặt tại `targetStart` (hoặc nối tiếp sau mục gốc). */
export function cloneTimedItem<T extends { id: number; start: number; end: number }>(
  item: T,
  targetStart: number,
  duration: number,
  newId: number
): T | null {
  const len = Math.max(0.1, item.end - item.start);
  const span = clampSpanInDuration(targetStart, len, duration, 0.1);
  if (!span) return null;
  return {
    ...item,
    id: newId,
    start: span.start,
    end: span.end,
  };
}

/** Hút (snap) thời điểm t tới mốc gần nhất trong `snapPoints` nếu khoảng cách <= thresholdSec. */
export function snapTime(
  rawT: number,
  snapPoints: readonly number[],
  thresholdSec: number,
  enabled: boolean
): { time: number; snappedTo: number | null } {
  if (!enabled || thresholdSec <= 0 || snapPoints.length === 0) {
    return { time: rawT, snappedTo: null };
  }
  let bestDist = thresholdSec;
  let bestPoint: number | null = null;
  for (const p of snapPoints) {
    if (!Number.isFinite(p)) continue;
    const d = Math.abs(rawT - p);
    if (d <= bestDist) {
      bestDist = d;
      bestPoint = p;
    }
  }
  return bestPoint !== null
    ? { time: bestPoint, snappedTo: bestPoint }
    : { time: rawT, snappedTo: null };
}

/**
 * Tính khoảng [start, end] mới khi kéo trên timeline:
 * - "move": giữ nguyên độ dài, hút cả mép trái lẫn mép phải vào snapPoints
 * - "trim-start": đổi mép trái (tối thiểu dài minLen)
 * - "trim-end": đổi mép phải (tối thiểu dài minLen)
 */
export function computeDraggedSpan(
  mode: "move" | "trim-start" | "trim-end",
  origStart: number,
  origEnd: number,
  deltaSec: number,
  duration: number,
  snapPoints: readonly number[],
  snapThresholdSec: number,
  snapEnabled: boolean,
  minLen = 0.1
): { start: number; end: number; snappedTo: number | null } {
  const maxDur = duration > 0 ? duration : Math.max(origEnd + Math.abs(deltaSec), minLen);
  if (mode === "move") {
    const len = Math.max(minLen, origEnd - origStart);
    let rawStart = Math.max(0, Math.min(maxDur - len, origStart + deltaSec));
    let snappedTo: number | null = null;
    if (snapEnabled && snapThresholdSec > 0) {
      const sLeft = snapTime(rawStart, snapPoints, snapThresholdSec, true);
      const sRight = snapTime(rawStart + len, snapPoints, snapThresholdSec, true);
      const dLeft = sLeft.snappedTo !== null ? Math.abs(rawStart - sLeft.snappedTo) : Infinity;
      const dRight = sRight.snappedTo !== null ? Math.abs(rawStart + len - sRight.snappedTo) : Infinity;
      if (dLeft <= dRight && sLeft.snappedTo !== null) {
        rawStart = Math.max(0, Math.min(maxDur - len, sLeft.snappedTo));
        snappedTo = sLeft.snappedTo;
      } else if (sRight.snappedTo !== null) {
        rawStart = Math.max(0, Math.min(maxDur - len, sRight.snappedTo - len));
        snappedTo = sRight.snappedTo;
      }
    }
    return {
      start: Math.round(rawStart * 1000) / 1000,
      end: Math.round(Math.min(maxDur, rawStart + len) * 1000) / 1000,
      snappedTo,
    };
  }
  if (mode === "trim-start") {
    const raw = Math.max(0, Math.min(origEnd - minLen, origStart + deltaSec));
    const s = snapTime(raw, snapPoints, snapThresholdSec, snapEnabled);
    const clamped = Math.max(0, Math.min(origEnd - minLen, s.time));
    return {
      start: Math.round(clamped * 1000) / 1000,
      end: origEnd,
      snappedTo: Math.abs(clamped - s.time) < 1e-4 ? s.snappedTo : null,
    };
  }
  const raw = Math.min(maxDur, Math.max(origStart + minLen, origEnd + deltaSec));
  const s = snapTime(raw, snapPoints, snapThresholdSec, snapEnabled);
  const clamped = Math.min(maxDur, Math.max(origStart + minLen, s.time));
  return {
    start: origStart,
    end: Math.round(clamped * 1000) / 1000,
    snappedTo: Math.abs(clamped - s.time) < 1e-4 ? s.snappedTo : null,
  };
}
