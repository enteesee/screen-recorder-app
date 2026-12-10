/**
 * Bộ lọc màu dùng chung cho 3 phạm vi (toàn video / đoạn thời gian / vùng khoanh màn hình).
 *
 * Công thức ma trận affine 3×4 trên sRGB chuẩn hóa [0..1] (khớp từng hệ số với
 * `src-tauri/src/export.rs::color_grade_matrix` và `<feColorMatrix color-interpolation-filters="sRGB">`):
 *   1. Sáng (brightness -100..100):  c1 = c + (brightness / 100) * 0.40
 *   2. Tương phản (contrast -100..100):
 *        cf = contrast >= 0 ? 1 + (contrast / 100) * 1.0 : 1 + (contrast / 100) * 0.75
 *        c2 = (c1 - 0.5) * cf + 0.5
 *   3. Bão hòa (saturation -100..100, Rec.709 lum = 0.2126 R + 0.7152 G + 0.0722 B):
 *        sf = 1 + saturation / 100
 *        c3 = lum + (c2 - lum) * sf
 *   4. Ấm/lạnh (temperature -100..100, t = temperature / 100):
 *        r4 = r3 * (1 + 0.22 * t) + 0.03 * t
 *        g4 = g3 * (1 + 0.04 * t)
 *        b4 = b3 * (1 - 0.22 * t) - 0.03 * t
 *   5. Kẹp biên [0..1] (tức [0..255] ở u8) một lần sau khi nhân ma trận hợp nhất.
 *
 * Thứ tự áp dụng cho một khung hình nguồn:
 *   - Bước 1 (cơ sở): Nếu có đoạn thời gian màu chứa t -> thông số đoạn GHI ĐÈ toàn video;
 *     ngược lại dùng thông số toàn video.
 *   - Bước 2 (vùng khoanh): Các vùng lọc đang hoạt động (start <= t <= end) áp dụng TRÊN
 *     kết quả bước 1 theo đúng thứ tự danh sách (region[0] trước, region[1] sau...).
 */

export type ColorPresetId = "none" | "vivid" | "warm" | "cool" | "bw" | "sepia" | "custom";

export type ColorGrade = {
  preset: ColorPresetId;
  /** -100..100, 0 là gốc */
  brightness: number;
  /** -100..100, 0 là gốc */
  contrast: number;
  /** -100..100, 0 là gốc */
  saturation: number;
  /** -100..100, âm = lạnh, dương = ấm, 0 là gốc */
  temperature: number;
};

export type ColorPresetDef = {
  id: Exclude<ColorPresetId, "custom">;
  label: string;
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
};

export const COLOR_PRESETS: readonly ColorPresetDef[] = [
  { id: "none", label: "Gốc", brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
  { id: "vivid", label: "Rõ màu", brightness: 6, contrast: 18, saturation: 32, temperature: 4 },
  { id: "warm", label: "Ấm", brightness: 4, contrast: 8, saturation: 12, temperature: 36 },
  { id: "cool", label: "Lạnh", brightness: 2, contrast: 8, saturation: 8, temperature: -36 },
  { id: "bw", label: "Đen trắng", brightness: 2, contrast: 16, saturation: -100, temperature: 0 },
  { id: "sepia", label: "Sepia", brightness: 4, contrast: 10, saturation: -100, temperature: 65 },
] as const;

export const DEFAULT_COLOR_GRADE: ColorGrade = {
  preset: "none",
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
};

export function clampColorParam(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(-100, Math.min(100, Math.round(n)));
}

/** Suy ra preset khớp chính xác 4 thông số, hoặc "custom" nếu lệch mọi preset. */
export function detectColorPreset(
  g: Pick<ColorGrade, "brightness" | "contrast" | "saturation" | "temperature">
): ColorPresetId {
  for (const p of COLOR_PRESETS) {
    if (
      p.brightness === g.brightness &&
      p.contrast === g.contrast &&
      p.saturation === g.saturation &&
      p.temperature === g.temperature
    ) {
      return p.id;
    }
  }
  return "custom";
}

export function gradeFromPreset(preset: Exclude<ColorPresetId, "custom">): ColorGrade {
  const def = COLOR_PRESETS.find((p) => p.id === preset) ?? COLOR_PRESETS[0];
  return {
    preset: def.id,
    brightness: def.brightness,
    contrast: def.contrast,
    saturation: def.saturation,
    temperature: def.temperature,
  };
}

export function normalizeColorGrade(raw: unknown): ColorGrade {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_COLOR_GRADE };
  const o = raw as Record<string, unknown>;
  const brightness = clampColorParam(o.brightness, 0);
  const contrast = clampColorParam(o.contrast, 0);
  const saturation = clampColorParam(o.saturation, 0);
  const temperature = clampColorParam(o.temperature, 0);
  const detected = detectColorPreset({ brightness, contrast, saturation, temperature });
  return {
    preset: detected,
    brightness,
    contrast,
    saturation,
    temperature,
  };
}

