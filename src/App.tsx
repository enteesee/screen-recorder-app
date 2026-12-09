import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { convertFileSrc } from "@tauri-apps/api/core";

type CursorEvent = { t: number; x: number; y: number; kind: string };
type Segment = { id: number; start: number; end: number; cx: number; cy: number };
type PlatformInfo = { os: string; arch: string; screen_w: number; screen_h: number; ffmpeg: boolean };
type RecordResult = { video_path: string; metadata_path: string; duration_ms: number; events: CursorEvent[] };

const SAMPLE_DURATION = 14;
function sampleEvents(): CursorEvent[] {
  const pts: [number, number, number][] = [
    [0, .18, .72], [1.2, .30, .55], [2.0, .42, .38], [2.6, .42, .38], [3.4, .55, .46],
    [4.4, .68, .30], [5.0, .68, .30], [6.2, .52, .62], [7.4, .35, .70], [8.0, .35, .70],
    [9.2, .60, .78], [10.4, .78, .58], [11.0, .78, .58], [12.4, .50, .45], [14, .50, .45],
  ];
  const ev: CursorEvent[] = pts.map(([s, x, y]) => ({ t: s * 1000, x, y, kind: "move" }));
  [2.6, 5.0, 8.0, 11.0].forEach((s) => {
    const p = pts.find(([t]) => t === s)!;
    ev.push({ t: s * 1000, x: p[1], y: p[2], kind: "click" });
  });
  return ev.sort((a, b) => a.t - b.t);
}

function buildSegments(events: CursorEvent[], hold: number): Segment[] {
  const clicks = events.filter((e) => e.kind === "click");
  const segs: Segment[] = [];
  for (const c of clicks) {
    const last = segs[segs.length - 1];
    if (last && c.t / 1000 - (last.end - hold) < 2.0 && Math.hypot(last.cx - c.x, last.cy - c.y) < 0.25) {
      last.end = c.t / 1000 + hold;
      last.cx = (last.cx + c.x) / 2; last.cy = (last.cy + c.y) / 2;
    } else {
      segs.push({ id: segs.length, start: Math.max(0, c.t / 1000 - 0.45), end: c.t / 1000 + hold, cx: c.x, cy: c.y });
    }
  }
  return segs;
}
const smooth = (v: number) => { v = Math.min(1, Math.max(0, v)); return v * v * (3 - 2 * v); };

function cursorAt(events: CursorEvent[], t: number, smoothing: number) {
  const moves = events;
  if (!moves.length) return { x: .5, y: .5 };
  const interp = (tt: number) => {
    if (tt <= moves[0].t / 1000) return { x: moves[0].x, y: moves[0].y };
    for (let i = 1; i < moves.length; i++) {
      const b = moves[i], a = moves[i - 1];
      if (tt <= b.t / 1000) {
        const span = Math.max(1, b.t - a.t);
        const f = (tt * 1000 - a.t) / span;
        return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
      }
    }
    const last = moves[moves.length - 1];
    return { x: last.x, y: last.y };
  };
  // Làm mượt nhẹ: trộn vị trí thật với vị trí cách đây tối đa 60ms,
  // không bịa đường đi và không trễ thấy rõ.
  const lag = smoothing * 0.06;
  const now = interp(t), before = interp(Math.max(0, t - lag));
  return { x: now.x * 0.65 + before.x * 0.35, y: now.y * 0.65 + before.y * 0.35 };
}

