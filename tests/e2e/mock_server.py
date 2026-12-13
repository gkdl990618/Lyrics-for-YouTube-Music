"""Mock server: music.youtube.com (가짜 플레이어 페이지) + lrclib.net (가짜 가사 API), 443 포트 HTTPS."""
import json, ssl, sys, os
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))

def lrc(lines):
    return "\n".join(f"[{int(t//60):02d}:{t%60:05.2f}]{s}" for t, s in lines)

SONG_A = [(5, "A-1 첫 번째 줄입니다"), (9.5, "A-2 두 번째 줄"), (14, "A-3 세 번째 줄은 조금 길게 써서 화면 폭을 확인합니다"),
          (18, ""), (22, "A-5 간주 뒤 다섯 번째 줄"), (26, "A-6 여섯 번째"), (30, "A-7 일곱 번째"), (34, "A-8 여덟 번째"),
          (38, "A-9 아홉 번째"), (42, "A-10 마지막 줄")]
SONG_B = [(3, "B-1 두 번째 곡 첫 줄"), (7, "B-2 둘째 줄"), (11, "B-3 셋째 줄"), (15, "B-4 넷째 줄")]
DOM_ONLY = [(3, "DOM 제목으로 찾은 가사")]

DB = [
    dict(id=101, trackName="테스트 곡", artistName="테스트 가수", albumName="테스트 앨범", duration=60, instrumental=False, syncedLyrics=lrc(SONG_A), plainLyrics="x"),
    dict(id=102, trackName="두 번째 곡", artistName="테스트 가수", albumName="테스트 앨범", duration=60, instrumental=False, syncedLyrics=lrc(SONG_B), plainLyrics="x"),
    dict(id=104, trackName="세 번째", artistName="테스트 가수", albumName="", duration=60, instrumental=False, syncedLyrics=lrc([(3, "C-1 세 번째 곡 가사")]), plainLyrics="x"),
    dict(id=105, trackName="언제나", artistName="김원준", albumName="K", duration=60, instrumental=False, syncedLyrics=lrc([(2, "김원준 가사 첫 줄"), (6, "김원준 둘째 줄")]), plainLyrics="김원준 가사"),
    dict(id=106, trackName="언제나", artistName="Huh Gak", albumName="H", duration=60, instrumental=False, syncedLyrics=None, plainLyrics="허각 가사 첫 줄\n허각 가사 둘째 줄\n허각 가사 셋째 줄"),
    # 노래방 모드 테스트 곡 (노래 구간: 1-5, 6-10, 11-15, 16-20, 21-25, 26-29.5초)
    dict(id=110, trackName="노래방 테스트", artistName="K 가수", albumName="", duration=30, instrumental=False, syncedLyrics=lrc([(1, "KARA-1 첫 소절"), (5, ""), (6, "KARA-2 둘째 소절"), (10, ""), (11, "KARA-3 셋째 소절"), (15, ""), (16, "KARA-4 넷째 소절"), (20, ""), (21, "KARA-5 다섯째 소절"), (25, ""), (26, "KARA-6 마지막 소절")]), plainLyrics="x"),
    # 한글 제목 곡의 영어 번역본 (YouTube Music에는 한글 가사 글만 있음)
    dict(id=107, trackName="바라보기", artistName="KO 가수", albumName="", duration=60, instrumental=False, syncedLyrics=lrc([(2, "EN-1 I keep looking at you"), (5, "EN-2 even far away"), (9, "EN-3 I am here")]), plainLyrics="EN"),
    # 영어 제목 + 영어 번역 싱크 (YouTube Music 한글 글과 줄 수가 같음 → 시각만 빌림)
    dict(id=108, trackName="Look At You", artistName="KO 가수", albumName="", duration=60, instrumental=False, syncedLyrics=lrc([(2.2, "Looking at you"), (5.4, "Even far away"), (7, ""), (9.6, "I am here")]), plainLyrics="EN"),
    # YouTube Music 글과 같은 가사의 싱크 (문장부호만 다름 → 그대로 사용)
    dict(id=109, trackName="같은 가사", artistName="KO 가수", albumName="", duration=60, instrumental=False, syncedLyrics=lrc([(2, "SAME-1 같은 가사 첫 줄!"), (5, "SAME-2 같은 가사 둘째 줄,"), (9, "SAME-3 같은 가사 셋째 줄")]), plainLyrics="x"),
    dict(id=103, trackName="DOM 제목", artistName="DOM 가수", albumName="", duration=60, instrumental=False, syncedLyrics=lrc(DOM_ONLY), plainLyrics="x"),
]
n = lambda s: (s or "").lower().replace(" ", "")
API_LOG = []
GEM_LOG = []
UPD_LOG = []
OPEN_LOG = []
GEM_LRC = {
  "v4": "```\n[00:02.00]AI-1 인공지능이 만든 첫 줄\n[00:06.50]AI-2 둘째 줄\n00:11.2 AI-3 괄호 없는 형식\n[00:15.00]\n[00:18.00]AI-5 다섯째 줄\n```",
  "v1": "[00:03.00]AI-V1 다시 만든 가사\n[00:08.00]AI-V1 둘째 줄",
  "late": "[00:02.00]LATE-AI english guess one\n[00:05.00]LATE-AI english guess two",
}
ART_LOG = []

PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Mock YouTube Music</title>
<style>body{margin:0;background:linear-gradient(135deg,#3a1c71,#d76d77,#ffaf7b);height:100vh;font-family:sans-serif}
ytmusic-player-bar{position:fixed;left:0;right:0;bottom:0;height:72px;background:#212121;color:#fff;display:flex;align-items:center;gap:16px;padding:0 24px}
.byline{color:#aaa}</style></head><body>
<h2 style="color:#fff;padding:24px;margin:0">Mock YouTube Music page</h2>
<video class="html5-main-video" style="display:none"></video>
<ytmusic-app></ytmusic-app><ytmusic-player-bar><button class="previous-button ytmusic-player-bar">prev</button><button id="play-pause-button">pp</button><button class="next-button ytmusic-player-bar">next</button><span class="title">DOM 제목</span><span class="byline">DOM 가수 • DOM 앨범 • 2026</span></ytmusic-player-bar><div id="movie_player"></div><div id="queue"></div>
<script>
window.setSong = function(title, artist, album, art){
  const artwork = art ? [{src: art.replace('SIZE','w120-h120'), sizes:'120x120'}, {src: art.replace('SIZE','w544-h544'), sizes:'544x544'}] : [];
  navigator.mediaSession.metadata = new MediaMetadata({title, artist, album, artwork}); };
window.ART = {dark:'https://lh3.googleusercontent.com/dark=SIZE-l90-rj', bright:'https://lh3.googleusercontent.com/bright=SIZE-l90-rj', thumb:'https://i.ytimg.com/vi/test/sddefault.jpg?SIZE'};
setSong('테스트 곡', '테스트 가수', '테스트 앨범', ART.dark);
// ---- YouTube Music 내부 기능 흉내 (Pear Desktop이 쓰는 것과 같은 이름) ----
const Q = [
  {t:'테스트 곡', a:'테스트 가수', al:'테스트 앨범', art:ART.dark, len:'1:00', id:'v1'},
  {t:'두 번째 곡', a:'테스트 가수', al:'테스트 앨범', art:ART.bright, len:'1:00', id:'v2'},
  {t:'DOM 제목', a:'DOM 가수', al:'', art:ART.thumb, len:'1:00', id:'v3'},
  {t:'없는 노래', a:'없는 가수', al:'', art:'', len:'3:21', id:'v4'},
  {t:'다섯 번째 노래 제목이 아주 길어서 줄임표가 붙는지 확인하는 곡', a:'가수 다섯', al:'', art:ART.bright, len:'4:05', id:'v5'},
  {t:'여섯 번째', a:'가수 여섯', al:'', art:ART.dark, len:'2:48', id:'v6'},
  {t:'일곱 번째', a:'가수 일곱', al:'', art:'', len:'3:33', id:'v7'},
  {t:'여덟 번째', a:'가수 여덟', al:'', art:ART.dark, len:'5:10', id:'v8'},
];
window.__mock = { sel: 0, repeat: 'NONE', volume: 70, muted: false, calls: [], base: 0, songDur: 0 };
const M = window.__mock, video = document.querySelector('video'), bar = document.querySelector('ytmusic-player-bar');
function playIndex(i) {
  M.sel = i; M.base = 0; const q = Q[i]; setSong(q.t, q.a, q.al, q.art);
  history.replaceState(null, '', '/watch?v=' + q.id);
  const s = video.src; video.src = ''; video.src = s;
}
const runs = (t) => ({ runs: [{ text: t }] });
function items() {
  return Q.map((q, i) => {
    const r = { title: runs(q.t), shortBylineText: runs(q.a), lengthText: runs(q.len), selected: i === M.sel, videoId: q.id,
      thumbnail: { thumbnails: q.art ? [{ url: q.art.replace('SIZE', 'w60-h60'), width: 60, height: 60 }, { url: q.art.replace('SIZE', 'w120-h120'), width: 120, height: 120 }] : [] } };
    return i === 2 ? { playlistPanelVideoWrapperRenderer: { primaryRenderer: { playlistPanelVideoRenderer: r } } } : { playlistPanelVideoRenderer: r };
  });
}
bar.getState = () => ({ queue: { repeatMode: M.repeat, items: items(), selectedItemIndex: M.sel } });
bar.onRepeatButtonClick = () => { M.calls.push('repeat'); M.repeat = { NONE: 'ALL', ALL: 'ONE', ONE: 'NONE' }[M.repeat]; };
bar.updateVolume = (v) => { M.calls.push('vol' + v); M.volume = v; video.volume = v / 100; };
bar.onVolumeClick = () => { M.calls.push('mute'); M.muted = !M.muted; video.muted = M.muted; };
const mp = document.getElementById('movie_player');
mp.getVolume = () => M.volume; mp.isMuted = () => M.muted;
mp.getPlayerState = () => (video.paused ? 2 : 1);
mp.seekTo = (t) => { M.calls.push('seek' + Math.round(t)); video.currentTime = M.base + t; };
// YouTube Music 플레이어처럼 "곡 기준" 시간·길이를 돌려줌 (연속 재생 시 <video> 시간은 계속 누적)
mp.getCurrentTime = () => Math.max(0, video.currentTime - M.base);
mp.getDuration = () => M.songDur || video.duration;
window.useKaraoke = () => fetch('/karaoke.webm').then(r => r.blob()).then(b => { video.src = URL.createObjectURL(b); M.base = 0; M.songDur = 30; return video.play(); });
window.useSilence = () => fetch('/silence.webm').then(r => r.blob()).then(b => { video.src = URL.createObjectURL(b); M.base = 0; M.songDur = 0; });
window.useLong = () => fetch('/silence_long.webm').then(r => r.blob()).then(b => { video.src = URL.createObjectURL(b); M.base = 0; M.songDur = 60; });
window.gapless = (i) => { M.base = video.currentTime; M.sel = i; const q = Q[i]; setSong(q.t, q.a, q.al, q.art); history.replaceState(null, '', '/watch?v=' + q.id); };
mp.getVideoData = () => ({ video_id: Q[M.sel].id }); mp.playVideo = () => video.play(); mp.pauseVideo = () => video.pause();
const qe = document.getElementById('queue');
qe.queue = { getItems: items };
// YouTube Music 자체 가사 흉내: /next → 가사 탭 browseId → /browse
const YTM_LYRICS = {
  'ytm-timed': { timed: [[2000, 'YT-1 유튜브 뮤직 싱크 첫 줄'], [5000, 'YT-2 둘째 줄'], [9000, 'YT-3 셋째 줄']] },
  'ytm-plain': { plain: '평문 첫 줄\\n평문 둘째 줄\\n\\n평문 셋째 줄' },
  'ytm-mobile': { plain: '모바일 전용 싱크가 있는 곡의 평문' },
  'ko-look': { plain: '바라 첫 줄 너를 본다\\n바라 둘째 줄 멀리 있어도\\n바라 셋째 줄 여기 있어' },
  'ko-en': { plain: '바라 첫 줄 너를 본다\\n바라 둘째 줄 멀리 있어도\\n바라 셋째 줄 여기 있어' },
  'ko-same': { plain: 'SAME-1 같은 가사 첫 줄\\nSAME-2 같은 가사 둘째 줄\\nSAME-3 같은 가사 셋째 줄' },
};
// 나중에 YouTube Music 가사가 생긴 곡 (테스트가 새로고침 전 localStorage로 켬)
if (localStorage.getItem('ytm5late')) YTM_LYRICS['late'] = { timed: [[2000, 'LATE-YT 유튜브 뮤직 첫 줄'], [5000, 'LATE-YT 둘째 줄'], [9000, 'LATE-YT 셋째 줄']] };
document.querySelector('ytmusic-app').networkManager = { fetch: async (path, body) => {
  M.calls.push('nm:' + path.split('?')[0] + ':' + (body.videoId || body.browseId));
  await new Promise(r => setTimeout(r, 120));
  if (path.startsWith('/next')) {
    if (!YTM_LYRICS[body.videoId]) return { contents: { singleColumnMusicWatchNextResultsRenderer: { tabbedRenderer: { watchNextTabbedResultsRenderer: { tabs: [] } } } } };
    return { contents: { singleColumnMusicWatchNextResultsRenderer: { tabbedRenderer: { watchNextTabbedResultsRenderer: { tabs: [
      { tabRenderer: { title: 'Up next' } },
      { tabRenderer: { endpoint: { browseEndpoint: { browseId: 'MPLY' + body.videoId, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_TRACK_LYRICS' } } } } } } ] } } } } };
  }
  const L = YTM_LYRICS[body.browseId.slice(4)];
  if (L && L.timed) return { contents: { elementRenderer: { newElement: { type: { componentType: { model: { timedLyricsModel: { lyricsData: { timedLyricsData:
    L.timed.map(([ms, t]) => ({ lyricLine: t, cueRange: { startTimeMilliseconds: String(ms), endTimeMilliseconds: String(ms + 2500) } })) } } } } } } } } };
  if (L && L.plain) return { contents: { sectionListRenderer: { contents: [{ musicDescriptionShelfRenderer: { description: { runs: [{ text: L.plain }] }, footer: { runs: [{ text: 'Source: LyricFind' }] } } }] } } };
  return { contents: { messageRenderer: { text: { runs: [{ text: 'Lyrics not available' }] } } } };
} };
window.playVid = (id, t, a, al, art) => { M.base = 0; history.replaceState(null, '', '/watch?v=' + id); setSong(t, a, al, art); const s = video.src; video.src = ''; video.src = s; };
qe.dispatch = (a) => { M.calls.push(a.type + ':' + a.payload); if (a.type === 'SET_INDEX') playIndex(a.payload); };
document.querySelector('.previous-button').onclick = () => { M.calls.push('prev'); playIndex(Math.max(0, M.sel - 1)); };
document.querySelector('.next-button').onclick = () => { M.calls.push('next'); playIndex((M.sel + 1) % Q.length); };
fetch('/silence.webm').then(r=>r.blob()).then(b=>{ const v=document.querySelector('video'); v.src=URL.createObjectURL(b); });
</script></body></html>"""

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body, ctype):
        b = body if isinstance(body, bytes) else body.encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(b)))
        self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        u = urlparse(self.path); p = {k: v[0] for k, v in parse_qs(u.query).items()}
        if host == "lrclib.net":
            API_LOG.append(dict(path=u.path, params=p, client=self.headers.get("Lrclib-Client")))
            if u.path == "/api/get":
                r = next((r for r in DB if n(r["trackName"]) == n(p.get("track_name")) and n(r["artistName"]) == n(p.get("artist_name"))
                          and abs(r["duration"] - float(p.get("duration", 0))) <= 2), None)
                return self.send(200, json.dumps(r), "application/json") if r else self.send(404, "{}", "application/json")
            if u.path == "/api/search":
                q = n(p.get("q")); t = n(p.get("track_name")); a = n(p.get("artist_name"))
                res = [r for r in DB if (q and n(r["trackName"]) in q) or (t and t in n(r["trackName"]) and (not a or a in n(r["artistName"])))]
                return self.send(200, json.dumps(res), "application/json")
            if u.path == "/_log":
                return self.send(200, json.dumps(API_LOG), "application/json")
            if u.path == "/_mobilelog":
                return self.send(200, json.dumps(MOBILE_LOG), "application/json")
            if u.path == "/_gemlog":
                return self.send(200, json.dumps(GEM_LOG), "application/json")
            if u.path == "/_openlog":
                return self.send(200, json.dumps(OPEN_LOG), "application/json")
            if u.path == "/_artlog":
                return self.send(200, json.dumps(ART_LOG), "application/json")
            return self.send(404, "{}", "application/json")
        if host == "generativelanguage.googleapis.com" and u.path == "/v1beta/models":  # 연결 테스트 1단계 (키 확인)
            GEM_LOG.append(dict(model="(list)", uri=None, key=self.headers.get("x-goog-api-key"), low=False, level=None, stream=False, align=False, list=True))
            if self.headers.get("x-goog-api-key") != "TESTKEY":
                return self.send(400, json.dumps({"error": {"message": "API key not valid. Please pass a valid API key."}}), "application/json")
            return self.send(200, json.dumps({"models": [{"name": "models/gemini-flash-latest"}]}), "application/json")
        if host == "api.github.com":  # 업데이트 확인
            UPD_LOG.append(u.path)
            if u.path == "/repos/gkdl990618/Lyrics-for-YouTube-Music/releases/latest":
                return self.send(200, json.dumps({"tag_name": "v9.9.9", "html_url": "https://github.com/gkdl990618/Lyrics-for-YouTube-Music/releases/tag/v9.9.9",
                    "assets": [{"name": "lyrics-for-youtube-music-v9.9.9.zip", "browser_download_url": "https://github.com/gkdl990618/Lyrics-for-YouTube-Music/releases/download/v9.9.9/lyrics-for-youtube-music-v9.9.9.zip"}]}), "application/json")
            return self.send(404, "{}", "application/json")
        if host in ("github.com", "scholar.google.com", "aistudio.google.com"):  # 패널에서 여는 페이지 (열린 주소만 확인)
            OPEN_LOG.append(host + self.path)
            return self.send(200, "<html><body>opened</body></html>", "text/html; charset=utf-8")
        if host == "lh3.googleusercontent.com" or host == "i.ytimg.com":
            ART_LOG.append(self.path)
            name = "cover_dark.png" if "dark" in u.path else "cover_bright.png" if "bright" in u.path else "thumb_4x3.png"
            return self.send(200, open(os.path.join(HERE, name), "rb").read(), "image/png")
        if u.path == "/karaoke.webm":
            return self.send(200, open(os.path.join(HERE, "karaoke.webm"), "rb").read(), "audio/webm")
        if u.path == "/silence_long.webm":
            return self.send(200, open(os.path.join(HERE, "silence_long.webm"), "rb").read(), "audio/webm")
        if u.path == "/silence.webm":
            return self.send(200, open(os.path.join(HERE, "silence.webm"), "rb").read(), "audio/webm")
        return self.send(200, PAGE, "text/html; charset=utf-8")

MOBILE_LOG = []
def gem_post(self):
    import time, re
    u = urlparse(self.path)
    host = (self.headers.get("Host") or "").split(":")[0]
    if host == "music.youtube.com" and u.path == "/youtubei/v1/browse":
        n_ = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n_) or b"{}")
        MOBILE_LOG.append(dict(browseId=body.get("browseId"), client=body.get("context", {}).get("client", {}).get("clientName")))
        if body.get("browseId") == "MPLYytm-mobile":
            lines = [{"lyricLine": t, "cueRange": {"startTimeMilliseconds": str(ms), "endTimeMilliseconds": str(ms + 2000)}} for ms, t in [(1500, "MB-1 모바일 싱크 첫 줄"), (4500, "MB-2 둘째 줄"), (8000, "MB-3 셋째 줄")]]
            return self.send(200, json.dumps({"contents": {"elementRenderer": {"newElement": {"type": {"componentType": {"model": {"timedLyricsModel": {"lyricsData": {"timedLyricsData": lines}}}}}}}}}), "application/json")
        return self.send(200, json.dumps({"contents": {}}), "application/json")
    n_ = int(self.headers.get("Content-Length") or 0)
    body = json.loads(self.rfile.read(n_) or b"{}")
    m = re.match(r"/v1beta/models/([^:]+):(generateContent|streamGenerateContent)", u.path)
    if not m:
        return self.send(404, '{"error":{"message":"not found"}}', "application/json")
    parts = body.get("contents", [{}])[0].get("parts", [])
    uri = next((p["file_data"]["file_uri"] for p in parts if "file_data" in p), None)
    prompt = "".join(p.get("text", "") for p in parts)
    stream = m.group(2) == "streamGenerateContent"
    align = "Lyrics, in order" in prompt
    GEM_LOG.append(dict(model=m.group(1), uri=uri, key=self.headers.get("x-goog-api-key"), low=bool(body.get("generationConfig", {}).get("mediaResolution")), level=(body.get("generationConfig", {}).get("thinkingConfig") or {}).get("thinkingLevel"), stream=stream, align=align))
    if self.headers.get("x-goog-api-key") != "TESTKEY":
        return self.send(400, json.dumps({"error": {"code": 400, "message": "API key not valid. Please pass a valid API key."}}), "application/json")
    if not uri:
        return self.send(200, json.dumps({"candidates": [{"content": {"parts": [{"text": "OK"}]}}]}), "application/json")
    vid = uri.split("v=")[-1]
    if align:
        known = re.findall(r"^(\d+)\. (.*)$", prompt, re.M)
        text = "".join(f"[00:{2 + 3 * i:02d}.50]{t}\n" for i, (_, t) in enumerate(known))
    else:
        text = GEM_LRC.get(vid, "INSTRUMENTAL")
    if not stream:
        time.sleep(1.5)
        return self.send(200, json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}), "application/json")
    # SSE: 한 줄씩 0.6초 간격으로 보냄
    self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
    time.sleep(0.5)
    for chunk in text.splitlines(keepends=True) or [text]:
        ev = {"candidates": [{"content": {"parts": [{"text": chunk}]}}]}
        self.wfile.write(("data: " + json.dumps(ev, ensure_ascii=False) + "\r\n\r\n").encode()); self.wfile.flush()
        time.sleep(0.6)
    self.close_connection = True
H.do_POST = gem_post

if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", 443), H)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(os.path.join(HERE, "cert.pem"), os.path.join(HERE, "key.pem"))
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print("ready", flush=True); srv.serve_forever()
