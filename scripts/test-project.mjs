// Round-trip test: serialize -> parse -> mọi trường editor phải khớp nguyên vẹn.
// Chạy: node scripts/test-project.mjs (tự biên dịch src/project.ts bằng esbuild có sẵn)
import fs, { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert";
import { buildSync } from "esbuild";
import { pathToFileURL } from "node:url";

const out = join(mkdtempSync(join(tmpdir(), "ssrproj-")), "project.mjs");
buildSync({ entryPoints: ["src/project.ts"], bundle: true, format: "esm", outfile: out });
const outTl = join(mkdtempSync(join(tmpdir(), "ssrtl-")), "timelineOps.mjs");
buildSync({ entryPoints: ["src/timelineOps.ts"], bundle: true, format: "esm", outfile: outTl });
const { pasteAttributesToTarget, cloneTimedItem, computeDraggedSpan, snapTime, defaultSelectedAttributeGroups, ATTRIBUTE_GROUPS } = await import(pathToFileURL(outTl).href);
const { parseProject, serializeProject, canonicalProject, normalizeProject, keptSegments, outputDuration, sourceToOutput, sourceToOutputClamped, outputToSource, cutAt, normalizeSpeedSegments, effectiveSpeedAt, clampSpeed, parseCoordPercent, formatCoordPercent, updateEventPosition, isHighlightRegionActive, activeHighlightRegions, highlightFadeAlpha, highlightPreviewTime, screenCoordsFromStagePoint, isBlurRegionActive, activeBlurRegions, freezeSceneTimeClamped, filterPointerEvents, activeKeycapAt, safeCssUrl, COLOR_PRESETS, DEFAULT_COLOR_GRADE, computeColorMatrix, colorMatrixToSvgValues, applyColorMatrixRgb, gradeFromPreset, patchColorGrade, detectColorPreset, normalizeColorSegments, effectiveColorAt, isColorRegionActive, activeColorRegions } = await import(pathToFileURL(out).href);

const original = {
  version: 1,
  app: "Smart Screen Recorder",
  savedAt: "2026-12-10T05:00:00.000Z",
  videoPath: "C:\\Users\\anh\\screen-recorder-app\\recordings\\quay-1.mp4",
  duration: 42.5,
  sourceAspect: 1.7777,
  events: [
    { t: 0, x: 0.1, y: 0.2, kind: "move" },
    { t: 1500, x: 0.5, y: 0.5, kind: "click" },
    { t: 3000, x: 0.8, y: 0.3, kind: "click" },
    { t: 8500, x: 0.5, y: 0.5, kind: "key", key: "Ctrl+S" },
  ],
  editor: {
    zoom: 2.1, stability: 0.6, zoomIn: 0.8, zoomOut: 1.6, hold: 2.4,
    anticipate: true, zoomLead: 1.1, mouseZoomEnabled: false, smoothing: 0.7, highlight: 80,
    cursorStyle: "accent", cursorSize: 1.4, highlightColor: "#10b981",
    cursorVisibility: "click", cursorHideIdle: true,
    bg: "linear-gradient(135deg,#064e3b,#0d9488 55%,#0284c7)",
    paddingPct: 7.5, borderRadius: 22, exportAspect: "16:9",
    exportFormat: "gif", exportFps: 24, compression: "quality",
    exportResolution: "1440", crfValue: 18, bgImagePath: "C:\\Users\\anh\\Pictures\\bg.jpg",
    bgPresetId: "ocean-amber",
    shadowEnabled: false, shadowStrength: 0.3,
    encoderPreset: "medium", rateMode: "bitrate", bitrateMbps: 16,
    trimStart: 2.5, trimEnd: 40,
    cutRanges: [{ id: 555, start: 10, end: 14 }],
    splitPoints: [5, 20.5],
    globalSpeed: 1.5,
    speedSegments: [
      { id: 777, start: 15, end: 25, speed: 2 },
      { id: 888, start: 30, end: 35, speed: 0.5 },
    ],
    blurRegions: [
      { id: 666, start: 3, end: 9, x: 0.1, y: 0.2, w: 0.3, h: 0.15, strength: 20, mode: "pixelate" },
    ],
    highlightRegions: [
      { id: 999, start: 4, end: 8, x: 0.25, y: 0.2, w: 0.5, h: 0.45, blurEnabled: true, blurStrength: 18, dimEnabled: true, dimColor: "#111827", dimOpacity: 0.55, borderColor: "#22c55e", borderWidth: 6, borderRadius: 10, borderStyle: "dashed", freezeFrame: true },
      { id: 1000, start: 9, end: 11, x: 0.1, y: 0.1, w: 0.4, h: 0.3, blurEnabled: false, blurStrength: 12, dimEnabled: false, dimColor: "#000000", dimOpacity: 0.3, borderColor: "#35a7ff", borderWidth: 0, borderRadius: 6, borderStyle: "solid", freezeFrame: false },
    ],
    colorFilter: { preset: "warm", brightness: 4, contrast: 8, saturation: 12, temperature: 36 },
    colorSegments: [
      { id: 1201, start: 5, end: 10, preset: "bw", brightness: 2, contrast: 16, saturation: -100, temperature: 0 },
      { id: 1202, start: 18, end: 24, preset: "custom", brightness: 22, contrast: -10, saturation: 15, temperature: -25 },
    ],
    colorRegions: [
      { id: 1301, start: 2, end: 8, x: 0.15, y: 0.2, w: 0.4, h: 0.35, preset: "sepia", brightness: 4, contrast: 10, saturation: -100, temperature: 65 },
    ],
    keystrokesEnabled: true, keystrokeSize: 34,
    textOverlays: [
      { id: 111, text: "Xin chào", start: 3, end: 6.5, x: 0.5, y: 0.85, size: 44, color: "#facc15", bgEnabled: true, bgColor: "#1e3a8a", bgRadius: 0.5, bold: true, italic: true },
      { id: 222, text: "Bước 2", start: 10, end: 14, x: 0.2, y: 0.15, size: 30, color: "#ffffff", bgEnabled: false, bgColor: "#000000", bgRadius: 0, bold: false, italic: false },
    ],
    mediaOverlays: [
      { id: 333, kind: "image", path: "C:\\Users\\anh\\Pictures\\logo.png", name: "logo.png", start: 1.5, end: 4.5, x: 0.6, y: 0.08, w: 0.35, h: 0.2, radius: 16, opacity: 0.9, shadow: true, volume: 0.8, muted: true, loop: false, trimStart: 0, naturalW: 800, naturalH: 450, sourceDuration: 0 },
      { id: 444, kind: "video", path: "/Users/anh/Movies/b-roll.mp4", name: "b-roll.mp4", start: 8, end: 13.25, x: 0.05, y: 0.55, w: 0.4, h: 0.36, radius: 24, opacity: 1, shadow: false, volume: 0.5, muted: false, loop: true, trimStart: 2.5, naturalW: 1920, naturalH: 1080, sourceDuration: 12.5 },
    ],
    monitorIndex: 1, roiEnabled: true,
    roi: { x: 0.1, y: 0.05, width: 0.8, height: 0.9 },
  },
};

const loaded = parseProject(serializeProject(original));
assert.deepStrictEqual(loaded, original, "round-trip phải khớp mọi trường");
assert.strictEqual(canonicalProject(loaded), canonicalProject(original));

// File cũ thiếu trường mới (mediaOverlays/anticipate) vẫn mở được với mặc định.
const legacy = JSON.parse(serializeProject(original));
delete legacy.editor.mediaOverlays;
delete legacy.editor.anticipate;
delete legacy.editor.zoomLead;
delete legacy.editor.cursorHideIdle;
delete legacy.editor.cutRanges;
delete legacy.editor.globalSpeed;
delete legacy.editor.speedSegments;
delete legacy.editor.splitPoints;
delete legacy.editor.blurRegions;
delete legacy.editor.highlightRegions;
delete legacy.editor.colorFilter;
delete legacy.editor.colorSegments;
delete legacy.editor.colorRegions;
delete legacy.editor.mouseZoomEnabled;
delete legacy.editor.keystrokesEnabled;
delete legacy.editor.keystrokeSize;
delete legacy.editor.exportResolution;
delete legacy.editor.crfValue;
delete legacy.editor.bgImagePath;
delete legacy.editor.bgPresetId;
delete legacy.editor.shadowEnabled;
delete legacy.editor.shadowStrength;
delete legacy.editor.encoderPreset;
delete legacy.editor.rateMode;
delete legacy.editor.bitrateMbps;
for (const o of legacy.editor.textOverlays) {
  delete o.bgEnabled; delete o.bgColor; delete o.bgRadius; delete o.bold; delete o.italic;
}
const legacyLoaded = parseProject(JSON.stringify(legacy));
assert.deepStrictEqual(legacyLoaded.editor.mediaOverlays, []);
assert.strictEqual(legacyLoaded.editor.anticipate, true);
assert.strictEqual(legacyLoaded.editor.zoomLead, 0.7);
assert.strictEqual(legacyLoaded.editor.cursorHideIdle, false);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgEnabled, true);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgColor, "#000000");
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgRadius, 0.3);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bold, true);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].italic, false);
assert.deepStrictEqual(legacyLoaded.editor.cutRanges, []);
assert.strictEqual(legacyLoaded.editor.globalSpeed, 1);
assert.deepStrictEqual(legacyLoaded.editor.speedSegments, []);
assert.deepStrictEqual(legacyLoaded.editor.blurRegions, []);
assert.deepStrictEqual(legacyLoaded.editor.highlightRegions, []);
assert.deepStrictEqual(legacyLoaded.editor.colorFilter, DEFAULT_COLOR_GRADE);
assert.deepStrictEqual(legacyLoaded.editor.colorSegments, []);
assert.deepStrictEqual(legacyLoaded.editor.colorRegions, []);
assert.strictEqual(legacyLoaded.editor.mouseZoomEnabled, true);
assert.strictEqual(legacyLoaded.editor.keystrokesEnabled, true);
assert.strictEqual(legacyLoaded.editor.exportResolution, "source");
assert.strictEqual(legacyLoaded.editor.rateMode, "crf");
assert.strictEqual(legacyLoaded.editor.bgPresetId, "");

