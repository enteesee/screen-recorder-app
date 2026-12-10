// Round-trip test: serialize -> parse -> mọi trường editor phải khớp nguyên vẹn.
// Chạy: node scripts/test-project.mjs (tự biên dịch src/project.ts bằng esbuild có sẵn)
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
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
const { parseProject, serializeProject, canonicalProject, normalizeProject } = await import(out);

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
  ],
  editor: {
    zoom: 2.1, stability: 0.6, zoomIn: 0.8, zoomOut: 1.6, hold: 2.4,
    anticipate: true, zoomLead: 1.1, smoothing: 0.7, highlight: 80,
    cursorStyle: "accent", cursorSize: 1.4, highlightColor: "#10b981",
    cursorVisibility: "click",
    bg: "linear-gradient(135deg,#064e3b,#0d9488 55%,#0284c7)",
    paddingPct: 7.5, borderRadius: 22, exportAspect: "16:9",
    exportFormat: "gif", exportFps: 24, compression: "quality",
    trimStart: 2.5, trimEnd: 40,
    textOverlays: [
      { id: 111, text: "Xin chào", start: 3, end: 6.5, x: 0.5, y: 0.85, size: 44, color: "#facc15", bgEnabled: true, bgColor: "#1e3a8a", bgRadius: 0.5, bold: true, italic: true },
      { id: 222, text: "Bước 2", start: 10, end: 14, x: 0.2, y: 0.15, size: 30, color: "#ffffff", bgEnabled: false, bgColor: "#000000", bgRadius: 0, bold: false, italic: false },
    ],
    mediaOverlays: [],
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
for (const o of legacy.editor.textOverlays) {
  delete o.bgEnabled; delete o.bgColor; delete o.bgRadius; delete o.bold; delete o.italic;
}
const legacyLoaded = parseProject(JSON.stringify(legacy));
assert.deepStrictEqual(legacyLoaded.editor.mediaOverlays, []);
assert.strictEqual(legacyLoaded.editor.anticipate, true);
assert.strictEqual(legacyLoaded.editor.zoomLead, 0.7);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgEnabled, true);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgColor, "#000000");
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bgRadius, 0.3);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].bold, true);
assert.strictEqual(legacyLoaded.editor.textOverlays[0].italic, false);

// Project version tương lai bị chặn rõ ràng; JSON hỏng báo lỗi rõ.
assert.throws(() => normalizeProject({ version: 99 }), /phiên bản mới hơn/);
assert.throws(() => parseProject("{hỏng"), /bị hỏng/);

console.log("test-project: PASS (round-trip khớp, file cũ mở được, version/hỏng chặn đúng)");