/** Cập nhật 1 hoặc nhiều slider; tự động chuyển preset thành "custom" nếu lệch preset. */
export function patchColorGrade(
  base: ColorGrade,
  patch: Partial<Pick<ColorGrade, "brightness" | "contrast" | "saturation" | "temperature">>
): ColorGrade {
  const next = {
    brightness: patch.brightness !== undefined ? clampColorParam(patch.brightness, base.brightness) : base.brightness,
    contrast: patch.contrast !== undefined ? clampColorParam(patch.contrast, base.contrast) : base.contrast,
    saturation: patch.saturation !== undefined ? clampColorParam(patch.saturation, base.saturation) : base.saturation,
    temperature: patch.temperature !== undefined ? clampColorParam(patch.temperature, base.temperature) : base.temperature,
  };
  return {
    preset: detectColorPreset(next),
    ...next,
  };
}

export function isColorGradeIdentity(
  g: Pick<ColorGrade, "brightness" | "contrast" | "saturation" | "temperature">
): boolean {
  return g.brightness === 0 && g.contrast === 0 && g.saturation === 0 && g.temperature === 0;
}

export function colorPresetLabel(preset: ColorPresetId): string {
  if (preset === "custom") return "Tùy chỉnh";
  return COLOR_PRESETS.find((p) => p.id === preset)?.label ?? "Gốc";
}

/**
 * Ma trận 3×4 dạng phẳng:
 * [rR, rG, rB, rOff,  gR, gG, gB, gOff,  bR, bG, bB, bOff]
 */
export type ColorMatrix3x4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

const LUM_R = 0.2126;
const LUM_G = 0.7152;
const LUM_B = 0.0722;

/**
 * Hợp nhất Sáng -> Tương phản -> Bão hòa -> Ấm/lạnh thành đúng 1 ma trận 3×4.
 * Công thức giống tuyệt đối `src-tauri/src/export.rs::color_grade_matrix`.
 */
export function computeColorMatrix(
  g: Pick<ColorGrade, "brightness" | "contrast" | "saturation" | "temperature">
): ColorMatrix3x4 {
  const br = clampColorParam(g.brightness, 0) / 100;
  const co = clampColorParam(g.contrast, 0) / 100;
  const sa = clampColorParam(g.saturation, 0) / 100;
  const te = clampColorParam(g.temperature, 0) / 100;

  // 1 + 2: Brightness + Contrast: c2 = cf * c + (cf * (bOff - 0.5) + 0.5)
  const bOff = br * 0.4;
  const cf = co >= 0 ? 1 + co : 1 + co * 0.75;
  const off2 = cf * (bOff - 0.5) + 0.5;

  // 3: Saturation (c3 = lum + (c2 - lum) * sf)
  // Với mọi kênh: vì (1-sf)*(LUM_R+LUM_G+LUM_B) + sf = 1, phần offset off2 giữ nguyên!
  const sf = 1 + sa;
  const oneMinusS = 1 - sf;
  const sr0 = (oneMinusS * LUM_R + sf) * cf;
  const sr1 = oneMinusS * LUM_G * cf;
  const sr2 = oneMinusS * LUM_B * cf;

  const sg0 = oneMinusS * LUM_R * cf;
  const sg1 = (oneMinusS * LUM_G + sf) * cf;
  const sg2 = oneMinusS * LUM_B * cf;

  const sb0 = oneMinusS * LUM_R * cf;
  const sb1 = oneMinusS * LUM_G * cf;
  const sb2 = (oneMinusS * LUM_B + sf) * cf;

  // 4: Temperature (warm/cool)
  const tr = 1 + 0.22 * te;
  const tg = 1 + 0.04 * te;
  const tb = 1 - 0.22 * te;
  const trOff = 0.03 * te;
  const tbOff = -0.03 * te;

  return [
    sr0 * tr, sr1 * tr, sr2 * tr, off2 * tr + trOff,
    sg0 * tg, sg1 * tg, sg2 * tg, off2 * tg,
    sb0 * tb, sb1 * tb, sb2 * tb, off2 * tb + tbOff,
  ];
}

/** Chuỗi 20 số cho SVG `<feColorMatrix type="matrix" values="..." />`. */
export function colorMatrixToSvgValues(m: ColorMatrix3x4): string {
  const f = (v: number) => (Math.abs(v) < 1e-7 ? "0" : v.toFixed(6));
  return [
    f(m[0]), f(m[1]), f(m[2]), "0", f(m[3]),
    f(m[4]), f(m[5]), f(m[6]), "0", f(m[7]),
    f(m[8]), f(m[9]), f(m[10]), "0", f(m[11]),
    "0", "0", "0", "1", "0",
  ].join(" ");
}

/** Áp ma trận màu lên một pixel RGB u8 [0..255] — dùng cho kiểm chứng số học khớp Rust. */
export function applyColorMatrixRgb(
  r: number,
  g: number,
  b: number,
  m: ColorMatrix3x4
): [number, number, number] {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  const nr = m[0] * rf + m[1] * gf + m[2] * bf + m[3];
  const ng = m[4] * rf + m[5] * gf + m[6] * bf + m[7];
  const nb = m[8] * rf + m[9] * gf + m[10] * bf + m[11];
  return [clampByte(nr), clampByte(ng), clampByte(nb)];
}
