import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

type CursorEvent = { t: number; x: number; y: number; kind: string };
type ClickPoint = { t: number; x: number; y: number };
type ZoomCluster = {
  id: number;
  enterStart: number;
  enterEnd: number;
  exitStart: number;
  exitEnd: number;
  points: ClickPoint[];
};
type CameraConfig = {
  zoom: number;
  zoomIn: number;
  zoomOut: number;
  hold: number;
};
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
  };
}

/**
 * Gom click thành cụm zoom không chồng lấn — đồng nhất `export.rs::build_clusters`.
 * Các click gần nhau giữ nguyên độ zoom và pan mượt sang điểm tiếp theo.
 */
function buildClusters(events: CursorEvent[], rawCfg: CameraConfig): ZoomCluster[] {
  const cfg = sanitizeCam(rawCfg);
  const leadIn = Math.min(0.55, cfg.zoomIn * 0.45);
  const minRest = 0.25;
  const clusters: ZoomCluster[] = [];

  for (const c of events) {
    if (c.kind !== "click") continue;
    const ct = c.t / 1000;
    const nextEnterStart = Math.max(0, ct - leadIn);
    const nextEnterEnd = nextEnterStart + cfg.zoomIn;
    const nextExitStart = Math.max(nextEnterEnd + 0.15, ct + cfg.hold);
    const nextExitEnd = nextExitStart + cfg.zoomOut;

    const last = clusters[clusters.length - 1];
    if (last && nextEnterStart <= last.exitEnd + minRest) {
      last.exitStart = Math.max(last.exitStart, nextExitStart);
      last.exitEnd = last.exitStart + cfg.zoomOut;
      const prev = last.points[last.points.length - 1];
      const keepPrev = prev && Math.hypot(prev.x - c.x, prev.y - c.y) < 0.025;
      last.points.push({
        t: ct,
        x: keepPrev ? prev.x : c.x,
        y: keepPrev ? prev.y : c.y,
      });
    } else {
      clusters.push({
        id: clusters.length,
        enterStart: nextEnterStart,
        enterEnd: nextEnterEnd,
        exitStart: nextExitStart,
        exitEnd: nextExitEnd,
        points: [{ t: ct, x: c.x, y: c.y }],
      });
    }
  }
  return clusters;
}

