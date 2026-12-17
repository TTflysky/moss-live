# 生成 PWA 图标：与界面同一个品牌记号（石灰圆角块 + 深色圆环）
# 用法：python tools/make-icons.py
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"

BG = (19, 22, 19, 255)          # 近黑底
LIME = (200, 255, 64, 255)      # 品牌石灰
INK = (18, 20, 16, 255)         # 石灰上的深色

SIZES = {
    "icon-192.png": 192,
    "icon-512.png": 512,
    "icon-maskable-512.png": 512,
    "apple-touch-icon.png": 180,
    "favicon-64.png": 64,
}


def draw_icon(size: int, *, maskable: bool = False) -> Image.Image:
    scale = 4  # 先画大再缩，边缘才干净
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # maskable 版本要留安全区，图形只占中间 72%
    pad = int(s * 0.14) if maskable else 0
    radius = int((s - pad * 2) * 0.24)
    d.rounded_rectangle([pad, pad, s - pad, s - pad], radius=radius, fill=LIME)

    cx = cy = s / 2
    # 外环
    ring_r = s * 0.30
    ring_w = max(2 * scale, int(s * 0.035))
    d.ellipse(
        [cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r],
        outline=INK,
        width=ring_w,
    )
    # 中心实心核
    core_r = s * 0.11
    d.ellipse([cx - core_r, cy - core_r, cx + core_r, cy + core_r], fill=INK)
    # 一道斜切弧，做出"正在工作"的方向感
    arc_r = s * 0.38
    d.arc(
        [cx - arc_r, cy - arc_r, cx + arc_r, cy + arc_r],
        start=205,
        end=320,
        fill=INK,
        width=max(scale, int(s * 0.022)),
    )

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size in SIZES.items():
        icon = draw_icon(size, maskable=name.startswith("icon-maskable"))
        icon.save(OUT / name)
        print(f"  {name}  {size}x{size}")
    print(f"图标已写入 {OUT}")


if __name__ == "__main__":
    main()
