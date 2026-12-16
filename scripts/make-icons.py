"""Generate VergeScope app icons (icon.ico, icon.png, tray.png)."""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "build")
os.makedirs(OUT, exist_ok=True)

S = 1024  # supersampled canvas


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def make_icon(size=1024):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # gradient rounded square
    c1 = (124, 124, 246)  # #7c7cf6
    c2 = (66, 66, 186)    # #4242ba
    grad = Image.new("RGBA", (size, size))
    gp = grad.load()
    for y in range(size):
        for x in range(size):
            t = (x / size * 0.45 + y / size * 0.55)
            gp[x, y] = lerp(c1, c2, t) + (255,)
    # rounded mask
    r = int(size * 0.225)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    img.paste(grad, (0, 0), mask)

    # subtle top highlight
    hl = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hl)
    hd.rounded_rectangle([int(size * 0.055), int(size * 0.045), size - int(size * 0.055), int(size * 0.5)],
                         radius=int(size * 0.2), fill=(255, 255, 255, 22))
    hl.putalpha(Image.composite(hl.getchannel("A"), Image.new("L", (size, size), 0), mask))
    img = Image.alpha_composite(img, hl)

    d = ImageDraw.Draw(img)

    # stylized white "V" built from two thick rounded strokes
    w = int(size * 0.105)
    left_top = (int(size * 0.255), int(size * 0.25))
    bottom = (int(size * 0.5), int(size * 0.745))
    right_top = (int(size * 0.745), int(size * 0.25))

    def stroke(p1, p2, width, fill):
        d.line([p1, p2], fill=fill, width=width)
        rr = width // 2
        for p in (p1, p2):
            d.ellipse([p[0] - rr, p[1] - rr, p[0] + rr, p[1] + rr], fill=fill)

    # soft shadow under V
    sh = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    off = int(size * 0.018)
    for p1, p2 in ((left_top, bottom), (bottom, right_top)):
        sd.line([(p1[0], p1[1] + off), (p2[0], p2[1] + off)], fill=(20, 20, 80, 90), width=w)
        rr = w // 2
        for p in (p1, p2):
            sd.ellipse([p[0] - rr, p[1] - rr + off, p[0] + rr, p[1] + rr + off], fill=(20, 20, 80, 90))
    sh.putalpha(Image.composite(sh.getchannel("A"), Image.new("L", (size, size), 0), mask))
    img = Image.alpha_composite(img, sh)
    d = ImageDraw.Draw(img)

    stroke(left_top, bottom, w, (255, 255, 255, 255))
    stroke(bottom, right_top, w, (255, 255, 255, 255))

    # small accent dot (traffic pulse) at top-right inside V
    dr = int(size * 0.05)
    cx, cy = int(size * 0.745), int(size * 0.5)
    d.ellipse([cx - dr, cy - dr, cx + dr, cy + dr], fill=(125, 240, 226, 255))

    return img


big = make_icon(S)
big_256 = big.resize((256, 256), Image.LANCZOS)
big_256.save(os.path.join(OUT, "icon.png"))
# ICO with multiple sizes
big.resize((256, 256), Image.LANCZOS).save(
    os.path.join(OUT, "icon.ico"),
    format="ICO",
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)

# Tray icon: same artwork as the app icon so the tray badge stays visually consistent.
big.resize((32, 32), Image.LANCZOS).save(os.path.join(OUT, "tray.png"))
big.resize((32, 32), Image.LANCZOS).save(os.path.join(OUT, "tray@1x.png"))
big.resize((64, 64), Image.LANCZOS).save(os.path.join(OUT, "tray@2x.png"))

print("icons written to", OUT)
for f in sorted(os.listdir(OUT)):
    print(" ", f, os.path.getsize(os.path.join(OUT, f)))