// Ánh xạ thời gian ripple: trim 0-12, cắt 4-7 -> xuất 9s, t=10 -> 7, t=5 trong cắt.
const cuts = [{ id: 1, start: 4, end: 7 }];
assert.deepStrictEqual(keptSegments(0, 12, cuts), [{ start: 0, end: 4 }, { start: 7, end: 12 }]);
assert.strictEqual(outputDuration(0, 12, cuts), 9);
assert.strictEqual(sourceToOutput(10, 0, 12, cuts), 7);
assert.strictEqual(sourceToOutput(5, 0, 12, cuts), null);
assert.ok(cutAt(5, cuts));
assert.strictEqual(cutAt(8, cuts), null);

// Tốc độ: toàn cục 2x halves all; đoạn 2x halves its part; đoạn ghi đè toàn cục;
// tương tác cắt ripple; chồng nhau đoạn sau thắng; nghịch đảo output->source.
assert.strictEqual(outputDuration(0, 12, [], 2, []), 6);
assert.strictEqual(outputDuration(0, 12, [], 1, [{ id: 1, start: 4, end: 8, speed: 2 }]), 10);
assert.strictEqual(sourceToOutput(6, 0, 12, [], 1, [{ id: 1, start: 4, end: 8, speed: 2 }]), 5);
assert.strictEqual(outputToSource(5, 0, 12, [], 1, [{ id: 1, start: 4, end: 8, speed: 2 }]), 6);
assert.strictEqual(outputDuration(0, 12, [], 4, [{ id: 1, start: 4, end: 8, speed: 0.5 }]), 10);
assert.strictEqual(effectiveSpeedAt(6, 4, [{ id: 1, start: 4, end: 8, speed: 0.5 }]), 0.5);
assert.strictEqual(effectiveSpeedAt(2, 4, [{ id: 1, start: 4, end: 8, speed: 0.5 }]), 4);
// Cắt 4-7 + đoạn 8-12 ở 2x: 4 + 1 + 2 = 7s.
const cutSpeed = [{ id: 2, start: 8, end: 12, speed: 2 }];
assert.strictEqual(outputDuration(0, 12, cuts, 1, cutSpeed), 7);
assert.strictEqual(sourceToOutput(5, 0, 12, cuts, 1, cutSpeed), null);
assert.strictEqual(sourceToOutput(10, 0, 12, cuts, 1, cutSpeed), 6);
assert.strictEqual(outputToSource(6, 0, 12, cuts, 1, cutSpeed), 10);
assert.strictEqual(sourceToOutputClamped(5.5, 0, 12, cuts, 1, cutSpeed), 4);
assert.deepStrictEqual(
  normalizeSpeedSegments([
    { id: 1, start: 0, end: 10, speed: 2 },
    { id: 2, start: 4, end: 6, speed: 4 },
  ]),
  [
    { id: 1, start: 0, end: 4, speed: 2 },
    { id: 2, start: 4, end: 6, speed: 4 },
    { id: 3, start: 6, end: 10, speed: 2 },
  ]
);
assert.strictEqual(clampSpeed(99), 4);
assert.strictEqual(clampSpeed(0.01), 0.5);
assert.strictEqual(clampSpeed(NaN), 1);