export default function App() {
  const [events, setEvents] = useState<CursorEvent[]>(sampleEvents);
  const [duration, setDuration] = useState(SAMPLE_DURATION);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [videoUrl, setVideoUrl] = useState<string>("");
  const [videoPath, setVideoPath] = useState<string>("");
  const [status, setStatus] = useState("Sẵn sàng. Bấm Quay màn hình hoặc xem bản mẫu có sẵn hiệu ứng.");
  const [platform, setPlatform] = useState<PlatformInfo | null>(null);
  const [zoom, setZoom] = useState(1.9);
  const [hold, setHold] = useState(1.4);
  const [highlight, setHighlight] = useState(64);
  const [smoothing, setSmoothing] = useState(0.55);
  const [aspect, setAspect] = useState(16 / 10);
  const [bg, setBg] = useState("linear-gradient(135deg,#312e81,#7c3aed 55%,#db2777)");
  const [busy, setBusy] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const rafRef = useRef(0);

  const segments = useMemo(() => buildSegments(events, hold), [events, hold]);
  const clicks = events.filter((e) => e.kind === "click");

  useEffect(() => {
    invoke<PlatformInfo>("platform_info").then(setPlatform).catch(() => setPlatform(null));
  }, []);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setTime((t) => {
        const nt = t + dt;
        if (nt >= duration) { setPlaying(false); return duration; }
        return nt;
      });
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [playing, duration]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoUrl) return;
    if (Math.abs(v.currentTime - time) > 0.35) v.currentTime = time;
    if (playing) v.play().catch(() => {}); else v.pause();
  }, [time, playing, videoUrl]);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => setRecSecs((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  const seg = segments.find((s) => time >= s.start - 0.5 && time <= s.end + 0.5);
  let k = 0;
  if (seg) k = smooth((time - (seg.start - 0.5)) / 0.5) * (1 - smooth((time - seg.end) / 0.5));
  const scale = 1 + (zoom - 1) * k;
  const cx = seg ? 0.5 + (seg.cx - 0.5) * k : 0.5;
  const cy = seg ? 0.5 + (seg.cy - 0.5) * k : 0.5;
  const cur = cursorAt(events, time, smoothing);
  const activeClick = clicks.find((c) => Math.abs(c.t / 1000 - time) < 0.55);
  const ripple = activeClick ? 1 - Math.abs(activeClick.t / 1000 - time) / 0.55 : 0;

  async function toggleRecord() {
    if (!recording) {
      setBusy("Đang khởi động quay…");
      try {
        await invoke("start_recording");
        setRecording(true); setRecSecs(0);
        setStatus("Đang quay màn hình + ghi click/chuột. Bấm Dừng khi xong.");
      } catch (e) {
        setStatus("Không quay được: " + String(e) + " — nếu macOS hỏi quyền Quay màn hình, hãy cấp quyền cho app rồi thử lại.");
      } finally { setBusy(""); }
    } else {
      setBusy("Đang dừng và lưu video…");
      try {
        const r = await invoke<RecordResult>("stop_recording");
        setRecording(false);
        setVideoPath(r.video_path);
        setVideoUrl(convertFileSrc(r.video_path));
        setEvents(r.events);
        setDuration(Math.max(1, r.duration_ms / 1000));
        setTime(0);
        const nClick = r.events.filter((e) => e.kind === "click").length;
        setStatus(nClick
          ? `Quay xong: ghi được ${r.events.length} mẫu chuột thật, ${nClick} cú click — zoom sẽ follow đúng các cú click đó. File: ${r.video_path}`
          : `Quay xong nhưng không ghi được cú click nào (${r.events.length} mẫu chuột). File: ${r.video_path}`);
      } catch (e) {
        setRecording(false);
        setStatus("Lỗi khi dừng quay: " + String(e));
      } finally { setBusy(""); }
    }
  }

  function importVideo(f: File) {
    setVideoUrl(URL.createObjectURL(f));
    setVideoPath("");
    setEvents([]);
    setStatus(`Đã nạp video ${f.name}. Hiệu ứng zoom/highlight áp theo mốc click trên timeline.`);
  }

  async function makeSample() {
    setBusy("Đang tạo video mẫu…");
    try {
      const p = await invoke<string>("create_sample_video");
      setVideoPath(p); setVideoUrl(convertFileSrc(p));
      setEvents(sampleEvents()); setDuration(SAMPLE_DURATION); setTime(0);
      setStatus("Đã tạo video mẫu thật bằng FFmpeg: " + p);
    } catch (e) { setStatus("Không tạo được video mẫu: " + String(e)); }
    finally { setBusy(""); }
  }

  async function exportVideo() {
    if (!videoPath) { setStatus("Hãy quay màn hình hoặc bấm Tạo video mẫu trước khi xuất (video nạp từ file chưa có đường dẫn gốc để FFmpeg xử lý)."); return; }
    setBusy("Đang xuất video có zoom + highlight bằng FFmpeg…");
    try {
      const out = await invoke<string>("export_video", {
        inputPath: videoPath,
        events,
        zoom,
        hold,
        highlight: Math.round(highlight),
      });
      setStatus("Xuất xong: " + out);
    } catch (e) { setStatus("Xuất video lỗi: " + String(e)); }
    finally { setBusy(""); }
  }

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo">◉</div>
          <div>
            <h1>Quay Màn Hình Thông Minh</h1>
            <p>Tự zoom vào cú click · highlight chuột · làm mượt chuyển động</p>
          </div>
        </div>
        <div className="top-actions">
          <span className="badge">{platform ? `${platform.os} · ${platform.arch}` : "Bản xem trước"}</span>
          <span className={"badge " + (platform?.ffmpeg ? "ok" : "warn")}>{platform?.ffmpeg ? "FFmpeg sẵn sàng" : "Chưa thấy FFmpeg"}</span>
          <button className="btn ghost" onClick={makeSample} disabled={!!busy}>Tạo video mẫu</button>
          <label className="btn ghost file-btn">
            Nạp video
            <input type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && importVideo(e.target.files[0])} />
          </label>
          <button className={"btn " + (recording ? "danger" : "record")} onClick={toggleRecord} disabled={!!busy}>
            {recording ? `■ Dừng quay ${fmt(recSecs)}` : "● Quay màn hình"}
          </button>
          <button className="btn primary" onClick={exportVideo} disabled={!!busy}>Xuất video</button>
          <button className="btn ghost" onClick={() => invoke<string>("open_recordings_folder").then((d) => setStatus("Thư mục video đã quay: " + d)).catch((e) => setStatus(String(e)))}>Mở thư mục video</button>
        </div>
      </header>

      <main className="layout">
        <section className="stage-wrap">
          <div className="stage" style={{ background: bg, aspectRatio: String(aspect) }}>
            <div className="screen" style={{ transform: `scale(${scale}) translate(${(0.5 - cx) * 100}%, ${(0.5 - cy) * 100}%)` }}>
              {videoUrl ? (
                <video ref={videoRef} src={videoUrl} muted playsInline
                  onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.duration) setDuration(v.duration); if (v.videoWidth) setAspect(v.videoWidth / v.videoHeight); }} />
              ) : (
                <div className="mock">
                  <div className="mock-bar"><i /><i /><i /><span>Trang bán hàng — bản mẫu</span></div>
                  <div className="mock-body">
                    <aside><b>Chợ Tóc</b><span>Tổng quan</span><span className="on">Tin đăng</span><span>Đơn hàng</span><span>Khách hàng</span><span>Cài đặt</span></aside>
                    <div className="mock-main">
                      <h2>Tin đăng mới nhất</h2>
                      <div className="cards">
                        <div className="card"><em>🧵</em><b>Tóc thật 60cm</b><span>2.400.000đ</span><button>Xem chi tiết</button></div>
                        <div className="card"><em>💇</em><b>Tóc uốn sóng</b><span>1.850.000đ</span><button>Thêm vào giỏ</button></div>
                        <div className="card"><em>✨</em><b>Nguyên bộ VIP</b><span>4.900.000đ</span><button>Mua ngay</button></div>
                      </div>
                      <div className="chart">{[35, 55, 42, 70, 62, 88, 76].map((h, i) => <i key={i} style={{ height: h + "%" }} />)}</div>
                    </div>
                  </div>
                </div>
              )}
              {ripple > 0 && (
                <div className="ripple" style={{
                  left: `${cur.x * 100}%`, top: `${cur.y * 100}%`,
                  width: highlight * (1.6 - ripple * 0.6) / scale, height: highlight * (1.6 - ripple * 0.6) / scale,
                  opacity: ripple,
                }} />
              )}
              {events.length > 0 && (
                <div className="cursor" style={{ left: `${cur.x * 100}%`, top: `${cur.y * 100}%`, transform: `translate(-18%,-8%) scale(${1 / scale})`, transformOrigin: "18% 8%" }}>
                  <svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2 L20 12 L12.5 13.5 L9 21 Z" fill="#fff" stroke="#111" strokeWidth="1.6"/></svg>
                </div>
              )}
            </div>
            {seg && k > 0.05 && <div className="zoom-tag">Zoom {scale.toFixed(2)}×</div>}
          </div>

          <div className="transport">
            <button className="btn round" onClick={() => { if (time >= duration) setTime(0); setPlaying(!playing); }}>{playing ? "❚❚" : "▶"}</button>
            <span className="time">{fmt(time)} / {fmt(duration)}</span>
            <input className="seek" type="range" min={0} max={duration} step={0.01} value={time}
              onChange={(e) => setTime(Number(e.target.value))} />
          </div>

          <div className="timeline">
            <div className="tl-head"><span>Timeline</span><span>{clicks.length} cú click · {segments.length} đoạn zoom tự động</span></div>
            <div className="tl-track" onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setTime(((e.clientX - r.left) / r.width) * duration);
            }}>
              {segments.map((s) => (
                <div key={s.id} className="tl-seg" title={`Zoom ${fmt(s.start)}–${fmt(s.end)}`}
                  style={{ left: `${(s.start / duration) * 100}%`, width: `${Math.max(2, ((s.end - s.start) / duration) * 100)}%` }} />
              ))}
              {clicks.map((c, i) => (
                <button key={i} className="tl-click" title={`Click ${fmt(c.t / 1000)} — bấm để xóa mốc`}
                  style={{ left: `${(c.t / 1000 / duration) * 100}%` }}
                  onClick={(e) => { e.stopPropagation(); setEvents(events.filter((x) => x !== c)); }} />
              ))}
              <div className="tl-playhead" style={{ left: `${(time / duration) * 100}%` }} />
            </div>
            <div className="tl-actions">
              <button className="btn small" onClick={() => setEvents([...events, { t: time * 1000, x: cur.x, y: cur.y, kind: "click" }].sort((a, b) => a.t - b.t))}>
                + Thêm mốc zoom tại vị trí phát
              </button>
              <button className="btn small ghost" onClick={() => { setEvents(sampleEvents()); setDuration(SAMPLE_DURATION); setTime(0); }}>Đặt lại dữ liệu mẫu</button>
            </div>
          </div>
          <p className="status">{busy || status}</p>
        </section>

        <aside className="panel">
          <h3>Hiệu ứng tự động</h3>
          <label>Độ zoom <b>{zoom.toFixed(1)}×</b>
            <input type="range" min={1.2} max={3} step={0.1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} /></label>
          <label>Giữ zoom sau click <b>{hold.toFixed(1)}s</b>
            <input type="range" min={0.6} max={3} step={0.1} value={hold} onChange={(e) => setHold(Number(e.target.value))} /></label>
          <label>Vòng highlight chuột <b>{highlight}px</b>
            <input type="range" min={28} max={120} step={2} value={highlight} onChange={(e) => setHighlight(Number(e.target.value))} /></label>
          <label>Làm mượt đường chuột <b>{Math.round(smoothing * 100)}%</b>
            <input type="range" min={0} max={1} step={0.05} value={smoothing} onChange={(e) => setSmoothing(Number(e.target.value))} /></label>

          <h3>Nền khi xuất</h3>
          <div className="bgs">
            {[
              "linear-gradient(135deg,#312e81,#7c3aed 55%,#db2777)",
              "linear-gradient(135deg,#0f766e,#22c55e)",
              "linear-gradient(135deg,#111827,#374151)",
              "linear-gradient(135deg,#f59e0b,#ef4444)",
              "linear-gradient(135deg,#0ea5e9,#6366f1)",
            ].map((g) => (
              <button key={g} className={"bg-swatch" + (bg === g ? " on" : "")} style={{ background: g }} onClick={() => setBg(g)} />
            ))}
          </div>

          <h3>Cách dùng</h3>
          <ol className="steps">
            <li>Bấm <b>Quay màn hình</b>, cấp quyền nếu macOS hỏi.</li>
            <li>Thao tác như bình thường — app tự ghi click và đường chuột.</li>
            <li>Bấm <b>Dừng quay</b>, xem lại zoom/highlight tự động.</li>
            <li>Chỉnh hiệu ứng, thêm/xóa mốc zoom, rồi <b>Xuất video</b>.</li>
          </ol>
          <div className="note">Chạy được trên Mac và Windows: giao diện dùng chung, lõi quay tách riêng từng hệ điều hành.</div>
        </aside>
      </main>
      {recording && (
        <div className="rec-bar">
          <span className="rec-dot" />
          <b>Đang quay {fmt(recSecs)}</b>
          <button className="btn danger big-stop" onClick={toggleRecord} disabled={!!busy}>■ DỪNG QUAY VÀ EDIT NGAY</button>
        </div>
      )}
    </div>
  );
}
