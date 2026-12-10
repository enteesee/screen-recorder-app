import { useEffect } from "react";

export type ExportModalProps = {
  open: boolean;
  onClose: () => void;
  onHelp: () => void;
  videoPath: string;
  duration: number;
  outDuration: number;
  exportAspect: string;
  exportFormat: "mp4" | "gif";
  setExportFormat: (v: "mp4" | "gif") => void;
  exportFps: number;
  setExportFps: (v: number) => void;
  exportResolution: "720" | "1080" | "1440" | "source";
  setExportResolution: (v: "720" | "1080" | "1440" | "source") => void;
  compression: "light" | "balanced" | "quality" | "custom";
  setCompression: (v: "light" | "balanced" | "quality" | "custom") => void;
  crfValue: number;
  setCrfValue: (v: number) => void;
  encoderPreset: string;
  setEncoderPreset: (v: string) => void;
  rateMode: "crf" | "bitrate";
  setRateMode: (v: "crf" | "bitrate") => void;
  bitrateMbps: number;
  setBitrateMbps: (v: number) => void;
  showAdvanced: boolean;
  setShowAdvanced: (v: boolean) => void;
  exportPresetId: string;
  exportPresets: readonly {
    id: string;
    name: string;
    aspect: string;
    format: "mp4" | "gif";
    fps: number;
    compression: "light" | "balanced" | "quality" | "custom";
  }[];
  applyExportPreset: (preset: {
    id: string;
    name: string;
    aspect: string;
    format: "mp4" | "gif";
    fps: number;
    compression: "light" | "balanced" | "quality" | "custom";
  }) => void;
  compressions: readonly {
    id: "light" | "balanced" | "quality" | "custom";
    label: string;
    hint: string;
  }[];
  busy: string;
  exportProgress: number | null;
  lastExportPath: string;
  onExport: () => void;
  onCancelExport: () => void;
  onOpenFolder: () => void;
};