function clusterTargetAt(cluster: ZoomCluster, t: number, cfg: CameraConfig) {
  const pts = cluster.points;
  if (!pts.length) return { tx: 0.5, ty: 0.5 };
  const minC = 0.5 / cfg.zoom;
  const maxC = 1 - minC;
  const clampC = (v: number) => Math.min(maxC, Math.max(minC, v));
  let prevX = clampC(pts[0].x);
  let prevY = clampC(pts[0].y);
  let tx = prevX;
  let ty = prevY;
  const basePan = Math.min(1.2, Math.max(0.65, cfg.zoomIn * 0.9));

  for (let i = 1; i < pts.length; i++) {
    const curX = clampC(pts[i].x);
    const curY = clampC(pts[i].y);
    const dx = curX - prevX;
    const dy = curY - prevY;
    prevX = curX;
    prevY = curY;
    if (Math.hypot(dx, dy) < 1e-6) continue;
    const gap = Math.max(0.15, pts[i].t - pts[i - 1].t);
    const panDur = Math.min(basePan, Math.max(0.45, gap * 0.9));
    const panStart = Math.max(pts[i - 1].t + 0.1, pts[i].t - panDur * 0.45);
    const w = smootherstep01((t - panStart) / panDur);
    tx += dx * w;
    ty += dy * w;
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

  // Cấu hình camera mặc định theo spec: zoom vừa phải (1.65x), vào chậm 1.0s, ra chậm hơn 1.35s, giữ 1.8s.
  const [zoom, setZoom] = useState(1.65);
  const [zoomIn, setZoomIn] = useState(1.0);
  const [zoomOut, setZoomOut] = useState(1.35);
  const [hold, setHold] = useState(1.8);
  const [highlight, setHighlight] = useState(64);
  const [smoothing, setSmoothing] = useState(0.55);
  const [paddingPct, setPaddingPct] = useState(5.0);
  const [borderRadius, setBorderRadius] = useState(16);
  const [aspect, setAspect] = useState(16 / 10);
  const [bg, setBg] = useState(BG_PRESETS[0].css);
  const [selectedClick, setSelectedClick] = useState<CursorEvent | null>(null);
  const [busy, setBusy] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);

  const camCfg = useMemo<CameraConfig>(
    () => ({ zoom, zoomIn, zoomOut, hold }),
    [zoom, zoomIn, zoomOut, hold]
  );
  const sortedEvents = useMemo(() => [...events].sort((a, b) => a.t - b.t), [events]);
  const clusters = useMemo(() => buildClusters(sortedEvents, camCfg), [sortedEvents, camCfg]);
  const clicks = useMemo(() => sortedEvents.filter((e) => e.kind === "click"), [sortedEvents]);

  useEffect(() => {
    invoke<PlatformInfo>("platform_info").then(setPlatform).catch(() => setPlatform(null));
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
          if (!p && time >= duration && duration > 0) seekTo(0);
          return !p;
        });
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedClick) {
        e.preventDefault();
        setEvents((prev) => prev.filter((x) => x !== selectedClick));
        setSelectedClick(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoUrl, time, duration, selectedClick]);

  // Đồng bộ playhead trực tiếp từ video.currentTime ở 60fps.
  useEffect(() => {
    if (!playing) {
      const v = videoRef.current;
      if (v && !v.paused) v.pause();
      return;
    }
    const v = videoRef.current;
    if (v && videoUrl) {
      if (Math.abs(v.currentTime - time) > 0.04) v.currentTime = time;
      v.play().catch(() => {});
      const tickVideo = () => {
        const curT = v.currentTime;
        if (v.ended || (duration > 0 && curT >= duration)) {
          setTime(duration);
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
  }, [playing, duration, videoUrl]);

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

  function scrubFromClientX(clientX: number) {
    const el = trackRef.current;
    if (!el || duration <= 0) return;
    const r = el.getBoundingClientRect();
    const padLeft = 16 + 58; // padding-left (16px) + lane-label (58px)
    const padRight = 16;
    const usable = Math.max(1, r.width - padLeft - padRight);
    const ratio = Math.min(1, Math.max(0, (clientX - r.left - padLeft) / usable));
    seekTo(ratio * duration);
  }

  const cam = cameraAt(clusters, time, camCfg);
  const { scale, cxEff, cyEff, k } = cam;
  const cur = cursorAt(sortedEvents, clicks, time, smoothing);

  // Ripple preview: chỉ hiện khi dt >= 0, neo đúng điểm click, hỗ trợ nhiều click chồng nhau.
  const activeRipples =
    highlight > 0
      ? clicks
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
  for (const c of clicks) {
    const dt = time - c.t / 1000;
    if (dt >= 0 && dt <= CLICK_PRESS_DURATION) {
      const s = 1 - 0.16 * Math.sin((dt / CLICK_PRESS_DURATION) * Math.PI);
      if (s < pressScale) pressScale = s;
    }
  }

  async function toggleRecord() {
    if (!recording) {
      setBusy("Đang khởi động phiên ghi…");
      try {
        await invoke("start_recording");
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
        setVideoPath(r.video_path);
        setVideoUrl(convertFileSrc(r.video_path));
        setEvents(r.events);
        setSelectedClick(null);
        setDuration(Math.max(1, r.duration_ms / 1000));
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

  function importVideo(f: File) {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(f);
    objectUrlRef.current = url;
    setVideoUrl(url);
    setVideoPath("");
    setEvents([]);
    setSelectedClick(null);
    setTime(0);
    setPlaying(false);
    setStatus({
      text: `Đã nạp "${f.name}". Thêm mốc zoom trên timeline để xem trước hiệu ứng camera.`,
      tone: "ok",
    });
  }

  async function makeSample() {
    setBusy("Đang tạo clip kiểm thử bằng FFmpeg…");
    try {
      const p = await invoke<string>("create_sample_video");
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setVideoPath(p);
      setVideoUrl(convertFileSrc(p));
      setEvents(sampleEvents());
      setSelectedClick(null);
      setDuration(SAMPLE_DURATION);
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
    setBusy("Đang kết xuất video 60fps mượt (sub-pixel zoom, nền, bo góc, chuột)…");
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
      });
      setStatus({ text: "Xuất video hoàn tất: " + out, tone: "ok" });
    } catch (e) {
      setStatus({ text: "Xuất video thất bại: " + String(e), tone: "err" });
    } finally {
      setBusy("");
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
          <span className="brand-title">Quay Màn Hình Thông Minh</span>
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
            <span>Xuất video</span>
          </button>
        </div>
      </header>

      {/* WORKSPACE */}
      <div className="workspace">
        {/* LEFT COLUMN: STAGE + TIMELINE */}
        <section className="editor-col">
          <div className="canvas-area">
            <div
              className="stage"
              style={{
                background: bg,
                aspectRatio: String(aspect),
                padding: `${paddingPct}%`,
              }}
            >
              <div
                className="screen"
                style={{ borderRadius: `${borderRadius}px` }}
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
                        if (v.duration) setDuration(v.duration);
                        if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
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
                        }}
                      />
                    ))}
                    {sortedEvents.length > 0 && (
                      <div
                        className="cursor"
                        style={{
                          left: `${cur.x * 100}%`,
                          top: `${cur.y * 100}%`,
                          transform: `translate(-12.5%, -7.8125%) scale(${pressScale / scale})`,
                          transformOrigin: "12.5% 7.8125%",
                        }}
                      >
                        <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
                          <path
                            d="M4 2.5 L4 25 L9.3 19.9 L12.9 27.6 L15.9 26.2 L12.3 18.6 L19.8 18.6 Z"
                            fill="#0e0f12"
                            stroke="#ffffff"
                            strokeWidth="2.35"
                            strokeLinejoin="round"
                            strokeLinecap="round"
                            paintOrder="stroke fill"
                          />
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

              {videoUrl && k > 0.03 && (
                <div className="hud-zoom">
                  <span className="hud-dot" />
                  {scale.toFixed(2)}×
                </div>
              )}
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
                    if (time >= duration && duration > 0) seekTo(0);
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
                  title="Về đầu video"
                  onClick={() => seekTo(0)}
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
              </div>

              <div className="tl-meta">
                <span className="meta-chip">{clicks.length} click</span>
                <span className="meta-chip">{clusters.length} cụm zoom</span>
                <button
                  className="mini-btn"
                  disabled={!videoUrl}
                  onClick={addZoomPoint}
                >
                  + Thêm mốc zoom
                </button>
                {selectedClick && (
                  <button className="mini-btn danger" onClick={deleteSelectedClick}>
                    Xóa mốc ({fmtTimecode(selectedClick.t / 1000)})
                  </button>
                )}
              </div>
            </div>

            <div
              ref={trackRef}
              className={"tl-body" + (!videoUrl ? " empty" : "")}
              onPointerDown={(e) => {
                if (!videoUrl || duration <= 0) return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!scrubbingRef.current) return;
                scrubFromClientX(e.clientX);
              }}
              onPointerUp={() => {
                scrubbingRef.current = false;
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
              <span className="status-text">{busy || status.text}</span>
            </div>
          </div>
        </section>

        {/* RIGHT INSPECTOR PANEL */}
        <aside className="inspector">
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
              label="Thời gian zoom vào"
              valueText={`${zoomIn.toFixed(2)}s`}
              min={0.4}
              max={1.8}
              step={0.05}
              value={zoomIn}
              onChange={setZoomIn}
            />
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
          </div>

          <div className="insp-section">
            <div className="insp-title">Khung hình & Nền xuất</div>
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
              <span>Nội suy camera</span>
              <b>Quintic C2 · Sub-pixel</b>
            </div>
            <div className="spec-row">
              <span>Khung hình xuất</span>
              <b>60 fps (tự động)</b>
            </div>
            <div className="spec-row">
              <span>Âm thanh gốc</span>
              <b>Giữ nguyên (AAC)</b>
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