// Media overlay hỏng/thiếu trường: bỏ mục không có path, điền mặc định + kẹp giá trị.
const mediaMessy = JSON.parse(serializeProject(original));
mediaMessy.editor.mediaOverlays = [
  { kind: "video", path: "/tmp/clip.mov", start: -2, end: -1, x: 2, y: -1, w: 5, h: 0, opacity: 3, volume: -1, radius: 9999 },
  { kind: "image", name: "thiếu path" },
  "rác",
  null,
];
const mediaLoaded = parseProject(JSON.stringify(mediaMessy));
assert.strictEqual(mediaLoaded.editor.mediaOverlays.length, 1);
const mo = mediaLoaded.editor.mediaOverlays[0];
assert.strictEqual(mo.kind, "video");
assert.strictEqual(mo.name, "clip.mov");
assert.strictEqual(mo.start, 0);
assert.ok(mo.end > mo.start);
assert.deepStrictEqual([mo.x, mo.y, mo.w, mo.h, mo.opacity, mo.volume, mo.radius], [1, 0, 1, 0.01, 1, 0, 256]);
assert.deepStrictEqual([mo.shadow, mo.muted, mo.loop, mo.trimStart], [true, true, false, 0]);

// Project version tương lai bị chặn rõ ràng; JSON hỏng báo lỗi rõ.
assert.throws(() => normalizeProject({ version: 99 }), /phiên bản mới hơn/);
assert.throws(() => parseProject("{hỏng"), /bị hỏng/);

