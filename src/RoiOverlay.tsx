import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Roi = { x: number; y: number; width: number; height: number };
type Rect = { x: number; y: number; w: number; h: number };

const MIN_SIZE = 24; // px CSS tối thiểu cho mỗi chiều

/**
 * Cửa sổ overlay phủ kín màn hình đã chọn để kéo khoanh vùng quay
 * trực tiếp trên màn hình thật (kiểu Snipping Tool). Tọa độ chọn theo
 * px CSS của cửa sổ (= px logic của màn hình); trả về ROI chuẩn hóa
 * 0..1 theo màn hình, khớp plumbing quay hiện có.
 */
export default function RoiOverlay() {
  const [sel, setSel] = useState<Rect | null>(null);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  async function loadInitial() {
    try {
      const initial = await invoke<Roi | null>("roi_overlay_state");
      if (initial && initial.width > 0.01 && initial.height > 0.01) {
        setSel({
          x: initial.x * window.innerWidth,
          y: initial.y * window.innerHeight,
          w: initial.width * window.innerWidth,
          h: initial.height * window.innerHeight,
        });
      } else {
        setSel(null);
      }
    } catch {
      setSel(null);
    }
  }

  useEffect(() => {
    document.documentElement.classList.add("roi-overlay-mode");
    loadInitial();
    const unlisten = listen("roi-overlay-reset", () => loadInitial());
    return () => {
      document.documentElement.classList.remove("roi-overlay-mode");
      unlisten.then((fn) => fn()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const valid = !!sel && sel.w >= MIN_SIZE && sel.h >= MIN_SIZE;

  function confirm() {
    if (!sel || !valid) return;
    const roi: Roi = {
      x: Math.min(1, Math.max(0, sel.x / window.innerWidth)),
      y: Math.min(1, Math.max(0, sel.y / window.innerHeight)),
      width: Math.min(1, Math.max(0.01, sel.w / window.innerWidth)),
      height: Math.min(1, Math.max(0.01, sel.h / window.innerHeight)),
    };
    invoke("roi_overlay_confirm", { roi }).catch(() => {});
  }

  function cancel() {
    invoke("roi_overlay_cancel").catch(() => {});
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") confirm();
      else if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, valid]);

  const dpr = window.devicePixelRatio || 1;
  // Nút xác nhận/hủy nằm dưới vùng chọn, kẹp trong màn hình; sát đáy thì đưa lên trên.
  const btnTop = sel
    ? sel.y + sel.h + 44 <= window.innerHeight
      ? sel.y + sel.h + 10
      : Math.max(8, sel.y - 44)
    : 0;
  const btnLeft = sel
    ? Math.min(Math.max(8, sel.x + sel.w - 220), Math.max(8, window.innerWidth - 228))
    : 0;

  return (
    <div
      className="roi-overlay-root"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".roi-overlay-actions")) return;
        startRef.current = { x: e.clientX, y: e.clientY };
        setDragging(true);
        setSel({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const start = startRef.current;
        if (!start) return;
        const x = Math.min(start.x, e.clientX);
        const y = Math.min(start.y, e.clientY);
        setSel({
          x,
          y,
          w: Math.abs(e.clientX - start.x),
          h: Math.abs(e.clientY - start.y),
        });
      }}
      onPointerUp={() => {
        startRef.current = null;
        setDragging(false);
        setSel((s) => (s && s.w >= MIN_SIZE && s.h >= MIN_SIZE ? s : null));
      }}
    >
      {!sel && <div className="roi-overlay-dim" />}
      {sel && (
        <div
          className="roi-overlay-rect"
          style={{ left: sel.x, top: sel.y, width: sel.w, height: sel.h }}
        >
          <span className="roi-overlay-size">
            {Math.round(sel.w * dpr)} × {Math.round(sel.h * dpr)} px
          </span>
        </div>
      )}
      <div className="roi-overlay-hint">
        Kéo để khoanh vùng quay · Enter xác nhận · Esc hủy
      </div>
      {sel && !dragging && valid && (
        <div
          className="roi-overlay-actions"
          style={{ left: btnLeft, top: btnTop }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button className="roi-overlay-btn cancel" onClick={cancel}>
            Hủy
          </button>
          <button className="roi-overlay-btn confirm" onClick={confirm}>
            Quay vùng này
          </button>
        </div>
      )}
    </div>
  );
}
