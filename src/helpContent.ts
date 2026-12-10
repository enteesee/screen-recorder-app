export type HelpTopic = {
  id: string;
  title: string;
  purpose: string;
  steps: string[];
  shortcuts?: string[];
  tips: string[];
  keywords: string[];
};

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "record",
    title: "Quay màn hình & Vùng quay (ROI)",
    purpose: "Ghi hình toàn màn hình hoặc chỉ một vùng khoanh trên màn hình thật kèm quỹ đạo chuột và tổ hợp phím tắt.",
    steps: [
      "Mở tab Quay ở panel bên trái để chọn Màn hình quay và bật/tắt Đếm ngược 3-2-1.",
      "Nếu chỉ muốn ghi một khu vực: bật Chỉ quay vùng khoanh (ROI) → bấm Khoanh vùng trên màn hình → kéo chuột chọn vùng → nhấn Enter (Esc để hủy).",
      "Bấm nút Quay màn hình ở thanh trên để bắt đầu, bấm Dừng quay khi hoàn tất.",
    ],
    shortcuts: ["Esc — Hủy đếm ngược hoặc hủy cửa sổ khoanh vùng ROI"],
    tips: [
      "Trên macOS cần cấp quyền Screen Recording trong System Settings → Privacy & Security → Screen Recording rồi mở lại app.",
      "Phím tắt keycap chỉ ghi tổ hợp có Ctrl/Alt (trên Windows), không bao giờ ghi phím gõ thường hay mật khẩu.",
    ],
    keywords: ["quay", "man hinh", "roi", "vung quay", "dem nguoc", "keycap", "phim tat"],
  },
  {
    id: "zoom",
    title: "Zoom theo chuột & Mốc zoom X/Y",
    purpose: "Tự động phóng to và lia camera mượt theo các cú click, hoặc chỉnh thủ công vị trí tâm zoom X/Y (%).",
    steps: [
      "Mở tab Quay → nhóm Zoom theo chuột để bật/tắt Zoom theo chuột/click, chỉnh Độ sâu zoom và mở Chi tiết camera khi cần tinh chỉnh Độ ổn định, Đón đầu, Vào/Ra/Giữ.",
      "Để thêm mốc nhấn thủ công tại playhead: mở tab Thêm → Thêm mốc zoom.",
      "Bấm một chấm trên lane Click ở timeline để mở Inspector bên phải và nhập chính xác tọa độ X/Y (%) hoặc kéo mốc trên timeline để đổi thời điểm.",
    ],
    shortcuts: ["Ctrl/Cmd+D — Nhân đôi mốc click giữ nguyên X/Y", "Delete — Xóa mốc click đang chọn"],
    tips: [
      "Tắt Zoom theo chuột / click nếu chỉ muốn xuất màn hình nguyên khung không phóng to.",
      "Mọi thao tác thêm, xóa hoặc sửa X/Y mốc click đều hoàn tác được bằng Ctrl/Cmd+Z.",
    ],
    keywords: ["zoom", "chuot", "click", "camera", "x", "y", "toa do", "moc zoom", "con tro"],
  },
  {
    id: "highlight",
    title: "Vùng nổi bật & Đóng băng hình",
    purpose: "Giữ nét vùng quan trọng kèm viền màu, đồng thời phủ tối và/hoặc làm mờ phần nền xung quanh; có thể đóng băng khung hình để giải thích kỹ hơn.",
    steps: [
      "Đưa playhead tới thời điểm cần nhấn mạnh → mở tab Thêm → Thêm vùng nổi bật.",
      "Kéo chuột trực tiếp trên khung preview để khoanh vùng (nhấn Esc nếu muốn hủy).",
      "Kéo thân vùng để di chuyển, kéo chấm góc để đổi cỡ; chỉnh Phủ tối, Làm mờ nền, Viền và bật Đóng băng hình ở Inspector bên phải.",
    ],
    shortcuts: ["Esc — Hủy chế độ khoanh vùng", "Alt/Option+kéo trên timeline — Nhân đôi vùng nổi bật"],
    tips: [
      "Vùng nổi bật chỉ hiển thị đúng trong khoảng [Bắt đầu, Kết thúc]; ngoài khoảng đó viền và lớp tối tự ẩn để khớp 100% file xuất.",
      "Khi bật Đóng băng hình, video nguồn, camera và con trỏ đứng yên tại điểm bắt đầu vùng trong khi chữ/media vẫn chạy theo timeline.",
    ],
    keywords: ["noi bat", "highlight", "dong bang", "freeze", "vien", "phu toi", "lam mo nen"],
  },
  {
    id: "blur",
    title: "Vùng mờ (Blur / Pixelate)",
    purpose: "Che mật khẩu, token, email hoặc dữ liệu nhạy cảm bám chặt theo nội dung màn hình kể cả khi camera zoom/pan.",
    steps: [
      "Đưa playhead tới thời điểm bắt đầu cần che → tab Thêm → Thêm vùng mờ.",
      "Kéo vùng mờ trên preview tới đúng vị trí cần che và kéo chấm góc để khớp kích thước.",
      "Trong Inspector bên phải, chọn kiểu Mờ mịn (Blur) hoặc Ô vuông (Pixelate), chỉnh Cường độ và thời gian hiển thị.",
    ],
    shortcuts: ["Delete — Xóa vùng mờ đang chọn"],
    tips: [
      "Vùng mờ chỉ có hiệu lực trong đúng khoảng [Bắt đầu, Kết thúc] cả ở preview lẫn khi xuất.",
      "Khi vùng nổi bật và vùng mờ cùng xuất hiện, vùng mờ luôn vẽ sau để dữ liệu nhạy cảm luôn được che kín.",
    ],
    keywords: ["mo", "blur", "pixelate", "che", "nhay cam", "mat khau"],
  },
  {
    id: "text",
    title: "Chữ chèn (Text Overlay)",
    purpose: "Thêm tiêu đề, chú thích, bước hướng dẫn theo từng đoạn thời gian với nền pill bo góc đồng bộ preview/export.",
    steps: [
      "Đặt playhead tại thời điểm muốn hiện chữ → nhấn phím T (hoặc tab Thêm → Thêm chữ).",
      "Kéo trực tiếp dòng chữ trên preview để đặt vị trí (có đường gióng giữa khung).",
      "Chỉnh nội dung, cỡ/màu chữ, Đậm/Nghiêng, nền chữ và bo góc ở Inspector bên phải.",
      "Để dùng lại kiểu chữ vừa chỉnh ở đoạn khác: giữ Alt/Option rồi kéo khối chữ trên timeline sang vị trí mới, hoặc dùng Ctrl/Cmd+C rồi Ctrl/Cmd+V tại playhead, hoặc Alt/Option+V để Dán thuộc tính sang chữ khác.",
    ],
    shortcuts: [
      "T — Thêm chữ tại playhead",
      "Alt/Option+kéo — Nhân đôi và kéo bản sao sang thời điểm mới",
      "Ctrl/Cmd+C / Ctrl/Cmd+V — Sao chép / Dán tại playhead",
      "Alt/Option+V — Dán thuộc tính sang chữ đích",
    ],
    tips: [
      "Dán thuộc tính giữ nguyên thời gian, độ dài và nội dung chữ đích (trừ khi bạn tích chọn nhóm Nội dung chữ).",
    ],
    keywords: ["chu", "text", "tieu de", "chu thich", "copy", "dan thuoc tinh", "font"],
  },
  {
    id: "media",
    title: "Ảnh & Video chèn (Media Overlay)",
    purpose: "Chèn logo, hình minh họa hoặc clip phụ (MP4/MOV) lên khung hình theo thời gian.",
    steps: [
      "Mở tab Thêm → Chèn ảnh / video (hoặc kéo-thả trực tiếp file ảnh/video vào cửa sổ app).",
      "Kéo trên preview để đổi vị trí, kéo chấm góc để đổi kích thước giữ đúng tỉ lệ.",
      "Chỉnh bo góc, độ mờ, bóng đổ và (với video) âm lượng, lặp, điểm cắt đầu nguồn ở Inspector bên phải.",
    ],
    shortcuts: ["Ctrl/Cmd+D — Nhân đôi ảnh/video", "Alt/Option+V — Dán thuộc tính hình học/hiển thị/âm thanh"],
    tips: [
      "Khi xuất MP4, âm thanh của video chèn (nếu không tắt tiếng) được trộn tự động bằng FFmpeg amix. Xuất GIF không có âm thanh.",
    ],
    keywords: ["anh", "video", "media", "logo", "overlay", "chen", "am luong"],
  },
  {
    id: "color",
    title: "Bộ lọc màu (Toàn video / Đoạn / Vùng)",
    purpose: "Tăng/giảm sáng, tương phản, bão hòa, ấm/lạnh và áp bộ lọc (Gốc, Rõ màu, Ấm, Lạnh, Đen trắng, Sepia) cho toàn video, từng đoạn thời gian hoặc vùng khoanh màn hình.",
    steps: [
      "Toàn video: mở tab Màu ở panel trái → chọn preset hoặc kéo 4 thanh Sáng / Tương phản / Bão hòa / Ấm-lạnh (-100..100). Bấm Đặt lại về Gốc khi muốn về nguyên bản.",
      "Theo đoạn thời gian: mở tab Thêm → Thêm đoạn màu (tạo theo vùng đang chọn hoặc 3s từ playhead). Trong khoảng [Bắt đầu, Kết thúc], thông số đoạn GHI ĐÈ toàn video (không cộng dồn cháy sáng).",
      "Theo vùng khoanh màn hình: mở tab Thêm → Khoanh vùng lọc màu → kéo khoanh trên preview. Vùng lọc bám nội dung màn hình khi zoom/pan và áp TRÊN kết quả toàn video/đoạn theo thứ tự danh sách.",
    ],
    shortcuts: ["Esc — Hủy chế độ khoanh vùng lọc màu", "Alt/Option+V — Dán bộ lọc màu giữa các đoạn/vùng cùng loại"],
    tips: [
      "Bộ lọc màu chỉ tác động hình video nguồn — không làm đổi màu nền canvas, chữ, keycap, con trỏ hay ảnh/video chèn.",
      "Preview và bản xuất dùng cùng một ma trận màu 3×4 trên sRGB nên màu sắc khớp nhất quán.",
    ],
    keywords: ["mau", "bo loc", "sang", "toi", "tuong phan", "bao hoa", "am", "lanh", "sepia", "den trang", "color", "filter"],
  },
  {
    id: "cut-speed",
    title: "Cắt đầu/cuối, Tách, Xóa ripple & Tốc độ",
    purpose: "Loại bỏ đoạn thừa (nội dung còn lại tự dồn liền mạch) và tăng/giảm tốc độ toàn video hoặc từng đoạn riêng (0.5×–4×).",
    steps: [
      "Cắt đầu/cuối (Trim): kéo 2 tay cầm mép trái/phải trên timeline (hoặc chọn Đặt đầu / Đặt cuối trong menu Khác ở toolbar timeline).",
      "Tách & xóa đoạn giữa (Ripple delete): đặt playhead và bấm Tách (Ctrl/Cmd+B), hoặc dùng I / O (hay Shift+kéo trên timeline) để chọn đoạn → bấm Xóa đoạn (hoặc phím X / Delete).",
      "Tốc độ toàn video: chỉnh ở tab Khung → Tốc độ phát toàn video. Tốc độ từng đoạn: chọn một đoạn trên timeline rồi chọn 0.5× / 1.5× / 2× / 4× ở Inspector bên phải (đoạn tốc độ ghi đè tốc độ toàn video).",
    ],
    shortcuts: ["Ctrl/Cmd+B — Tách đoạn tại playhead", "I / O — Đánh dấu đầu / cuối đoạn chọn", "X — Xóa đoạn chọn (ripple)"],
    tips: [
      "Muốn khôi phục đoạn đã xóa ripple: mở tab Lớp → nhóm Đoạn đã cắt → bấm Khôi phục (hoặc Ctrl/Cmd+Z).",
    ],
    keywords: ["cat", "trim", "tach", "ripple", "toc do", "speed", "xoa doan"],
  },
  {
    id: "timeline-davinci",
    title: "Timeline kiểu DaVinci: Kéo thả, Copy, Nhân đôi & Dán thuộc tính",
    purpose: "Tái sử dụng nhanh định dạng và di chuyển/cắt gọt mọi đối tượng ngay trên timeline (Chữ, Ảnh/Video, Vùng mờ, Vùng nổi bật, Tốc độ, Đoạn màu, Vùng lọc màu, Mốc click).",
    steps: [
      "Di chuyển & đổi độ dài: kéo thân khối trên timeline để đổi vị trí (giữ nguyên độ dài & thuộc tính); kéo mép trái/phải của khối để trim độ dài.",
      "Nhân đôi kéo thả (Alt/Option+kéo): giữ phím Alt (Windows) hoặc Option (macOS) rồi kéo thân khối trên timeline sang vị trí mới — khối gốc đứng yên, bản sao di chuyển theo chuột kèm nhãn Bản sao; thả chuột trước rồi mới thả Alt/Option.",
      "Sao chép & Dán tại playhead: chọn mục → Ctrl/Cmd+C → dời playhead tới điểm mới → Ctrl/Cmd+V để dán bản sao có ID mới ngay tại playhead.",
      "Dán thuộc tính (Paste Attributes): sao chép mục nguồn (Ctrl/Cmd+C) → chọn mục đích cùng loại → nhấn Alt/Option+V (hoặc chuột phải → Dán thuộc tính) → tích chọn nhóm thuộc tính muốn chép → Áp dụng.",
      "Bắt dính (Snapping): nhấn phím N hoặc nút Bắt dính trên toolbar timeline để bật/tắt tự động hút vào playhead, mép mục khác và điểm tách.",
    ],
    shortcuts: [
      "Ctrl/Cmd+C — Sao chép mục đang chọn",
      "Ctrl/Cmd+V — Dán bản sao tại playhead",
      "Ctrl/Cmd+D — Nhân đôi mục đang chọn",
      "Alt/Option+V — Mở hộp thoại Dán thuộc tính",
      "Alt/Option+kéo — Nhân đôi và kéo thả trực tiếp trên timeline",
      "N — Bật / tắt Bắt dính (Snapping)",
      "Chuột phải mục timeline — Menu Sao chép / Dán / Dán thuộc tính / Nhân đôi / Xóa",
    ],
    tips: [
      "Với Đoạn tốc độ và Đoạn màu (không cho phép chồng lấn), bản sao hoặc khối mới đặt đè lên sẽ tự cắt gọn phần chồng của đoạn cũ theo quy tắc ưu tiên đoạn sau.",
      "Mọi thao tác kéo thả, nhân đôi, dán và dán thuộc tính đều hỗ trợ Undo/Redo (Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z).",
    ],
    keywords: ["timeline", "davinci", "copy", "sao chep", "dan", "nhan doi", "alt", "option", "keo tha", "snapping", "bat dinh", "thuoc tinh", "chuot phai"],
  },
  {
    id: "project",
    title: "Lưu & Mở Project (.ssrproj)",
    purpose: "Lưu toàn bộ trạng thái chỉnh sửa, sự kiện chuột/click, lớp, bộ lọc màu và liên kết video gốc để tiếp tục làm việc bất kỳ lúc nào.",
    steps: [
      "Bấm nút Lưu trên thanh trên (hoặc Ctrl/Cmd+S) để lưu file .ssrproj.",
      "Bấm Mở (hoặc Ctrl/Cmd+O) để mở project đã lưu; hoặc mở nhanh trong menu ⋯ → Project gần đây.",
      "Cần lưu bản sao khác: mở menu ⋯ → Lưu thành file khác (Ctrl/Cmd+Shift+S).",
    ],
    shortcuts: ["Ctrl/Cmd+S — Lưu project", "Ctrl/Cmd+Shift+S — Lưu thành file khác", "Ctrl/Cmd+O — Mở project"],
    tips: [
      "Nếu di chuyển file video gốc sang thư mục khác, app sẽ tự hỏi để bạn chỉ lại đường dẫn file video khi mở project.",
      "App tự lưu bản nháp khi có thay đổi chưa lưu và tự xóa bản nháp ngay sau khi bạn lưu .ssrproj thành công.",
    ],
    keywords: ["project", "ssrproj", "luu", "mo", "draft", "ban nhap", "gan day"],
  },
  {
    id: "export",
    title: "Xuất MP4 & GIF",
    purpose: "Kết xuất video thành phẩm với đúng nền, bo góc, zoom, con trỏ, chữ, media, vùng mờ/nổi bật và bộ lọc màu như trên preview.",
    steps: [
      "Chỉnh Tỉ lệ khung hình (Gốc, 16:9, 9:16, 1:1) tại tab Khung bên trái để xem trước bố cục.",
      "Bấm nút Xuất ở góc trên bên phải để mở bảng Xuất tệp.",
      "Chọn Preset nhanh hoặc tự chọn Định dạng (MP4/GIF), Độ phân giải (720p/1080p/1440p/Gốc), FPS và Mức nén. Mở Tùy chọn nâng cao nếu cần chỉnh CRF, encoder preset hoặc Bitrate đích.",
      "Bấm Xuất video MP4 / Xuất tệp GIF và theo dõi tiến trình; có thể bấm Hủy xuất bất kỳ lúc nào.",
    ],
    shortcuts: [],
    tips: [
      "Xuất GIF luôn tự giới hạn cạnh ngắn tối đa 720p và tối đa 30fps để tối ưu dung lượng và bộ nhớ.",
      "Để Encoder preset ở chế độ Tự động để mức nén Nhẹ/Cân bằng/Nét nhất tự chọn tốc độ mã hóa tối ưu.",
    ],
    keywords: ["xuat", "export", "mp4", "gif", "crf", "bitrate", "fps", "do phan giai", "nen"],
  },
];