// Hồi quy: nạp video phải qua hộp thoại native lấy path thật. Đường cũ dùng
// <input type=file> trình duyệt -> videoPath="" -> nút Xuất disabled vĩnh viễn
// (disabled={!!busy || !videoPath}).
{
  const app = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(!app.includes('setVideoPath("")'), "không được đặt videoPath rỗng khi nạp video");
  assert.ok(app.includes("async function pickMainVideo()"), "thiếu pickMainVideo");
  assert.ok(app.includes("await loadMainVideoPath(picked)"), "pickMainVideo phải nạp qua loadMainVideoPath");
  assert.ok(!app.includes("importVideo"), "đường importVideo qua File trình duyệt phải bị gỡ");
}

// Sửa vị trí X/Y mốc click/zoom (0–100%): parse, kẹp, bỏ qua rỗng/không phải số, round-trip .ssrproj.
{
  assert.strictEqual(parseCoordPercent("0"), 0);
  assert.strictEqual(parseCoordPercent("50"), 0.5);
  assert.strictEqual(parseCoordPercent("100"), 1);
  assert.strictEqual(parseCoordPercent("25.5"), 0.255);
  assert.strictEqual(parseCoordPercent("-15"), 0);
  assert.strictEqual(parseCoordPercent("180"), 1);
  assert.strictEqual(parseCoordPercent(""), null);
  assert.strictEqual(parseCoordPercent("   "), null);
  assert.strictEqual(parseCoordPercent("abc"), null);
  assert.strictEqual(parseCoordPercent("NaN"), null);
  assert.strictEqual(parseCoordPercent("Infinity"), null);

  assert.strictEqual(formatCoordPercent(0), "0");
  assert.strictEqual(formatCoordPercent(0.5), "50");
  assert.strictEqual(formatCoordPercent(0.255), "25.5");
  assert.strictEqual(formatCoordPercent(1), "100");
  assert.strictEqual(formatCoordPercent(1.5), "100");
  assert.strictEqual(formatCoordPercent(-0.2), "0");

  // Sửa 1 click thật lúc quay + thêm 1 mốc zoom thủ công rồi sửa X/Y -> lưu/mở lại .ssrproj giữ nguyên.
  const manualZoom = { t: 5200, x: 0.5, y: 0.5, kind: "click" };
  let evs = [...original.events, manualZoom].sort((a, b) => a.t - b.t);
  const recordedClick = evs.find((e) => e.t === 1500 && e.kind === "click");
  assert.ok(recordedClick);

  const edit1 = updateEventPosition(evs, recordedClick, {
    x: parseCoordPercent("22.5"),
    y: parseCoordPercent("78"),
  });
  evs = edit1.events;
  assert.strictEqual(edit1.updated.x, 0.225);
  assert.strictEqual(edit1.updated.y, 0.78);

  // Giá trị ngoài biên bị kẹp; giá trị không hữu hạn không làm hỏng state.
  const edit2 = updateEventPosition(evs, manualZoom, {
    x: parseCoordPercent("140"),
    y: parseCoordPercent("-20"),
  });
  evs = edit2.events;
  assert.strictEqual(edit2.updated.x, 1);
  assert.strictEqual(edit2.updated.y, 0);

  const badPatch = updateEventPosition(evs, edit2.updated, { x: Number.NaN, y: Number.POSITIVE_INFINITY });
  assert.strictEqual(badPatch.updated.x, 1);
  assert.strictEqual(badPatch.updated.y, 0);

  const editedProject = { ...original, events: evs };
  assert.notStrictEqual(
    canonicalProject(editedProject),
    canonicalProject(original),
    "sửa vị trí mốc phải đánh dấu thay đổi project"
  );
  const roundTripped = parseProject(serializeProject(editedProject));
  assert.deepStrictEqual(roundTripped.events, evs, "x/y mới của mọi mốc click phải giữ nguyên khi lưu/mở lại");
  const rtRecorded = roundTripped.events.find((e) => e.t === 1500 && e.kind === "click");
  const rtManual = roundTripped.events.find((e) => e.t === 5200 && e.kind === "click");
  assert.deepStrictEqual([rtRecorded.x, rtRecorded.y], [0.225, 0.78]);
  assert.deepStrictEqual([rtManual.x, rtManual.y], [1, 0]);
}

