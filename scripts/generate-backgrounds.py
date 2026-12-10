#!/usr/bin/env python3
"""
Procedural generator for Smart Screen Recorder woven layered-wave backgrounds ("Dải màu").

Generates 2560x1440 anti-aliased PNG assets into src/assets/backgrounds/*.png.
Original procedural artwork (overlapping noise-perturbed sinusoidal strata with
slope-aware shading, soft inter-layer shadows, and luminous crest highlights).

Usage:
    python3 scripts/generate-backgrounds.py
"""

from __future__ import annotations

import math
from pathlib import Path
import numpy as np
from PIL import Image

WIDTH = 2560
HEIGHT = 1440
OUT_DIR = Path(__file__).resolve().parent.parent / "src" / "assets" / "backgrounds"


def hex_to_rgb(h: str) -> np.ndarray:
    h = h.lstrip("#")
    return np.array(
        [int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0],
        dtype=np.float32,
    )


def sample_palette(stops: list[np.ndarray], t: float) -> np.ndarray:
    """Smooth cubic-eased interpolation across palette color stops."""
    t = float(np.clip(t, 0.0, 1.0))
    n = len(stops) - 1
    x = t * n
    i = min(int(math.floor(x)), n - 1)
    f = x - i
    # Smoothstep easing inside each segment for rich transitions
    f_smooth = f * f * (3.0 - 2.0 * f)
    return stops[i] * (1.0 - f_smooth) + stops[i + 1] * f_smooth


def value_noise_1d(u: np.ndarray, rng: np.random.Generator, knots: int) -> np.ndarray:
    """Smooth quintic-interpolated 1D value noise in [-1, 1] across u in [0, 1]."""
    vals = rng.uniform(-1.0, 1.0, size=knots + 2).astype(np.float32)
    x = u * knots
    idx = np.floor(x).astype(np.int32)
    f = (x - idx).astype(np.float32)
    # Quintic fade
    s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0)
    return vals[idx] * (1.0 - s) + vals[idx + 1] * s


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# 4x4 Bayer matrix normalized to [-0.5, 0.5] for subtle banding-free dithering
# that still compresses cleanly in PNG.
BAYER_4X4 = (
    np.array(
        [
            [0, 8, 2, 10],
            [12, 4, 14, 6],
            [3, 11, 1, 9],
            [15, 7, 13, 5],
        ],
        dtype=np.float32,
    )
    / 16.0
    - 0.5
)


PALETTES = [
    {
        "id": "ocean-amber",
        "name": "Biển ngọc cam",
        "seed": 1042,
        "bands": 21,
        "tilt": -0.09,
        "light_dir": 1.0,
        "shadow_strength": 0.28,
        "rim_strength": 0.16,
        # Deep ocean blue -> cerulean -> turquoise teal -> emerald -> warm gold -> tangerine orange
        "stops": [
            "#0b234a",
            "#124178",
            "#15669a",
            "#138aa4",
            "#1ca38f",
            "#41b072",
            "#8cc056",
            "#d9be48",
            "#ec9a36",
            "#df6c2a",
            "#b94420",
        ],
    },
    {
        "id": "sunset-coral",
        "name": "Hoàng hôn",
        "seed": 2087,
        "bands": 20,
        "tilt": 0.08,
        "light_dir": -1.0,
        "shadow_strength": 0.27,
        "rim_strength": 0.17,
        # Deep twilight indigo -> plum -> magenta -> rose coral -> tangerine -> golden peach
        "stops": [
            "#191038",
            "#37175c",
            "#632074",
            "#972973",
            "#c73d68",
            "#e35e58",
            "#f0854e",
            "#f6ad58",
            "#f8cf7a",
            "#e89763",
        ],
    },
    {
        "id": "forest-mist",
        "name": "Rừng",
        "seed": 3159,
        "bands": 20,
        "tilt": -0.07,
        "light_dir": 1.0,
        "shadow_strength": 0.30,
        "rim_strength": 0.15,
        # Midnight pine -> deep spruce -> forest green -> emerald jade -> sunlit moss -> warm mist
        "stops": [
            "#071d18",
            "#0c3328",
            "#114d38",
            "#176b48",
            "#228955",
            "#3ba462",
            "#66bc6d",
            "#99cf7b",
            "#c5de95",
            "#8ab87a",
        ],
    },
    {
        "id": "violet-dream",
        "name": "Tím mộng",
        "seed": 4271,
        "bands": 20,
        "tilt": 0.10,
        "light_dir": -0.8,
        "shadow_strength": 0.28,
        "rim_strength": 0.17,
        # Cosmic midnight -> deep indigo -> royal violet -> vivid amethyst -> orchid -> rose blush
        "stops": [
            "#110c2d",
            "#241759",
            "#3e2485",
            "#5d34aa",
            "#7e44c2",
            "#a255cf",
            "#c56bcc",
            "#df88c3",
            "#f0acc8",
            "#c474b4",
        ],
    },
    {
        "id": "desert-sand",
        "name": "Cát sa mạc",
        "seed": 5393,
        "bands": 19,
        "tilt": -0.08,
        "light_dir": 0.9,
        "shadow_strength": 0.29,
        "rim_strength": 0.15,
        # Deep espresso -> mahogany -> burnt sienna -> terracotta -> ochre gold -> sunlit sand
        "stops": [
            "#23110b",
            "#441f14",
            "#6b301b",
            "#944524",
            "#b9612d",
            "#d3823d",
            "#e3a458",
            "#ecc37e",
            "#f2d9a5",
            "#d69e63",
        ],
    },
    {
        "id": "midnight-aurora",
        "name": "Đêm",
        "seed": 6517,
        "bands": 21,
        "tilt": 0.07,
        "light_dir": 1.0,
        "shadow_strength": 0.34,
        "rim_strength": 0.18,
        # Abyssal midnight -> deep navy -> royal cobalt -> slate teal -> aurora cyan -> twilight violet
        "stops": [
            "#050a18",
            "#0a1630",
            "#10254d",
            "#163a6c",
            "#175585",
            "#147495",
            "#1e939e",
            "#3bb0a2",
            "#2a6e91",
            "#263f78",
            "#182148",
        ],
    },
]