export function ExportModal(props: ExportModalProps) {
  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !props.busy) {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.open, props.busy, props.onClose]);

  if (!props.open) return null;
  const {
    onClose,
    onHelp,
    videoPath,
    duration,
    outDuration,
    exportAspect,
    exportFormat,
    setExportFormat,
    exportFps,
    setExportFps,
    exportResolution,
    setExportResolution,
    compression,
    setCompression,
    crfValue,
    setCrfValue,
    encoderPreset,
    setEncoderPreset,
    rateMode,
    setRateMode,
    bitrateMbps,
    setBitrateMbps,
    showAdvanced,
    setShowAdvanced,
    exportPresetId,
    exportPresets,
    applyExportPreset,
    compressions,
    busy,
    exportProgress,
    lastExportPath,
    onExport,
    onCancelExport,
    onOpenFolder,
  } = props;

  const estMb =
    duration > 0 && exportFormat === "mp4"
      ? rateMode === "bitrate"
        ? `~${(((bitrateMbps + 0.192) * outDuration) / 8).toFixed(1)} MB`
        : `~${(
            (Math.pow(
              2,
              (23 -
                (compression === "custom"
                  ? crfValue
                  : compression === "quality"
                  ? 17
                  : compression === "light"
                  ? 28
                  : 23)) /
                6
            ) *
              (exportResolution === "720" ? 4 : exportResolution === "1440" ? 18 : 9) *
              (exportFps / 30) *
              outDuration) /
            8
          ).toFixed(1)} MB (ước lượng CRF)`
      : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Xuất video / GIF"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-head-title-row">
            <b>Xuất tệp</b>
            <button
              type="button"
              className="inline-help-btn"
              title="Hướng dẫn xuất MP4 / GIF"
              onClick={onHelp}
            >
              ?
            </button>
          </div>
          <button type="button" className="mini-btn" onClick={onClose}>
            Đóng
          </button>
        </div>

        <div className="export-modal-body">
          <div className="summary-card compact">
            <div className="spec-row">
              <span>Tỉ lệ khung (chỉnh ở tab Khung)</span>
              <b>{exportAspect === "original" ? "Gốc" : exportAspect}</b>
            </div>
            <div className="spec-row">
              <span>Thời lượng xuất</span>
              <b>{duration > 0 ? `${outDuration.toFixed(1)}s` : "Chưa có video"}</b>
            </div>
            <div className="spec-row">
              <span>Âm thanh</span>
              <b>{exportFormat === "gif" ? "Không (GIF)" : "Giữ nguyên (AAC 192k)"}</b>
            </div>
          </div>

          <div className="ctrl-row">
            <div className="ctrl-head">
              <span>Preset nhanh</span>
              <span className="ctrl-val">
                {exportPresets.find(
                  (p) =>
                    p.id === exportPresetId &&
                    p.aspect === exportAspect &&
                    p.format === exportFormat &&
                    p.fps === exportFps &&
                    p.compression === compression
                )?.name ?? "Tùy chỉnh"}
              </span>
            </div>
            <div className="seg-grid cols-2">
              {exportPresets.map((preset) => {
                const active =
                  exportPresetId === preset.id &&
                  exportAspect === preset.aspect &&
                  exportFormat === preset.format &&
                  exportFps === preset.fps &&
                  compression === preset.compression;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={"seg-btn" + (active ? " on" : "")}
                    title={`${preset.aspect === "original" ? "Tỉ lệ gốc" : preset.aspect} · ${preset.format.toUpperCase()} · ${preset.fps}fps`}
                    onClick={() => applyExportPreset(preset)}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="export-grid-2">
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Định dạng</span>
                <span className="ctrl-val">{exportFormat.toUpperCase()}</span>
              </div>
              <div className="seg-grid cols-2">
                <button
                  type="button"
                  className={"seg-btn" + (exportFormat === "mp4" ? " on" : "")}
                  onClick={() => setExportFormat("mp4")}
                >
                  MP4
                </button>
                <button
                  type="button"
                  className={"seg-btn" + (exportFormat === "gif" ? " on" : "")}
                  onClick={() => setExportFormat("gif")}
                >
                  GIF
                </button>
              </div>
            </div>

            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>FPS</span>
                <span className="ctrl-val">
                  {exportFps}fps{exportFormat === "gif" && exportFps > 30 ? " (GIF ≤30)" : ""}
                </span>
              </div>
              <div className="seg-grid cols-4">
                {[15, 24, 30, 60].map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={"seg-btn" + (exportFps === f ? " on" : "")}
                    onClick={() => setExportFps(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="ctrl-row">
            <div className="ctrl-head">
              <span>Độ phân giải xuất</span>
              <span className="ctrl-val">
                {exportResolution === "source"
                  ? `Gốc (${exportFormat === "gif" ? "GIF ≤720p" : "trần 2560"})`
                  : `${exportResolution}p${exportFormat === "gif" ? " · GIF ≤720p" : ""}`}
              </span>
            </div>
            <div className="seg-grid cols-4">
              {(
                [
                  ["720", "720p"],
                  ["1080", "1080p"],
                  ["1440", "1440p"],
                  ["source", "Gốc"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={"seg-btn" + (exportResolution === id ? " on" : "")}
                  onClick={() => {
                    setExportResolution(id);
                    try {
                      localStorage.setItem("ssr.exportResolution", id);
                    } catch { /* ignore */ }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="ctrl-row">
            <div className="ctrl-head">
              <span>Nén / chất lượng</span>
              <span className="ctrl-val">
                {compressions.find((c) => c.id === compression)?.hint}
              </span>
            </div>
            <div className="seg-grid cols-4">
              {compressions.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={"seg-btn" + (compression === c.id ? " on" : "")}
                  onClick={() => setCompression(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          <div className="ctrl-row">
            <button
              type="button"
              className="advanced-toggle"
              onClick={() => setShowAdvanced(!showAdvanced)}
            >
              <span>{showAdvanced ? "▾" : "▸"} Tùy chọn nâng cao (CRF, encoder, bitrate)</span>
              <span className="ctrl-val">{encoderPreset === "auto" ? "Tự động" : encoderPreset}</span>
            </button>
            {showAdvanced && (
              <div className="advanced-box">
                {compression === "custom" ? (
                  <div className="ctrl-row">
                    <div className="ctrl-head">
                      <span>CRF (thấp = nét hơn)</span>
                      <span className="ctrl-val">{crfValue}</span>
                    </div>
                    <input
                      className="pro-slider"
                      type="range"
                      min={14}
                      max={34}
                      step={1}
                      value={crfValue}
                      style={{ ["--pct" as string]: `${((crfValue - 14) / 20) * 100}%` }}
                      onChange={(e) => setCrfValue(Number(e.target.value))}
                    />
                  </div>
                ) : (
                  <p className="hint-text" style={{ marginTop: 0 }}>
                    Chọn mức nén "Tùy chỉnh" để chỉnh CRF thủ công.
                  </p>
                )}

                <div className="text-times">
                  <label>
                    FPS tùy chỉnh
                    <input
                      type="number"
                      className="pro-input small"
                      min={10}
                      max={60}
                      step={1}
                      value={exportFps}
                      onChange={(e) =>
                        setExportFps(Math.min(60, Math.max(10, Number(e.target.value) || 30)))
                      }
                    />
                  </label>
                </div>

                <div>
                  <div className="ctrl-head">
                    <span>Encoder preset (H.264)</span>
                    <span className="ctrl-val">{encoderPreset === "auto" ? "Tự động" : encoderPreset}</span>
                  </div>
                  <div className="seg-wrap">
                    {["auto", "superfast", "veryfast", "fast", "medium", "slow"].map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={"seg-btn" + (encoderPreset === id ? " on" : "")}
                        onClick={() => setEncoderPreset(id)}
                      >
                        {id === "auto" ? "Tự động" : id}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="seg-grid cols-2">
                  <button
                    type="button"
                    className={"seg-btn" + (rateMode === "crf" ? " on" : "")}
                    onClick={() => setRateMode("crf")}
                  >
                    Theo CRF
                  </button>
                  <button
                    type="button"
                    className={"seg-btn" + (rateMode === "bitrate" ? " on" : "")}
                    onClick={() => setRateMode("bitrate")}
                  >
                    Bitrate đích
                  </button>
                </div>

                {rateMode === "bitrate" && (
                  <div className="ctrl-row">
                    <div className="ctrl-head">
                      <span>Bitrate đích</span>
                      <span className="ctrl-val">{bitrateMbps.toFixed(0)} Mbps</span>
                    </div>
                    <input
                      className="pro-slider"
                      type="range"
                      min={2}
                      max={50}
                      step={1}
                      value={bitrateMbps}
                      style={{ ["--pct" as string]: `${((bitrateMbps - 2) / 48) * 100}%` }}
                      onChange={(e) => setBitrateMbps(Number(e.target.value))}
                    />
                  </div>
                )}

                {estMb && (
                  <p className="hint-text" style={{ marginTop: 0 }}>
                    Ước lượng dung lượng: {estMb}
                  </p>
                )}
              </div>
            )}
          </div>

          {exportProgress !== null && (
            <div className="ctrl-row">
              <div className="ctrl-head">
                <span>Tiến trình xuất</span>
                <span className="ctrl-val">{Math.round(exportProgress)}%</span>
              </div>
              <div className="export-progress big">
                <div style={{ width: `${exportProgress}%` }} />
              </div>
            </div>
          )}

          {lastExportPath && !busy && (
            <div className="export-done-row">
              <span className="truncate" title={lastExportPath}>
                Vừa xuất: {lastExportPath}
              </span>
              <button type="button" className="mini-btn" onClick={onOpenFolder}>
                Mở thư mục
              </button>
            </div>
          )}
        </div>

        <div className="modal-foot">
          {busy ? (
            <button type="button" className="mini-btn danger" onClick={onCancelExport}>
              Hủy xuất
            </button>
          ) : (
            <button type="button" className="mini-btn" onClick={onClose}>
              Đóng
            </button>
          )}
          <button
            type="button"
            className="tb-btn primary"
            disabled={!!busy || !videoPath}
            onClick={onExport}
          >
            {busy ? <span className="spinner" /> : null}
            <span>
              {exportFormat === "gif" ? "Xuất tệp GIF" : "Xuất video MP4"}
              {duration > 0 ? ` · ${outDuration.toFixed(1)}s` : ""}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