// Hồi quy vùng nổi bật (highlight region): chỉ active trong [start, end], không hiện viền ngoài khoảng.
{
  const [hl1, hl2] = original.editor.highlightRegions; // hl1: [4, 8], hl2: [9, 11]
  // Trước start -> không active, fade = 0.
  assert.strictEqual(isHighlightRegionActive(hl1, 0), false, "trước start phải không active");
  assert.strictEqual(isHighlightRegionActive(hl1, 3.999), false, "sát trước start phải không active");
  assert.strictEqual(highlightFadeAlpha(hl1, 3.999), 0, "fade trước start phải bằng 0");
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 3.999), []);

  // Tại start -> active, fade bắt đầu fade-in (0).
  assert.strictEqual(isHighlightRegionActive(hl1, 4), true, "tại start phải active");
  assert.strictEqual(highlightFadeAlpha(hl1, 4), 0, "fade tại start = 0 (đầu fade-in)");
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 4).map((r) => r.id), [hl1.id]);

  // Trong fade-in / giữa khoảng / trong fade-out -> active.
  const fadeInMid = highlightFadeAlpha(hl1, 4.09);
  assert.ok(fadeInMid > 0 && fadeInMid < 1, `fade trong đoạn vào phải (0, 1), got ${fadeInMid}`);
  assert.strictEqual(isHighlightRegionActive(hl1, 6), true, "giữa khoảng phải active");
  assert.strictEqual(highlightFadeAlpha(hl1, 6), 1, "giữa khoảng fade = 1");
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 6).map((r) => r.id), [hl1.id]);
  const fadeOutMid = highlightFadeAlpha(hl1, 7.92);
  assert.ok(fadeOutMid > 0 && fadeOutMid < 1, `fade trong đoạn ra phải (0, 1), got ${fadeOutMid}`);

  // Tại end -> active, fade kết thúc (0).
  assert.strictEqual(isHighlightRegionActive(hl1, 8), true, "tại end phải active");
  assert.strictEqual(highlightFadeAlpha(hl1, 8), 0, "fade tại end = 0 (cuối fade-out)");
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 8).map((r) => r.id), [hl1.id]);

  // Sau end (và giữa 2 vùng) -> không active, fade = 0.
  assert.strictEqual(isHighlightRegionActive(hl1, 8.001), false, "sát sau end phải không active");
  assert.strictEqual(isHighlightRegionActive(hl1, 10), false, "sau end phải không active");
  assert.strictEqual(highlightFadeAlpha(hl1, 8.001), 0, "fade sau end phải bằng 0");
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 8.5), []);
  assert.deepStrictEqual(activeHighlightRegions([hl1, hl2], 9).map((r) => r.id), [hl2.id]);

  // Vùng suy biến (end <= start) hoặc thời gian không hữu hạn -> không active.
  assert.strictEqual(isHighlightRegionActive({ start: 5, end: 5 }, 5), false);
  assert.strictEqual(isHighlightRegionActive({ start: 6, end: 4 }, 5), false);
  assert.strictEqual(isHighlightRegionActive(hl1, Number.NaN), false);
  assert.strictEqual(highlightFadeAlpha({ start: 5, end: 5 }, 5), 0);

  // Preview phải dùng helper dùng chung activeHighlightRegions (không ngoại lệ đang chọn hiện viền mọi lúc).
  const app = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(
    app.includes("const activeHighlights = activeHighlightRegions(highlightRegions, time);"),
    "preview phải lọc vùng nổi bật qua helper activeHighlightRegions"
  );
  assert.ok(
    !app.includes("(time >= o.start && time <= o.end) || selectedHighlightId === o.id"),
    "không được giữ ngoại lệ selectedHighlightId khiến viền hiện ngoài khoảng start–end"
  );
  // P1-11: vùng mờ cũng phải lọc theo [start, end], không giữ ngoại lệ selectedBlurId.
  assert.ok(
    app.includes("activeBlurRegions(blurRegions, time)"),
    "preview phải lọc vùng mờ qua helper activeBlurRegions"
  );
  assert.ok(
    !app.includes("(time >= o.start && time <= o.end) || selectedBlurId === o.id"),
    "không được giữ ngoại lệ selectedBlurId khiến vùng mờ hiện ngoài khoảng start–end"
  );
  // P1-8: saveProject phải xóa draft; autosave chỉ ghi khi projectDirty.
  assert.ok(app.includes('invoke("clear_draft")'), "saveProject phải xóa draft sau khi lưu");
}