export type ShortcutRow = { keys: string; desc: string; group: string };

export const SHORTCUT_ROWS: readonly ShortcutRow[] = [
  { group: "Phát lại & Tua", keys: "Space / K", desc: "Phát hoặc tạm dừng" },
  { group: "Phát lại & Tua", keys: "J / L", desc: "Tua lùi / tới nhanh ∓2s (giữ để tăng tốc)" },
  { group: "Phát lại & Tua", keys: "← / →", desc: "Tua từng khung hình (1/30s)" },
  { group: "Phát lại & Tua", keys: "Shift + ← / →", desc: "Tua lùi / tới 1 giây" },
  { group: "Phát lại & Tua", keys: "Alt + ← / →", desc: "Tua lùi / tới 5 giây" },
  { group: "Timeline & DaVinci", keys: "Ctrl/Cmd + C", desc: "Sao chép mục timeline đang chọn" },
  { group: "Timeline & DaVinci", keys: "Ctrl/Cmd + V", desc: "Dán bản sao tại vị trí playhead" },
  { group: "Timeline & DaVinci", keys: "Ctrl/Cmd + D", desc: "Nhân đôi mục đang chọn" },
  { group: "Timeline & DaVinci", keys: "Alt/Option + V", desc: "Dán thuộc tính (Paste Attributes) sang mục đích cùng loại" },
  { group: "Timeline & DaVinci", keys: "Alt/Option + Kéo", desc: "Nhân đôi và kéo bản sao trực tiếp trên timeline" },
  { group: "Timeline & DaVinci", keys: "N", desc: "Bật / tắt Bắt dính (Snapping)" },
  { group: "Timeline & DaVinci", keys: "Ctrl/Cmd + Cuộn", desc: "Phóng to / thu nhỏ trục thời gian timeline" },
  { group: "Cắt & Chèn", keys: "T", desc: "Thêm chữ tại playhead" },
  { group: "Cắt & Chèn", keys: "Ctrl/Cmd + B", desc: "Tách đoạn tại playhead" },
  { group: "Cắt & Chèn", keys: "I / O", desc: "Đánh dấu đầu / cuối đoạn chọn (hoặc Shift + kéo timeline)" },
  { group: "Cắt & Chèn", keys: "X", desc: "Xóa ripple đoạn đang chọn" },
  { group: "Cắt & Chèn", keys: "Delete / Backspace", desc: "Xóa đúng đối tượng đang chọn trong Inspector" },
  { group: "Project & Chung", keys: "Ctrl/Cmd + Z", desc: "Hoàn tác (gồm cả mốc zoom/click, bộ lọc màu, thao tác timeline)" },
  { group: "Project & Chung", keys: "Ctrl/Cmd + Shift + Z / Y", desc: "Làm lại" },
  { group: "Project & Chung", keys: "Ctrl/Cmd + S / Shift + S", desc: "Lưu project / Lưu thành file khác (.ssrproj)" },
  { group: "Project & Chung", keys: "Ctrl/Cmd + O", desc: "Mở project (.ssrproj)" },
  { group: "Project & Chung", keys: "?", desc: "Mở / đóng bảng Trợ giúp & Phím tắt" },
  { group: "Project & Chung", keys: "Esc", desc: "Đóng hộp thoại, hủy khoanh vùng hoặc hủy đếm ngược" },
];
