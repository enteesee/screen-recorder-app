import {
  ATTRIBUTE_GROUPS,
  timelineKindLabel,
  type TimelineItemKind,
} from "../timelineOps";

export function PasteAttributesModal(props: {
  kind: TimelineItemKind;
  selectedGroups: string[];
  onToggleGroup: (id: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onApply: () => void;
  onClose: () => void;
}) {
  const { kind, selectedGroups, onToggleGroup, onSelectAll, onClearAll, onApply, onClose } = props;
  const groups = ATTRIBUTE_GROUPS[kind];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card paste-attr-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Dán thuộc tính"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <b>Dán thuộc tính · {timelineKindLabel(kind)}</b>
            <p className="modal-sub">
              Chỉ sao chép nhóm thuộc tính đã chọn sang mục đích; giữ nguyên thời điểm bắt đầu, độ dài và ID.
            </p>
          </div>
          <button type="button" className="mini-btn" onClick={onClose}>
            Đóng
          </button>
        </div>

        <div className="paste-attr-toolbar">
          <button type="button" className="mini-btn" onClick={onSelectAll}>
            Chọn tất cả
          </button>
          <button type="button" className="mini-btn" onClick={onClearAll}>
            Bỏ chọn
          </button>
          <span className="ctrl-val">
            Đã chọn {selectedGroups.length}/{groups.length}
          </span>
        </div>

        <div className="paste-attr-list">
          {groups.map((g) => {
            const checked = selectedGroups.includes(g.id);
            return (
              <label key={g.id} className={"paste-attr-row" + (checked ? " on" : "")}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleGroup(g.id)}
                />
                <span className="paste-attr-text">
                  <b>{g.label}</b>
                  <span>{g.desc}</span>
                </span>
              </label>
            );
          })}
        </div>

        <div className="modal-foot">
          <button type="button" className="mini-btn" onClick={onClose}>
            Hủy
          </button>
          <button
            type="button"
            className="tb-btn primary"
            disabled={selectedGroups.length === 0}
            onClick={onApply}
          >
            Áp dụng thuộc tính
          </button>
        </div>
      </div>
    </div>
  );
}