// Hồi quy Group 1 (P0-3, P1-1, P1-3, P1-5, P1-10, P1-11, P2-6):
{
  // P0-3: screenCoordsFromStagePoint khi không zoom (scale=1) và khi đang zoom (scale=2, cxEff=0.25)
  const rect = { left: 100, top: 50, width: 1000, height: 500 };
  const p1 = screenCoordsFromStagePoint(600, 300, rect, 0.5, 0.5, 1.0);
  assert.deepStrictEqual(p1, { x: 0.5, y: 0.5 });
  const p2 = screenCoordsFromStagePoint(600, 300, rect, 0.25, 0.25, 2.0);
  assert.deepStrictEqual(p2, { x: 0.25, y: 0.25 });
  const p3 = screenCoordsFromStagePoint(1100, 550, rect, 0.25, 0.25, 2.0);
  assert.deepStrictEqual(p3, { x: 0.5, y: 0.5 });

  // P1-1: highlightPreviewTime luôn chọn điểm đã qua fade-in (alpha === 1 cho vùng >= 0.36s, > 0 cho vùng ngắn).
  const hlLong = { start: 4, end: 8 };
  assert.strictEqual(highlightFadeAlpha(hlLong, highlightPreviewTime(hlLong)), 1);
  const hlShort = { start: 4, end: 4.2 };
  assert.ok(highlightFadeAlpha(hlShort, highlightPreviewTime(hlShort)) > 0.9);

  // P1-3: freezeSceneTimeClamped sắp theo start sớm nhất, kẹp >= trimStart, bỏ qua nếu start trong đoạn cắt.
  const baseHl = original.editor.highlightRegions[0];
  const fA = { ...baseHl, id: 1, start: 3, end: 5, freezeFrame: true };
  const fB = { ...baseHl, id: 2, start: 2, end: 6, freezeFrame: true };
  assert.strictEqual(freezeSceneTimeClamped([fA, fB], 3.5, 0, [])?.sceneTime, 2);
  assert.strictEqual(freezeSceneTimeClamped([fB], 3.5, 2.5, [])?.sceneTime, 2.5);
  assert.strictEqual(freezeSceneTimeClamped([fB], 3.5, 0, [{ id: 1, start: 1.5, end: 2.5 }]), null);

  // P1-5: filterPointerEvents loại bỏ kind === "key".
  assert.strictEqual(filterPointerEvents(original.events).some((e) => e.kind === "key"), false);

  // P1-10: activeKeycapAt lọc phím trong đoạn cắt và chỉ hiện key mới nhất.
  const kEvs = [
    { t: 1000, x: 0.5, y: 0.5, kind: "key", key: "Ctrl+C" },
    { t: 1500, x: 0.5, y: 0.5, kind: "key", key: "Ctrl+V" },
    { t: 4500, x: 0.5, y: 0.5, kind: "key", key: "Ctrl+X" },
  ];
  assert.strictEqual(activeKeycapAt(kEvs, 1.2, 0, 10, []), "Ctrl+C");
  assert.strictEqual(activeKeycapAt(kEvs, 1.7, 0, 10, []), "Ctrl+V");
  assert.strictEqual(activeKeycapAt(kEvs, 5.2, 0, 10, [{ id: 1, start: 3, end: 5 }]), null);

  // P1-11: activeBlurRegions lọc nghiêm ngặt theo [start, end].
  const br = original.editor.blurRegions[0]; // [3, 9]
  assert.strictEqual(isBlurRegionActive(br, 2.9), false);
  assert.strictEqual(isBlurRegionActive(br, 5), true);
  assert.strictEqual(activeBlurRegions([br], 9.1).length, 0);

  // P2-6: safeCssUrl bọc ngoặc kép giữ nguyên (1) và ' hợp lệ trong CSS.
  assert.strictEqual(safeCssUrl("asset://localhost/bg (1)'s.png"), 'url("asset://localhost/bg (1)\'s.png")');
}

