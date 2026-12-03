from PIL import Image, ImageDraw
import sys
out = sys.argv[1]
S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([16, 16, S-16, S-16], radius=110, fill=(24, 24, 28, 255))
# 5 lines: past dim, current bright coral, next medium
bars = [(0.46, (255,255,255,70)), (0.60, (255,255,255,120)), (0.80, (255,92,92,255)), (0.64, (255,255,255,175)), (0.50, (255,255,255,110))]
h = 34; gap = 30
total = len(bars)*h + (len(bars)-1)*gap
y = (S - total)//2
for i,(w,c) in enumerate(bars):
    hh = h + (16 if i == 2 else 0)
    ww = int((S-120)*w)
    x0 = (S-ww)//2
    yy = y - (8 if i == 2 else 0)
    d.rounded_rectangle([x0, yy, x0+ww, yy+hh], radius=hh//2, fill=c)
    y += h + gap
for n in (16, 32, 48, 128):
    img.resize((n, n), Image.LANCZOS).save(f"{out}/icon{n}.png")
print("ok")