def render_woven_waves(cfg: dict) -> Image.Image:
    rng = np.random.default_rng(cfg["seed"])
    stops = [hex_to_rgb(c) for c in cfg["stops"]]
    n_bands: int = cfg["bands"]
    tilt: float = cfg["tilt"]
    light_dir: float = cfg["light_dir"]
    shadow_strength: float = cfg["shadow_strength"]
    rim_strength: float = cfg["rim_strength"]

    u = np.linspace(0.0, 1.0, WIDTH, dtype=np.float32)  # (W,)
    y_px = np.arange(HEIGHT, dtype=np.float32)[:, None]  # (H, 1)

    # Start canvas with a deep rich base gradient from the first two palette stops
    c_top = stops[0] * 0.88
    c_top2 = stops[1] * 0.96
    v_norm = y_px / float(HEIGHT)
    canvas = (
        c_top[None, None, :] * (1.0 - v_norm[:, :, None] * 0.45)
        + c_top2[None, None, :] * (v_norm[:, :, None] * 0.45)
    )
    canvas = np.broadcast_to(canvas, (HEIGHT, WIDTH, 3)).copy()

    # Global sweeping phase anchors so adjacent bands weave coherently rather than chaotically
    p1_base = rng.uniform(0.0, 2.0 * math.pi)
    p2_base = rng.uniform(0.0, 2.0 * math.pi)
    p3_base = rng.uniform(0.0, 2.0 * math.pi)
    f1 = rng.uniform(0.75, 1.15)
    f2 = rng.uniform(1.85, 2.55)
    f3 = rng.uniform(3.6, 4.9)

    for i in range(n_bands):
        frac = i / max(1, n_bands - 1)  # 0..1 from top to bottom

        # Base vertical anchor (slightly before top edge to near bottom edge)
        v0 = -0.02 + frac * 1.02

        # Gentle progressive diagonal sweep across canvas that subtly bends with depth
        sweep = tilt * (u - 0.5) * (0.75 + 0.5 * math.sin(frac * math.pi))

        # Slowly drifting phases create interwoven swelling & pinching between neighboring bands
        ph1 = p1_base + i * 0.46 + 0.35 * math.sin(i * 0.7)
        ph2 = p2_base - i * 0.62 + 0.40 * math.cos(i * 0.55)
        ph3 = p3_base + i * 0.95

        # Amplitudes vary smoothly per band so some strata form wide hills and others sleek ribbons
        a1 = (0.055 + 0.028 * math.sin(i * 0.65 + 0.4)) * (0.85 + 0.3 * math.sin(frac * math.pi))
        a2 = 0.026 + 0.014 * math.cos(i * 0.9 - 0.3)
        a3 = 0.010 + 0.006 * math.sin(i * 1.3 + 1.1)

        # Localized smooth swell to create organic woven overlapping crests
        swell_center = (0.18 + 0.64 * ((i * 0.37) % 1.0))
        swell_width = rng.uniform(0.18, 0.34)
        swell_amp = rng.uniform(-0.038, 0.044)
        swell = swell_amp * np.exp(-0.5 * ((u - swell_center) / swell_width) ** 2)

        # Smooth 1D value noise perturbation
        noise = 0.022 * value_noise_1d(u, rng, knots=6) + 0.008 * value_noise_1d(u, rng, knots=12)

        curve_v = (
            v0
            + sweep
            + a1 * np.sin(2.0 * math.pi * f1 * u + ph1)
            + a2 * np.sin(2.0 * math.pi * f2 * u + ph2)
            + a3 * np.sin(2.0 * math.pi * f3 * u + ph3)
            + swell
            + noise
        )
        curve_y = (curve_v * HEIGHT).astype(np.float32)  # (W,)

        # Horizontal slope of the wave crest for subtle sculptural lighting
        slope = np.gradient(curve_y)  # pixels y per pixel x
        slope_light = np.clip(-slope * light_dir * 0.38, -0.14, 0.14)  # (W,)

        # Color for this band + deeper shade toward lower part of the band
        # Slight alternating luminance/hue nudge keeps adjacent bands distinct yet harmonious
        t_color = np.clip(frac + 0.012 * math.sin(i * 1.7), 0.0, 1.0)
        base_col = sample_palette(stops, t_color)
        next_col = sample_palette(stops, min(1.0, t_color + 0.07))

        # Slight per-band richness modulation
        ridge_col = np.clip(base_col * 1.06 + 0.025, 0.0, 1.0)
        deep_col = np.clip(base_col * 0.68 + next_col * 0.24, 0.0, 1.0)

        # Horizontal tonal flow across each band (soft directional glow)
        horiz_grad = (0.94 + 0.12 * np.sin(math.pi * u + i * 0.25) + slope_light).astype(np.float32)

        # Bounding rows for fast rendering: we need shadow above the ridge and full fill below
        shadow_px = 46.0
        y_min = max(0, int(math.floor(float(curve_y.min()) - shadow_px * 3.5)))
        if y_min >= HEIGHT:
            continue

        # Signed vertical distance in pixels: > 0 inside band, < 0 above band
        d = y_px[y_min:, :] - curve_y[None, :]  # (H_sub, W)

        # 1) Soft cast shadow onto underlying layers just above the crest (d < 0)
        shadow_zone = (d < 1.5) & (d > -shadow_px * 3.5)
        if np.any(shadow_zone):
            # Exponential falloff above the ridge
            sh_t = np.exp(np.minimum(d, 0.0) / shadow_px)
            sh_t = np.where(d < 0.0, sh_t, 0.0)
            # Slightly darker shadow where the wave swells steeper
            sh_mask = (1.0 - shadow_strength * sh_t * sh_t)[:, :, None]
            canvas[y_min:, :, :] *= sh_mask

        # 2) Anti-aliased band coverage (smooth 1.8px subpixel edge)
        alpha = smoothstep(-0.9, 0.9, d)  # (H_sub, W)

        # 3) Volumetric vertical gradient inside the band (crest -> deep trough)
        band_depth = 155.0 + 35.0 * math.sin(i * 0.8)
        grad_t = np.clip(np.maximum(d, 0.0) / band_depth, 0.0, 1.0)
        # Smooth ease for silky cylindrical shading
        grad_t = 1.0 - (1.0 - grad_t) ** 1.65

        # Subtle luminous rim highlight hugging the top edge of the band
        rim_width = 18.0
        rim = np.where(d > -0.5, np.exp(-np.maximum(d, 0.0) / rim_width), 0.0)
        # Boost highlight slightly on light-facing slopes
        rim_local = rim * (rim_strength * (1.0 + 2.2 * np.maximum(slope_light, 0.0))[None, :])

        # Band RGB: interpolate ridge -> deep, modulate horizontally, add soft rim sheen
        band_rgb = (
            ridge_col[None, None, :] * (1.0 - grad_t[:, :, None])
            + deep_col[None, None, :] * grad_t[:, :, None]
        ) * horiz_grad[None, :, None]

        # Rim blends softly toward bright tinted white for woven satin edge
        rim_tint = np.clip(ridge_col * 0.55 + 0.45, 0.0, 1.0)
        band_rgb = band_rgb * (1.0 - rim_local[:, :, None]) + rim_tint[None, None, :] * rim_local[:, :, None]
        band_rgb = np.clip(band_rgb, 0.0, 1.0)

        # Alpha composite band onto canvas
        a3 = alpha[:, :, None]
        canvas[y_min:, :, :] = canvas[y_min:, :, :] * (1.0 - a3) + band_rgb * a3

    # Subtle studio radial sheen & gentle edge depth so the whole frame feels cohesive
    gx = (u[None, :] - 0.5) * 1.6
    gy = ((y_px / float(HEIGHT)) - 0.45) * 1.2
    vignette = 1.0 - 0.10 * np.clip(gx * gx + gy * gy, 0.0, 1.4)
    canvas = np.clip(canvas * vignette[:, :, None], 0.0, 1.0)

    # Gentle ordered Bayer 4x4 dithering (0.75/255) eliminates 8-bit gradient banding
    # while keeping PNG lossless compression clean and compact.
    bayer_tiled = np.tile(BAYER_4X4, (HEIGHT // 4, WIDTH // 4))[:, :, None]
    out_u8 = np.clip(np.round(canvas * 255.0 + bayer_tiled * 0.75), 0, 255).astype(np.uint8)
    return Image.fromarray(out_u8, mode="RGB")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for cfg in PALETTES:
        out_path = OUT_DIR / f"{cfg['id']}.png"
        img = render_woven_waves(cfg)
        img.save(out_path, format="PNG", optimize=True)
        size_kb = out_path.stat().st_size / 1024.0
        print(f"Generated {out_path.name}: {img.size[0]}x{img.size[1]} ({size_kb:.1f} KB) — {cfg['name']}")


if __name__ == "__main__":
    main()
