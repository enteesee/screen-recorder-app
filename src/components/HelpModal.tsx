import { useEffect, useMemo, useState } from "react";
import { HELP_TOPICS, SHORTCUT_ROWS } from "../helpContent";

function normalizeVi(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

export function HelpModal(props: {
  open: boolean;
  initialTopicId?: string | null;
  onClose: () => void;
}) {
  const { open, initialTopicId, onClose } = props;
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>(initialTopicId || HELP_TOPICS[0].id);

  useEffect(() => {
    if (open) {
      setQuery("");
      if (initialTopicId) setSelectedId(initialTopicId);
    }
  }, [open, initialTopicId]);

  const activeId = selectedId;

  const qNorm = normalizeVi(query.trim());

  const filteredTopics = useMemo(() => {
    if (!qNorm) return HELP_TOPICS;
    return HELP_TOPICS.filter((t) => {
      const hay = normalizeVi(
        [t.title, t.purpose, ...t.steps, ...(t.shortcuts ?? []), ...t.tips, ...t.keywords].join(" ")
      );
      return hay.includes(qNorm);
    });
  }, [qNorm]);

  const filteredShortcuts = useMemo(() => {
    if (!qNorm) return SHORTCUT_ROWS;
    return SHORTCUT_ROWS.filter((r) =>
      normalizeVi(`${r.group} ${r.keys} ${r.desc}`).includes(qNorm)
    );
  }, [qNorm]);

  if (!open) return null;

  const showShortcutsView = activeId === "__shortcuts__";
  const currentTopic =
    filteredTopics.find((t) => t.id === activeId) ??
    HELP_TOPICS.find((t) => t.id === activeId) ??
    filteredTopics[0] ??
    null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card help-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Hướng dẫn sử dụng & Phím tắt"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="help-head-left">
            <b>Hướng dẫn sử dụng & Phím tắt</b>
            <input
              type="search"
              className="pro-input help-search"
              placeholder="Tìm tính năng, phím tắt (vd: lọc màu, dán thuộc tính, GIF, Alt+kéo)…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          <button type="button" className="mini-btn" onClick={onClose}>
            Đóng (Esc)
          </button>
        </div>

        <div className="help-body">
          <nav className="help-toc" aria-label="Mục lục trợ giúp">
            <button
              type="button"
              className={"help-toc-item" + (showShortcutsView ? " on" : "")}
              onClick={() => setSelectedId("__shortcuts__")}
            >
              <span>Bảng phím tắt</span>
              <span className="help-toc-count">{filteredShortcuts.length}</span>
            </button>
            <div className="help-toc-sep" />
            {filteredTopics.map((t) => (
              <button
                key={t.id}
                type="button"
                className={"help-toc-item" + (!showShortcutsView && currentTopic?.id === t.id ? " on" : "")}
                onClick={() => setSelectedId(t.id)}
              >
                <span>{t.title}</span>
              </button>
            ))}
            {filteredTopics.length === 0 && (
              <p className="hint-text" style={{ padding: "8px 10px" }}>
                Không tìm thấy mục nào khớp “{query}”.
              </p>
            )}
          </nav>

          <div className="help-content">
            {showShortcutsView ? (
              <div className="help-article">
                <h3>Bảng phím tắt đầy đủ</h3>
                {filteredShortcuts.length === 0 ? (
                  <p className="hint-text">Không có phím tắt khớp “{query}”.</p>
                ) : (
                  Array.from(new Set(filteredShortcuts.map((r) => r.group))).map((group) => (
                    <div key={group} className="help-sc-group">
                      <div className="help-sc-heading">{group}</div>
                      <div className="shortcut-list">
                        {filteredShortcuts
                          .filter((r) => r.group === group)
                          .map((r) => (
                            <div key={`${r.group}-${r.keys}`} className="shortcut-row">
                              <kbd>{r.keys}</kbd>
                              <span>{r.desc}</span>
                            </div>
                          ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : currentTopic ? (
              <div className="help-article">
                <h3>{currentTopic.title}</h3>
                <div className="help-block">
                  <div className="help-label">Dùng để làm gì</div>
                  <p>{currentTopic.purpose}</p>
                </div>
                <div className="help-block">
                  <div className="help-label">Thao tác từng bước</div>
                  <ol className="help-steps">
                    {currentTopic.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                </div>
                {currentTopic.shortcuts && currentTopic.shortcuts.length > 0 && (
                  <div className="help-block">
                    <div className="help-label">Phím tắt liên quan</div>
                    <ul className="help-list">
                      {currentTopic.shortcuts.map((sc, i) => (
                        <li key={i}>{sc}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="help-block">
                  <div className="help-label">Lưu ý & lỗi thường gặp</div>
                  <ul className="help-list">
                    {currentTopic.tips.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="help-article">
                <p className="hint-text">Chọn một mục bên trái hoặc đổi từ khóa tìm kiếm.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
