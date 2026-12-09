#!/usr/bin/env python3
"""
Tạo ảnh con trỏ chuột độ phân giải cao (128x128 RGBA) kiểu macOS sắc nét
có viền trắng và bóng đổ mềm cho pipeline export video.

Hotspot (đầu mũi tên) nằm tại tỉ lệ (16/128, 10/128) = (0.125, 0.078125).
Chạy lại: python3 scripts/generate-cursor.py
"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter


OUT_PATH = Path(__file__).resolve().parent.parent / "src-tauri" / "helper" / "cursor.png"


def generate_macos_cursor(out_path: Path, size: int = 128) -> None:
    # Vẽ ở độ phân giải 4x (512x512) rồi hạ bằng Lanczos để khử răng cưa mượt tuyệt đối.
    ss = 4
    w = size * ss
    scale = w / 32.0

    # Tọa độ mũi tên chuẩn macOS trên lưới 32x32, đầu mũi tên ở (4.0, 2.5).
    poly = [
        (4.0, 2.5),
        (4.0, 25.0),
        (9.3, 19.9),
        (12.9, 27.6),
        (15.9, 26.2),
        (12.3, 18.6),
        (19.8, 18.6),
    ]
    pts = [(x * scale, y * scale) for x, y in poly]

    # 1. Lớp bóng đổ mềm (offset nhẹ xuống dưới-phải)
    shadow_layer = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow_layer)
    sh_dx, sh_dy = 0.6 * scale, 1.4 * scale
    sh_pts = [(x + sh_dx, y + sh_dy) for x, y in pts]
    stroke_w = int(round(2.4 * scale))
    # Vẽ bóng theo viền ngoài (polygon + tròn tại đỉnh để bo góc mịn)
    sd.polygon(sh_pts, fill=(0, 0, 0, 115))
    for i in range(len(sh_pts)):
        p0 = sh_pts[i]
        p1 = sh_pts[(i + 1) % len(sh_pts)]
        sd.line([p0, p1], fill=(0, 0, 0, 115), width=stroke_w)
        r = stroke_w / 2.0
        sd.ellipse((p0[0] - r, p0[1] - r, p0[0] + r, p0[1] + r), fill=(0, 0, 0, 115))
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=1.5 * scale))

    # 2. Lớp viền trắng sắc nét bo đỉnh mềm (stroke join round)
    white_layer = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    wd = ImageDraw.Draw(white_layer)
    border_w = int(round(2.35 * scale))
    wd.polygon(pts, fill=(255, 255, 255, 255))
    for i in range(len(pts)):
        p0 = pts[i]
        p1 = pts[(i + 1) % len(pts)]
        wd.line([p0, p1], fill=(255, 255, 255, 255), width=border_w)
        r = border_w / 2.0
        wd.ellipse((p0[0] - r, p0[1] - r, p0[0] + r, p0[1] + r), fill=(255, 255, 255, 255))

    # 3. Lớp thân đen chuẩn macOS
    black_layer = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    bd = ImageDraw.Draw(black_layer)
    bd.polygon(pts, fill=(14, 15, 20, 255))

    # Ghép các lớp & thu nhỏ Lanczos về 128x128
    canvas = Image.alpha_composite(shadow_layer, white_layer)
    canvas = Image.alpha_composite(canvas, black_layer)
    final_img = canvas.resize((size, size), Image.Resampling.LANCZOS)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    final_img.save(out_path, format="PNG", optimize=True)
    print(f"Generated {out_path} ({final_img.size[0]}x{final_img.size[1]}, {out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    generate_macos_cursor(OUT_PATH, size=128)