// Bộ lọc màu (toàn video + đoạn thời gian + vùng khoanh): preset, công thức khớp Rust, normalize/clamp, override.
{
  assert.strictEqual(COLOR_PRESETS.length >= 6, true);
  const sepia = gradeFromPreset("sepia");
  assert.strictEqual(sepia.preset, "sepia");
  // Kéo slider lệch preset -> tự chuyển thành "custom".
  const tweaked = patchColorGrade(sepia, { brightness: 12 });
  assert.strictEqual(tweaked.preset, "custom");
  assert.strictEqual(tweaked.brightness, 12);
  // Đặt lại về đúng giá trị preset -> tự nhận lại preset.
  assert.strictEqual(detectColorPreset({ ...tweaked, brightness: sepia.brightness }), "sepia");

  // Công thức ma trận 3×4 khớp từng byte với Rust export.rs::color_filter_math_bounds_segment_override_and_region_order:
  const idM = computeColorMatrix(DEFAULT_COLOR_GRADE);
  assert.deepStrictEqual(applyColorMatrixRgb(123, 45, 200, idM), [123, 45, 200]);
  const brightM = computeColorMatrix({ brightness: 50, contrast: 0, saturation: 0, temperature: 0 });
  assert.deepStrictEqual(applyColorMatrixRgb(100, 100, 100, brightM), [151, 151, 151]);
  assert.deepStrictEqual(applyColorMatrixRgb(240, 240, 240, brightM), [255, 255, 255]);
  const darkM = computeColorMatrix({ brightness: -100, contrast: 0, saturation: 0, temperature: 0 });
  assert.deepStrictEqual(applyColorMatrixRgb(50, 50, 50, darkM), [0, 0, 0]);
  const hiCM = computeColorMatrix({ brightness: 0, contrast: 100, saturation: 0, temperature: 0 });
  assert.deepStrictEqual(applyColorMatrixRgb(192, 64, 128, hiCM), [255, 0, 129]);
  const bwM = computeColorMatrix({ brightness: 0, contrast: 0, saturation: -100, temperature: 0 });
  const bwPx = applyColorMatrixRgb(200, 100, 50, bwM);
  assert.strictEqual(bwPx[0], bwPx[1]);
  assert.strictEqual(bwPx[1], bwPx[2]);
  const sepiaM = computeColorMatrix(sepia);
  const spBlue = applyColorMatrixRgb(0, 0, 255, sepiaM);
  assert.ok(spBlue[0] > spBlue[1] && spBlue[1] > spBlue[2]);
  assert.strictEqual(colorMatrixToSvgValues(idM).split(" ").length, 20);

  // Đoạn thời gian GHI ĐÈ toàn video + chuẩn hóa không chồng lấn.
  const normSegs = normalizeColorSegments([
    { id: 1, start: 0, end: 10, ...gradeFromPreset("warm") },
    { id: 2, start: 4, end: 6, ...gradeFromPreset("cool") },
  ]);
  assert.strictEqual(normSegs.length, 3);
  assert.strictEqual(normSegs[1].preset, "cool");
  assert.strictEqual(effectiveColorAt(5, gradeFromPreset("vivid"), normSegs).preset, "cool");
  assert.strictEqual(effectiveColorAt(12, gradeFromPreset("vivid"), normSegs).preset, "vivid");

  // Vùng lọc màu chỉ active trong [start, end], giữ thứ tự danh sách.
  const cr = original.editor.colorRegions[0]; // [2, 8]
  assert.strictEqual(isColorRegionActive(cr, 1.99), false);
  assert.strictEqual(isColorRegionActive(cr, 5), true);
  assert.strictEqual(activeColorRegions([cr], 8.01).length, 0);

  // Dữ liệu bộ lọc màu hỏng/NaN/ngoài biên phải được kẹp sạch khi mở project.
  const messy = JSON.parse(serializeProject(original));
  messy.editor.colorFilter = { preset: "bad", brightness: 999, contrast: -500, saturation: "NaN", temperature: Infinity };
  messy.editor.colorRegions = [{ id: 1, start: -3, end: -2, x: 5, y: -1, w: 0, h: 10, brightness: 150 }];
  const fixed = parseProject(JSON.stringify(messy));
  assert.deepStrictEqual(fixed.editor.colorFilter, {
    preset: "custom", brightness: 100, contrast: -100, saturation: 0, temperature: 0,
  });
  assert.strictEqual(fixed.editor.colorRegions.length, 1);
  assert.strictEqual(fixed.editor.colorRegions[0].start, 0);
  assert.ok(fixed.editor.colorRegions[0].end > fixed.editor.colorRegions[0].start);
  assert.strictEqual(fixed.editor.colorRegions[0].brightness, 100);
}

