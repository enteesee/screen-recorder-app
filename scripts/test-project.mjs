// Round-trip test: serialize -> parse -> mọi trường editor phải khớp nguyên vẹn.
// Chạy: node scripts/test-project.mjs (tự biên dịch src/project.ts bằng esbuild có sẵn)
import { execFileSync } from "node:child_process";
import fs, { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert";

const out = join(mkdtempSync(join(tmpdir(), "ssrproj-")), "project.mjs");
execFileSync("node_modules/.bin/esbuild", [
  "src/project.ts",
  "--bundle",
  "--format=esm",
  `--outfile=${out}`,
]);
const { parseProject, serializeProject, canonicalProject, normalizeProject, keptSegments, outputDuration, sourceToOutput, sourceToOutputClamped, outputToSource, cutAt, normalizeSpeedSegments, effectiveSpeedAt, clampSpeed, parseCoordPercent, formatCoordPercent, updateEventPosition, isHighlightRegionActive, activeHighlightRegions, highlightFadeAlpha } = await import(out);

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
}

console.log("test-project: PASS (round-trip gồm cắt/tốc độ/mờ/nổi bật+đóng băng/tắt zoom chuột/phím/độ phân giải/sửa X-Y mốc click, project cũ mở được với tốc độ 1x mặc định, media hỏng bị lọc/kẹp, ánh xạ ripple + tốc độ đúng, lọc vùng nổi bật theo start–end khớp export)");
