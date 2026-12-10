import {
  COLOR_PRESETS,
  DEFAULT_COLOR_GRADE,
  clampColorParam,
  colorPresetLabel,
  gradeFromPreset,
  isColorGradeIdentity,
  patchColorGrade,
  type ColorGrade,
} from "../colorFilter";

const SLIDER_DEFS: readonly {
  key: "brightness" | "contrast" | "saturation" | "temperature";
  label: string;
  hint?: string;
}[] = [
  { key: "brightness", label: "Sáng" },
  { key: "contrast", label: "Tương phản" },
  { key: "saturation", label: "Bão hòa" },
  { key: "temperature", label: "Ấm / lạnh", hint: "Âm = lạnh · Dương = ấm" },
];

export function ColorGradeControls(props: {
  grade: ColorGrade;
  onChange: (next: ColorGrade) => void;
  title?: string;
  onHelp?: () => void;
}) {
  const { grade, onChange, title, onHelp } = props;
  const isIdentity = isColorGradeIdentity(grade);

  return (
    <div className="color-grade-box">
      <div className="ctrl-head" style={{ marginBottom: 6 }}>
        <span className="insp-title inline" style={{ marginBottom: 0 }}>
          {title ?? "Bộ lọc màu"}
          {onHelp && (
            <button
              type="button"
              className="inline-help-btn"
              title="Xem hướng dẫn Bộ lọc màu"
              aria-label="Hướng dẫn Bộ lọc màu"
              onClick={onHelp}
            >
              ?
            </button>
          )}
        </span>
        <span className="ctrl-val">{colorPresetLabel(grade.preset)}</span>
      </div>

      <div className="seg-grid cols-3" style={{ marginBottom: 10 }}>
        {COLOR_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={"seg-btn" + (grade.preset === p.id ? " on" : "")}
            onClick={() => onChange(gradeFromPreset(p.id))}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="color-sliders">
        {SLIDER_DEFS.map(({ key, label, hint }) => {
          const val = grade[key];
          const pct = ((val + 100) / 200) * 100;
          return (
            <div key={key} className="ctrl-row compact-slider">
              <div className="ctrl-head">
                <span title={hint}>{label}</span>
                <input
                  type="number"
                  className="color-num-input"
                  min={-100}
                  max={100}
                  step={1}
                  aria-label={label}
                  value={val}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === "" || raw === "-") return;
                    const parsed = Number(raw);
                    if (!Number.isFinite(parsed)) return;
                    onChange(patchColorGrade(grade, { [key]: clampColorParam(parsed, val) }));
                  }}
                />
              </div>
              <input
                className="pro-slider"
                type="range"
                min={-100}
                max={100}
                step={1}
                value={val}
                style={{ ["--pct" as string]: `${pct}%` }}
                onChange={(e) =>
                  onChange(patchColorGrade(grade, { [key]: clampColorParam(Number(e.target.value), val) }))
                }
              />
            </div>
          );
        })}
      </div>

      <div className="media-actions" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="mini-btn"
          disabled={isIdentity}
          onClick={() => onChange({ ...DEFAULT_COLOR_GRADE })}
        >
          Đặt lại về Gốc
        </button>
      </div>
    </div>
  );
}