// DaVinci Resolve Timeline Ops: copy/paste attributes, clone, drag move/trim, snapping.
{
  // 1. Dán thuộc tính Text: giữ nguyên id, start, end, nội dung chữ đích khi không chọn "content".
  const srcText = {
    id: 1, text: "Nguồn", start: 1, end: 4, x: 0.2, y: 0.3, size: 52, color: "#facc15",
    bgEnabled: true, bgColor: "#1e3a8a", bgRadius: 0.6, bold: true, italic: true,
  };
  const dstText = {
    id: 2, text: "Đích giữ nguyên", start: 8, end: 12, x: 0.5, y: 0.85, size: 30, color: "#ffffff",
    bgEnabled: false, bgColor: "#000000", bgRadius: 0.2, bold: false, italic: false,
  };
  const pasted = pasteAttributesToTarget(
    { kind: "text", item: srcText },
    { kind: "text", item: dstText },
    defaultSelectedAttributeGroups("text") // mặc định không chọn "content"
  );
  assert.ok(pasted && pasted.kind === "text");
  assert.strictEqual(pasted.item.id, 2);
  assert.strictEqual(pasted.item.start, 8);
  assert.strictEqual(pasted.item.end, 12);
  assert.strictEqual(pasted.item.text, "Đích giữ nguyên");
  assert.strictEqual(pasted.item.size, 52);
  assert.strictEqual(pasted.item.color, "#facc15");
  assert.strictEqual(pasted.item.bgColor, "#1e3a8a");
  assert.strictEqual(pasted.item.italic, true);

  // Dán thuộc tính khác loại phải trả null (chặn chép sai loại).
  assert.strictEqual(
    pasteAttributesToTarget(
      { kind: "text", item: srcText },
      { kind: "blur", item: original.editor.blurRegions[0] },
      ["style"]
    ),
    null
  );

  // Mọi 8 loại đối tượng đều có nhóm thuộc tính hợp lệ.
  for (const k of ["text", "media", "blur", "highlight", "speed", "colorSegment", "colorRegion", "click"]) {
    assert.ok(ATTRIBUTE_GROUPS[k].length >= 1, `thiếu nhóm thuộc tính cho ${k}`);
  }

  // 2. Nhân đôi tại playhead / kẹp cuối video.
  const cloned = cloneTimedItem(srcText, 9.0, 10.0, 999);
  assert.ok(cloned);
  assert.strictEqual(cloned.id, 999);
  assert.strictEqual(cloned.start, 7); // dài 3s, kẹp trong 10s -> [7, 10]
  assert.strictEqual(cloned.end, 10);
  assert.strictEqual(cloned.color, "#facc15");

  // 3. Snapping & kéo thân / mép trên timeline.
  const sn = snapTime(4.92, [0, 5.0, 10.0], 0.15, true);
  assert.strictEqual(sn.time, 5.0);
  assert.strictEqual(sn.snappedTo, 5.0);
  assert.strictEqual(snapTime(4.92, [0, 5.0, 10.0], 0.15, false).snappedTo, null);

  // Kéo thân [1, 4] tiến +3.92s -> rawStart=4.92 hút vào mốc 5.0 -> [5, 8].
  const moved = computeDraggedSpan("move", 1, 4, 3.92, 20, [5.0], 0.15, true);
  assert.deepStrictEqual(moved, { start: 5, end: 8, snappedTo: 5 });

  // Kéo mép phải [5, 8] lùi quá nhỏ (-2.95) -> kẹp minLen = 0.1 -> [5, 5.1].
  const trimmed = computeDraggedSpan("trim-end", 5, 8, -2.95, 20, [], 0.15, true);
  assert.strictEqual(trimmed.start, 5);
  assert.strictEqual(trimmed.end, 5.1);
}

console.log("test-project: PASS (round-trip gồm cắt/tốc độ/mờ/nổi bật+đóng băng/tắt zoom chuột/phím/độ phân giải/sửa X-Y mốc click, project cũ mở được với tốc độ 1x mặc định, media hỏng bị lọc/kẹp, ánh xạ ripple + tốc độ đúng, lọc vùng nổi bật theo start–end khớp export)");
