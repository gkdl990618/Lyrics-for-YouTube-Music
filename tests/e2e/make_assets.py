"""E2E 테스트용 자료 만들기: 자체 서명 인증서, 가짜 앨범커버, 무음 오디오.
필요: openssl, ffmpeg, Pillow (pip install pillow)
"""
import os, subprocess
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)

# 1) 가짜 서버용 인증서 (테스트에서만 사용, 저장소에는 올리지 않음)
hosts = ["music.youtube.com", "lrclib.net", "lh3.googleusercontent.com", "i.ytimg.com", "generativelanguage.googleapis.com", "api.github.com", "github.com", "scholar.google.com", "aistudio.google.com"]
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem",
                "-days", "30", "-subj", "/CN=test", "-addext", "subjectAltName=" + ",".join("DNS:" + h for h in hosts)],
               check=True, capture_output=True)

# 2) 앨범커버: 어두운 커버 / 밝은 커버 / 유튜브 4:3 썸네일(위아래 검은 띠)
im = Image.new("RGB", (544, 544), (20, 26, 70)); d = ImageDraw.Draw(im)
d.ellipse([230, 180, 600, 560], fill=(170, 40, 120)); im = im.filter(ImageFilter.GaussianBlur(40))
ImageDraw.Draw(im).rectangle([40, 440, 260, 470], fill=(235, 235, 245)); im.save("cover_dark.png")
im = Image.new("RGB", (544, 544), (248, 242, 228)); d = ImageDraw.Draw(im)
d.ellipse([120, 90, 430, 400], fill=(255, 205, 40)); d.rectangle([60, 460, 300, 486], fill=(40, 40, 40)); im.save("cover_bright.png")
im = Image.new("RGB", (480, 360), (0, 0, 0)); d = ImageDraw.Draw(im)
d.rectangle([0, 45, 480, 315], fill=(20, 120, 125)); d.ellipse([180, 90, 300, 270], fill=(240, 130, 40)); im.save("thumb_4x3.png")

# 3) 무음 오디오 (60초 = 한 곡, 300초 = 연속 재생 재현용)
for name, sec in (("silence.webm", 60), ("silence_long.webm", 300)):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", str(sec),
                    "-c:a", "libopus", "-b:a", "16k", name], check=True)
# 4) 노래방 모드용: 합성 원곡(스테레오) → webm, 가짜 마이크 소리(wav 그대로 크롬에 넣음)
subprocess.run(["node", os.path.join(HERE, "make_karaoke_audio.js")], check=True)
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", "karaoke_song.wav", "-c:a", "libopus", "-b:a", "192k", "karaoke.webm"], check=True)
print("테스트 자료 준비 완료:", HERE)
