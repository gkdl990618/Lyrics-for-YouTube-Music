"""E2E v1.1: 실제 확장 프로그램을 Chrome(가상 모니터)에 로드하고 가짜 YouTube Music 페이지에서 동작 확인."""
import json, os, shutil, sys, time, tempfile
from playwright.sync_api import sync_playwright

EXT = sys.argv[1]
SHOTS = sys.argv[2]
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("  ✓ " if cond else "  ✗ ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)

SLOTS_JS = "(d) => [...d.querySelectorAll('#ytm5-root .ytm5-line')].map(e => e.textContent)"
def slots(page):
    return page.evaluate(f"({SLOTS_JS})(document)")
def seek(page, t):
    page.evaluate("t => { document.querySelector('video').currentTime = t; }", t)
    page.wait_for_timeout(300)
def wait_lyrics(page, prefix, timeout=8000):
    page.wait_for_function(f"() => [...document.querySelectorAll('#ytm5-root .ytm5-line')].some(e => e.textContent.startsWith({json.dumps(prefix)}))", timeout=timeout)

# 배경 그라데이션의 모든 색과 현재 글자색 사이 최소 대비 (WCAG)
CONTRAST_JS = """(doc) => {
  const r = doc.querySelector('#ytm5-root'); const w = doc.defaultView;
  const bg = r.style.getPropertyValue('--ytm5-bg');
  const stops = (bg.match(/#[0-9a-f]{6}/gi) || []).map(h => [1,3,5].map(i => parseInt(h.slice(i,i+2),16)));
  const fg = w.getComputedStyle(r.querySelector('.ytm5-cur')).color.match(/\\d+/g).slice(0,3).map(Number);
  const L = c => { const f = v => { v/=255; return v <= 0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
  const cr = (a,b) => (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
  return { fgMode: r.dataset.fg, fg, stops: bg.match(/#[0-9a-f]{6}/gi), min: stops.length ? Math.min(...stops.map(s => cr(L(s), L(fg)))) : null };
}"""

LAYOUT_JS = """(d) => { const w = d.defaultView, r = d.querySelector('#ytm5-root'), rb = r.getBoundingClientRect();
  const tb = r.querySelector('.ytm5-top').getBoundingClientRect();
  const vis = (sel) => { const e = r.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return w.getComputedStyle(e).display !== 'none' && b.width > 0 && b.height > 0 ? b : null; };
  const inside = (b, box) => !!b && b.left >= box.left - 1 && b.right <= box.right + 1 && b.top >= box.top - 1 && b.bottom <= box.bottom + 1;
  const win = { left: 0, top: 0, right: w.innerWidth, bottom: w.innerHeight };
  const btns = ['[data-act=prev]', '[data-act=play]', '[data-act=next]'].map(vis);
  const cur = vis('.ytm5-cur');
  return { W: w.innerWidth, H: w.innerHeight, rootIn: inside(rb, win), btnsOk: btns.every((b) => inside(b, rb) && inside(b, win)),
           curOk: inside(cur, tb) && inside(cur, win) && cur.height >= 10, noHOver: r.scrollWidth <= r.clientWidth + 1,
           level: [...r.classList].filter((c) => /ytm5-[fw]\\d/.test(c)).join(' ') }; }"""

udd = tempfile.mkdtemp()
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        udd, executable_path=os.environ.get("CHROME_PATH", "/usr/bin/google-chrome"), headless=False, no_viewport=True,
        args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
              "--host-resolver-rules=MAP music.youtube.com 127.0.0.1, MAP lrclib.net 127.0.0.1, MAP lh3.googleusercontent.com 127.0.0.1, MAP i.ytimg.com 127.0.0.1, MAP generativelanguage.googleapis.com 127.0.0.1",
              "--ignore-certificate-errors", "--no-proxy-server", "--autoplay-policy=no-user-gesture-required", "--lang=ko-KR"])
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("https://music.youtube.com/watch?v=test")

    print("[로드/검색]")
    page.wait_for_selector("#ytm5-root", state="attached", timeout=15000)
    page.wait_for_function("() => document.querySelector('video') && document.querySelector('video').duration > 0", timeout=10000)
    page.wait_for_function("() => [...document.querySelectorAll('#ytm5-root .ytm5-line')].some(e => e.textContent.includes('A-') || e.textContent === '♪')", timeout=15000)
    check("확장 프로그램이 패널을 삽입함", page.is_visible("#ytm5-root"))
    check("mediaSession 정보로 곡을 인식", "테스트 곡" in page.text_content("#ytm5-root .ytm5-track"))

    print("[앨범커버 · 배경색 (어두운 커버)]")
    page.wait_for_function("() => document.querySelector('#ytm5-root').style.getPropertyValue('--ytm5-bg').includes('gradient')", timeout=8000)
    src = page.get_attribute("#ytm5-root .ytm5-art img", "src")
    check("왼쪽에 앨범커버 표시 (가장 큰 544px 이미지 사용)", "w544-h544" in src and page.evaluate("document.querySelector('#ytm5-root .ytm5-art img').naturalWidth") == 544, src)
    c = page.evaluate(f"({CONTRAST_JS})(document)")
    check("어두운 커버 → 흰 글씨", c["fgMode"] == "light" and c["fg"] == [255, 255, 255], c)
    check(f"배경 그라데이션 {len(c['stops'] or [])}색, 흰 글씨 최소 대비 {c['min']:.2f}:1 (≥4.5)", c["min"] and c["min"] >= 4.5, c)
    seek(page, 23)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/1_dark_cover.png")

    print("[2+1+2 표시]")
    seek(page, 0)
    check("전주(0초): ♪ + 다음 2줄", slots(page) == ["", "", "♪", "A-1 첫 번째 줄입니다", "A-2 두 번째 줄"], slots(page))
    seek(page, 23)
    s = slots(page)
    check("23초: 지난2 · 현재1 · 다음2", s == ["A-3 세 번째 줄은 조금 길게 써서 화면 폭을 확인합니다", "♪", "A-5 간주 뒤 다섯 번째 줄", "A-6 여섯 번째", "A-7 일곱 번째"], s)
    seek(page, 50)
    check("마지막 이후: 다음 줄 비움", slots(page) == ["A-8 여덟 번째", "A-9 아홉 번째", "A-10 마지막 줄", "", ""], slots(page))

    print("[재생 중 자동 진행]")
    seek(page, 8.6)
    page.evaluate("document.querySelector('video').play()")
    page.wait_for_timeout(1500)
    check("재생하면 9.5초에 다음 줄로 넘어감", slots(page)[2] == "A-2 두 번째 줄", slots(page))
    page.evaluate("document.querySelector('video').pause()")

    print("[싱크 보정 · 클릭 이동]")
    seek(page, 21.8)
    before = slots(page)[2]
    page.hover("#ytm5-root")
    page.click("#ytm5-root button[data-act=early]")
    page.wait_for_timeout(300)
    check("빠르게 +0.5초 → 22초 줄이 먼저 표시", before == "♪" and slots(page)[2].startswith("A-5"), (before, slots(page)[2]))
    page.keyboard.press("Alt+BracketLeft"); page.wait_for_timeout(200)
    check("Alt+[ 로 되돌림", page.text_content("#ytm5-root .ytm5-offset") == "싱크 0.0초")
    page.click("#ytm5-root button[data-act=early]", modifiers=["Shift"]); page.wait_for_timeout(150)
    page.click("#ytm5-root button[data-act=early]"); page.wait_for_timeout(200)
    check("Shift+클릭 0.1초 + 클릭 0.5초 = 0.6초", "0.6초 빠르게" in page.text_content("#ytm5-root .ytm5-offset"))
    page.click("#ytm5-root .ytm5-n2"); page.wait_for_timeout(300)
    vt = page.evaluate("document.querySelector('video').currentTime")
    check("다음다음 줄(30초) 클릭 → 29.4초로 이동", 29.3 < vt < 29.6, vt)

    print("[숨기기 · 드래그]")
    page.click("#ytm5-root button[data-act=hide]"); page.wait_for_timeout(200)
    check("✕ → 숨김 + '♪ 가사' 버튼", not page.is_visible("#ytm5-root") and page.is_visible(".ytm5-reopen"))
    page.click(".ytm5-reopen"); page.wait_for_timeout(200)
    check("'♪ 가사' → 다시 표시", page.is_visible("#ytm5-root"))
    box = page.locator("#ytm5-root .ytm5-header").bounding_box()
    page.mouse.move(box["x"] + 60, box["y"] + 8)
    page.mouse.down(); page.mouse.move(box["x"] - 100, box["y"] - 300, steps=8); page.mouse.up()
    page.wait_for_timeout(200)
    nb = page.locator("#ytm5-root").bounding_box()
    check("헤더 드래그로 이동", nb["y"] < box["y"] - 200, nb)

    print("[곡 변경 → 밝은 커버]")
    page.evaluate("setSong('두 번째 곡', '테스트 가수', '테스트 앨범', ART.bright)")
    wait_lyrics(page, "B-")
    page.wait_for_function("() => document.querySelector('#ytm5-root').dataset.fg === 'dark'", timeout=8000)
    seek(page, 8)
    check("새 가사로 교체", slots(page) == ["", "B-1 두 번째 곡 첫 줄", "B-2 둘째 줄", "B-3 셋째 줄", "B-4 넷째 줄"], slots(page))
    c = page.evaluate(f"({CONTRAST_JS})(document)")
    check("밝은 커버 → 검은 글씨(#111)", c["fgMode"] == "dark" and c["fg"] == [17, 17, 17], c)
    check(f"검은 글씨 최소 대비 {c['min']:.2f}:1 (≥4.5)", c["min"] and c["min"] >= 4.5, c)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/2_bright_cover.png")

    print("[동영상 썸네일 (4:3, 검은 띠)]")
    page.evaluate("() => { setSong('DOM 제목', 'DOM 가수', '', ART.thumb); const v = document.querySelector('video'); const s = v.src; v.src = ''; v.src = s; }")
    wait_lyrics(page, "DOM 제목으로")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-art').classList.contains('ytm5-letterbox')", timeout=5000)
    page.wait_for_timeout(600)
    c = page.evaluate(f"({CONTRAST_JS})(document)")
    blackish = [h for h in (c["stops"] or []) if max(int(h[i:i+2], 16) for i in (1, 3, 5)) < 25]
    check("검은 띠 확대로 가림 + 배경색 계산에서 검은 띠 제외", not blackish, c["stops"])
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/3_video_thumb.png")

    print("[커버 없음 / 가사 없음]")
    page.evaluate("setSong('없는 노래', '없는 가수', '')")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-cur').textContent.includes('찾지 못했')", timeout=10000)
    check("커버 없으면 ♪ 자리표시 + 기본 배경", page.evaluate("document.querySelector('#ytm5-root .ytm5-art').classList.contains('ytm5-noart') && !document.querySelector('#ytm5-root').style.getPropertyValue('--ytm5-bg')"))


    print("[재생 컨트롤]")
    page.evaluate("playIndex(0)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('테스트 곡') && document.querySelector('#ytm5-root').dataset.fg === 'light'", timeout=8000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-volval').textContent === '70'", timeout=5000)
    tb = page.locator("#ytm5-root .ytm5-top").bounding_box(); cb = page.locator("#ytm5-root .ytm5-ctrl").bounding_box(); lb = page.locator("#ytm5-root .ytm5-list").bounding_box()
    check("가사 아래 컨트롤 바, 그 아래 재생목록", tb["y"] + tb["height"] <= cb["y"] + 1 and cb["y"] + cb["height"] <= lb["y"] + 1, (tb, cb, lb))
    PATH = "#ytm5-root [data-act=play] path"
    page.click("#ytm5-root [data-act=play]")
    page.wait_for_function("() => !document.querySelector('video').paused", timeout=3000)
    page.wait_for_timeout(150)
    check("▶ 누르면 재생 + 아이콘이 ❚❚로", page.get_attribute(PATH, "d").startswith("M6 19h4"))
    page.click("#ytm5-root [data-act=play]")
    page.wait_for_function("() => document.querySelector('video').paused", timeout=3000)
    page.wait_for_timeout(150)
    check("❚❚ 누르면 멈춤 + 아이콘이 ▶로", page.get_attribute(PATH, "d").startswith("M8 5v14"))
    page.click("#ytm5-root [data-act=next]")
    page.wait_for_function("() => __mock.sel === 1 && document.querySelector('#ytm5-root .ytm5-track').textContent.includes('두 번째 곡')", timeout=8000)
    wait_lyrics(page, "B-")
    page.wait_for_function("() => document.querySelectorAll('#ytm5-root .ytm5-qitem')[1].classList.contains('ytm5-sel')", timeout=3000)
    check("⏭ 다음 곡 → 곡·가사·재생목록 표시 모두 바뀜", True)
    page.click("#ytm5-root [data-act=prev]")
    page.wait_for_function("() => __mock.sel === 0 && document.querySelectorAll('#ytm5-root .ytm5-qitem')[0].classList.contains('ytm5-sel')", timeout=8000)
    check("⏮ 이전 곡", True)

    page.click("#ytm5-root [data-act=rep-one]"); page.wait_for_timeout(250)
    on = lambda a: page.evaluate(f"document.querySelector('#ytm5-root [data-act={a}]').classList.contains('ytm5-on')")
    check("한 곡 반복 켜기 → YouTube Music 반복 = ONE", page.evaluate("__mock.repeat") == "ONE" and on("rep-one") and not on("rep-all"))
    page.click("#ytm5-root [data-act=rep-all]"); page.wait_for_timeout(250)
    check("전체 반복 누르면 → ALL (한 곡 반복은 꺼짐)", page.evaluate("__mock.repeat") == "ALL" and on("rep-all") and not on("rep-one"))
    page.click("#ytm5-root [data-act=rep-all]"); page.wait_for_timeout(250)
    check("전체 반복 다시 누르면 → 반복 해제", page.evaluate("__mock.repeat") == "NONE" and not on("rep-all") and not on("rep-one"))
    page.evaluate("__mock.repeat = 'ONE'"); page.wait_for_timeout(700)
    check("YouTube Music 쪽에서 바꾼 반복 상태도 따라옴", on("rep-one"))
    page.evaluate("__mock.repeat = 'NONE'"); page.wait_for_timeout(600)

    vb = page.locator("#ytm5-root .ytm5-vol").bounding_box()
    page.mouse.click(vb["x"] + vb["width"] * 0.3, vb["y"] + vb["height"] / 2); page.wait_for_timeout(300)
    v1 = page.evaluate("__mock.volume")
    check(f"볼륨 슬라이더 클릭 → YouTube Music 볼륨 {v1}", 20 <= v1 <= 40 and page.text_content("#ytm5-root .ytm5-volval") == str(v1), v1)
    page.mouse.move(vb["x"] + vb["width"] / 2, vb["y"] + vb["height"] / 2)
    page.mouse.wheel(0, -100); page.wait_for_timeout(300)
    check("마우스 휠 위로 → 볼륨 +5", page.evaluate("__mock.volume") == v1 + 5, page.evaluate("__mock.volume"))
    page.click("#ytm5-root [data-act=mute]"); page.wait_for_timeout(700)
    check("🔇 음소거 → 슬라이더 0, 아이콘 변경", page.evaluate("__mock.muted") and page.input_value("#ytm5-root .ytm5-vol") == "0" and page.get_attribute("#ytm5-root [data-act=mute] path", "d").startswith("M16.5"))
    page.mouse.click(vb["x"] + vb["width"] * 0.6, vb["y"] + vb["height"] / 2); page.wait_for_timeout(700)
    check("음소거 중 볼륨을 올리면 음소거 해제", not page.evaluate("__mock.muted") and page.evaluate("__mock.volume") > 45, (page.evaluate("__mock.muted"), page.evaluate("__mock.volume")))

    print("[재생목록]")
    rows = page.evaluate("[...document.querySelectorAll('#ytm5-root .ytm5-qitem')].map(r => [r.querySelector('.ytm5-qtitle').textContent, r.querySelector('.ytm5-qartist').textContent, r.querySelector('.ytm5-qlen').textContent, !!r.querySelector('img')])")
    check(f"재생목록 {len(rows)}곡 표시 (제목·가수·길이·썸네일)", len(rows) == 8 and rows[0] == ["테스트 곡", "테스트 가수", "1:00", True] and rows[3][3] is False, rows[:4])
    check("묶음 형식(wrapper) 항목도 읽음", rows[2][0] == "DOM 제목", rows[2])
    trunc = page.evaluate("(() => { const t = document.querySelectorAll('#ytm5-root .ytm5-qtitle')[4]; const c = getComputedStyle(t); t.style.maxWidth = '120px'; const r = t.scrollWidth > t.clientWidth && c.textOverflow === 'ellipsis' && c.whiteSpace === 'nowrap'; t.style.maxWidth = ''; return r; })()")
    check("긴 제목은 … 처리", trunc)
    page.locator("#ytm5-root .ytm5-list").screenshot(path=f"{SHOTS}/list_only.png")
    hov = page.evaluate("[...document.querySelectorAll('#ytm5-root .ytm5-qitem')].map((r,i)=>[i, r.classList.contains('ytm5-sel'), r.matches(':hover')]).filter(x=>x[1]||x[2])")
    print("    (강조된 줄: [번호, 현재곡, 마우스 올림])", hov)
    page.mouse.move(2, 2); page.wait_for_timeout(200)
    check("재생목록에서 현재 곡 한 줄만 강조", page.evaluate("document.querySelectorAll('#ytm5-root .ytm5-qitem.ytm5-sel').length") == 1)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/6_controls_list.png")
    page.click("#ytm5-root .ytm5-qitem:nth-child(3)")
    page.wait_for_function("() => __mock.sel === 2 && document.querySelector('#ytm5-root .ytm5-track').textContent.includes('DOM 제목')", timeout=8000)
    wait_lyrics(page, "DOM 제목으로")
    check("재생목록에서 곡 클릭 → 그 곡 재생", page.evaluate("__mock.calls.includes('SET_INDEX:2')"))
    h_open = page.locator("#ytm5-root").bounding_box()["height"]
    page.click("#ytm5-root [data-act=list]"); page.wait_for_timeout(250)
    h_closed = page.locator("#ytm5-root").bounding_box()["height"]
    check(f"재생목록 접기 → 숨김 (패널 높이 {round(h_open)}→{round(h_closed)}px)", not page.is_visible("#ytm5-root .ytm5-list") and h_closed < h_open - 100)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/7_list_closed.png")
    page.click("#ytm5-root [data-act=list]"); page.wait_for_timeout(250)
    check("재생목록 펴기 → 다시 표시", page.is_visible("#ytm5-root .ytm5-list"))

    print("[재생바]")
    page.evaluate("playIndex(0)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('테스트 곡')", timeout=8000)
    wait_lyrics(page, "A-")
    check("재생바 전체 시간 표시 (1:00)", page.text_content("#ytm5-root .ytm5-time-r") == "1:00", page.text_content("#ytm5-root .ytm5-time-r"))
    bb = page.locator("#ytm5-root .ytm5-pbar").bounding_box()
    page.mouse.click(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2); page.wait_for_timeout(500)
    vt = page.evaluate("document.querySelector('video').currentTime")
    check(f"재생바 가운데 클릭 → 0:30으로 이동 (YouTube Music seekTo 사용, {vt:.1f}초)", 29 < vt < 31 and page.evaluate("__mock.calls.some(c => c.startsWith('seek'))") and page.text_content("#ytm5-root .ytm5-time") == "0:30", vt)
    check("이동한 위치의 가사로 바뀜 (30초 → A-7)", slots(page)[2].startswith("A-7"), slots(page))
    page.mouse.move(bb["x"] + bb["width"] * 0.2, bb["y"] + bb["height"] / 2); page.mouse.down()
    page.mouse.move(bb["x"] + bb["width"] * 0.75, bb["y"] + bb["height"] / 2, steps=6); page.wait_for_timeout(150)
    during = page.text_content("#ytm5-root .ytm5-time")
    page.mouse.up(); page.wait_for_timeout(500)
    vt = page.evaluate("document.querySelector('video').currentTime")
    check(f"끌어서 이동: 끄는 동안 시간 미리보기({during}), 놓으면 0:45로 이동 ({vt:.1f}초)", during == "0:45" and 44 < vt < 46.5, (during, vt))
    page.locator("#ytm5-root .ytm5-ctrlbox").screenshot(path=f"{SHOTS}/9_progress.png")

    print("[재생 컨트롤 접기/펴기]")
    h0 = page.locator("#ytm5-root").bounding_box()["height"]
    page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(250)
    h1 = page.locator("#ytm5-root").bounding_box()["height"]
    check(f"접기 → 재생바·버튼·재생목록 숨김 (높이 {round(h0)}→{round(h1)}px)", not page.is_visible("#ytm5-root .ytm5-ctrlbox") and not page.is_visible("#ytm5-root .ytm5-list") and page.is_visible("#ytm5-root .ytm5-foldbtn") and h1 < h0 - 200)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/10_folded.png")
    page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(250)
    check("펴기 → 다시 표시 (재생목록 펼침 상태도 그대로)", page.is_visible("#ytm5-root .ytm5-ctrlbox") and page.is_visible("#ytm5-root .ytm5-list"))

    print("[제목·가수: 재생 중인 곡 기준]")
    page.evaluate("""setSong("테스트 가수 '세 번째' Official MV", 'TEST LABEL', '', ART.dark)""")
    wait_lyrics(page, "C-1")
    lab = page.text_content("#ytm5-root .ytm5-track"); tip = page.get_attribute("#ytm5-root .ytm5-track", "title")
    check("가사는 LRCLIB '세 번째'에서 찾았지만 제목은 YouTube Music 그대로", lab == "♫ 테스트 가수 '세 번째' Official MV — TEST LABEL" and "LRCLIB (세 번째 / 테스트 가수" in tip, (lab, tip))

    print("[AI 가사 (Gemini)]")
    page.evaluate("playIndex(3)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-cur').textContent.includes('찾지 못했')", timeout=10000)
    check("가사를 못 찾으면 '✨ AI로 가사 만들기' 버튼 표시", page.is_visible("#ytm5-root .ytm5-aibtn"))
    with ctx.expect_page(timeout=8000) as pinfo:
        page.click("#ytm5-root .ytm5-aibtn")
    opt = pinfo.value; opt.wait_for_load_state()
    page.wait_for_timeout(300)
    check("API 키가 없으면 설정 창이 열리고 안내 문구", "options.html" in opt.url and "API 키를 먼저 등록" in page.text_content("#ytm5-root .ytm5-cur"), (opt.url, page.text_content("#ytm5-root .ytm5-cur")))
    opt.fill("#key", "WRONGKEY"); opt.click("#test")
    opt.wait_for_function("() => document.getElementById('msg').className === 'err'", timeout=8000)
    check("설정 창: 잘못된 키 → 오류 안내", "키가 올바르지" in opt.text_content("#msg"), opt.text_content("#msg"))
    opt.fill("#key", "TESTKEY"); opt.click("#save"); opt.click("#test")
    opt.wait_for_function("() => document.getElementById('msg').textContent.includes('연결 성공')", timeout=8000)
    check("설정 창: 올바른 키 저장 + 연결 테스트 성공", True)
    opt.screenshot(path=f"{SHOTS}/11_options.png", full_page=True)
    opt.close(); page.bring_to_front()
    page.click("#ytm5-root .ytm5-aibtn")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-cur').textContent.includes('AI가 노래를 듣고')", timeout=3000)
    check("만드는 동안 진행 안내 표시", True)
    page.wait_for_timeout(400)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/12_ai_working.png")
    wait_lyrics(page, "AI-1", timeout=15000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('AI가 받아 적은 가사')", timeout=15000)
    seek(page, 7)
    s7 = slots(page)
    check("AI 가사가 재생 시간에 맞춰 2+1+2로 표시", s7 == ["", "AI-1 인공지능이 만든 첫 줄", "AI-2 둘째 줄", "AI-3 괄호 없는 형식", "♪"], s7)
    gl = json.loads(page.evaluate("fetch('https://lrclib.net/_gemlog').then(r=>r.text())"))
    vid_calls = [g for g in gl if g["uri"]]
    check("Gemini에 이 곡의 YouTube 주소 전달 (스트리밍, gemini-flash-latest, 저해상도)", vid_calls and vid_calls[-1]["uri"] == "https://www.youtube.com/watch?v=v4" and vid_calls[-1]["model"] == "gemini-flash-latest" and vid_calls[-1]["low"] and vid_calls[-1]["stream"], vid_calls[-1:] )
    check("AI 가사여도 제목은 재생 중인 곡 그대로 + 'AI가 받아 적은 가사' 안내", page.text_content("#ytm5-root .ytm5-track") == "♫ 없는 노래 — 없는 가수" and "AI가 받아 적은 가사" in page.text_content("#ytm5-root .ytm5-pop") and not page.is_visible("#ytm5-root .ytm5-pop") and page.is_visible("#ytm5-root .ytm5-info"))
    page.click("#ytm5-root .ytm5-info"); page.wait_for_timeout(200)
    check("안내 문구는 평소엔 숨겨져 있고, ⓘ를 누르면 말풍선으로 표시 (+ 'AI 가사 지우기')", page.is_visible("#ytm5-root .ytm5-pop") and page.is_visible("#ytm5-root .ytm5-link"))
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/18_info_pop.png")
    page.click("#ytm5-root .ytm5-info"); page.wait_for_timeout(150)
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/13_ai_lyrics.png")
    n_before = len(vid_calls)
    page.evaluate("playIndex(0)"); wait_lyrics(page, "A-")
    page.evaluate("playIndex(3)"); wait_lyrics(page, "AI-1", timeout=3000)
    page.reload(); page.wait_for_selector("#ytm5-root", state="attached")
    page.wait_for_function("() => document.querySelector('video') && document.querySelector('video').duration > 0", timeout=10000)
    page.evaluate("playIndex(3)"); wait_lyrics(page, "AI-1", timeout=5000)
    gl = json.loads(page.evaluate("fetch('https://lrclib.net/_gemlog').then(r=>r.text())"))
    check("한 번 만든 AI 가사는 저장 → 다시 틀거나 새로고침해도 바로 표시 (재요청 없음)", len([g for g in gl if g["uri"]]) == n_before)
    page.click("#ytm5-root .ytm5-info"); page.click("#ytm5-root .ytm5-link")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-cur').textContent.includes('찾지 못했')", timeout=8000)
    check("'AI 가사 지우기' → 원래 상태(가사 없음)로", page.is_visible("#ytm5-root .ytm5-aibtn"))
    page.evaluate("playIndex(0)"); wait_lyrics(page, "A-")
    page.hover("#ytm5-root .ytm5-header"); page.click("#ytm5-root [data-act=ai]")
    wait_lyrics(page, "AI-V1", timeout=15000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('AI가 받아 적은 가사')", timeout=15000)
    check("가사가 있어도 헤더 ✨ AI로 새로 만들어 교체", True)
    page.click("#ytm5-root .ytm5-info"); page.click("#ytm5-root .ytm5-link"); wait_lyrics(page, "A-", timeout=8000)
    check("지우면 원래 LRCLIB 가사로 복귀", True)

    print("[연속 재생: 이전 곡 시간이 이어지는 경우]")
    page.evaluate("useLong()")
    page.wait_for_function("() => document.querySelector('video').duration > 200", timeout=8000)
    page.evaluate("gapless(0)"); wait_lyrics(page, "A-")
    page.evaluate("document.querySelector('video').currentTime = 62"); page.wait_for_timeout(300)
    page.evaluate("gapless(1)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('두 번째 곡')", timeout=5000)
    wait_lyrics(page, "B-")
    page.evaluate("document.querySelector('video').currentTime = 62 + 7.5"); page.wait_for_timeout(700)
    vt = page.evaluate("document.querySelector('video').currentTime")
    tc, td = page.text_content("#ytm5-root .ytm5-time"), page.text_content("#ytm5-root .ytm5-time-r")
    check(f"<video> 시간은 {vt:.1f}초로 이어져도 재생바는 곡 기준 {tc} / {td}", tc == "0:07" and td == "1:00", (vt, tc, td))
    check("가사도 곡 기준 7.5초에 맞춰 B-2", slots(page)[2] == "B-2 둘째 줄", slots(page))
    bb = page.locator("#ytm5-root .ytm5-pbar").bounding_box()
    page.mouse.click(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2); page.wait_for_timeout(600)
    st = page.evaluate("document.querySelector('video').currentTime - __mock.base")
    check(f"재생바 클릭 이동도 곡 기준 (곡 30초 지점, {st:.1f}초)", 29 < st < 31 and page.text_content("#ytm5-root .ytm5-time") == "0:30", st)
    lg = [e for e in json.loads(page.evaluate("fetch('https://lrclib.net/_log').then(r=>r.text())")) if e["path"] == "/api/get"]
    check("가사 검색에 쓰는 곡 길이도 곡 기준 (60초, 누적된 300초 아님)", all(abs(float(e["params"].get("duration", 60)) - 60) <= 1 for e in lg), [e["params"].get("duration") for e in lg][-4:])
    page.evaluate("playIndex(0)"); wait_lyrics(page, "A-")

    print("[가사 찾기 순서]")
    n_gem = lambda: len([g for g in json.loads(page.evaluate("fetch('https://lrclib.net/_gemlog').then(r=>r.text())")) if g["uri"]])
    g0 = n_gem()
    page.evaluate("playVid('ytm-timed', 'YT 싱크 곡', 'YT 가수', '', ART.dark)")
    wait_lyrics(page, "YT-1", timeout=8000)
    check("① YouTube Music 자체 싱크 가사를 가장 먼저 사용 (출처 표시)", page.get_attribute("#ytm5-root .ytm5-track", "title") == "가사 출처: YouTube Music" and n_gem() == g0)
    page.evaluate("playVid('ytm-mobile', 'MB 곡', 'MB 가수', '', ART.bright)")
    wait_lyrics(page, "MB-1", timeout=8000)
    ml = json.loads(page.evaluate("fetch('https://lrclib.net/_mobilelog').then(r=>r.text())"))
    check("웹에서 글만 오면 모바일 형식으로 다시 요청해 싱크 가사 사용", any(m["browseId"] == "MPLYytm-mobile" and m["client"] == "26" for m in ml), ml[-2:])
    page.evaluate("playVid('heo', '언제나', '허각', '', ART.bright)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('언제나')", timeout=5000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-info').textContent.startsWith('✨')", timeout=10000)
    page.wait_for_function("() => [...document.querySelectorAll('#ytm5-root .ytm5-line')].some(e => e.textContent.includes('허각 가사'))", timeout=10000)
    partial_seen = page.evaluate("document.querySelector('#ytm5-root .ytm5-info').textContent.startsWith('✨')")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('타이밍을 맞춘 가사')", timeout=15000)
    seek(page, 6)
    sh = slots(page)
    all_text = page.evaluate("document.querySelector('#ytm5-root').textContent")
    gl = [g for g in json.loads(page.evaluate("fetch('https://lrclib.net/_gemlog').then(r=>r.text())")) if g["uri"]]
    check("허각 '언제나'에 김원준 '언제나' 가사를 쓰지 않음", "김원준" not in all_text)
    check("③ 싱크 없는 가사 글(LRCLIB, Huh Gak)이 있으면 AI가 타이밍만 자동으로 맞춤", gl[-1]["align"] and gl[-1]["stream"] and sh[2] == "허각 가사 둘째 줄" and "LRCLIB" in page.text_content("#ytm5-root .ytm5-pop"), (gl[-1], sh))
    check("AI 결과가 줄 단위로 바로바로 표시됨 (스트리밍, 진행 상황은 ⓘ 자리에 '✨ n/3'로 작게)", partial_seen)
    page.evaluate("playVid('ytm-plain', '평문 곡', '평문 가수', '', ART.dark)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('평문 곡')", timeout=5000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('타이밍을 맞춘 가사')", timeout=15000)
    seek(page, 6)
    check("YouTube Music 가사 글이 있으면 그 글로 AI 타이밍 맞춤 (빈 줄 제외)", slots(page)[2] == "평문 둘째 줄" and "YouTube Music" in page.text_content("#ytm5-root .ytm5-pop"), slots(page))
    page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/15_ai_align.png")
    check("AI 요청은 생각 단계 최소(thinkingLevel minimal) + 저해상도", gl[-1].get("level") == "minimal" and gl[-1]["low"], gl[-1])
    title_of = lambda: page.get_attribute("#ytm5-root .ytm5-track", "title") or ""
    page.evaluate("playVid('ko-en', '바라보기', 'KO 가수', '', ART.dark)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('바라보기')", timeout=5000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('타이밍을 맞춘 가사')", timeout=15000)
    seek(page, 6)
    txt = page.evaluate("document.querySelector('#ytm5-root').textContent")
    check("한글 제목 곡: LRCLIB 영어 번역 싱크 대신 YouTube Music 한글 가사 (AI가 타이밍만)", slots(page)[2] == "바라 둘째 줄 멀리 있어도" and "EN-" not in txt and "YouTube Music" in page.text_content("#ytm5-root .ytm5-pop"), slots(page))
    g_before = n_gem()
    page.evaluate("playVid('ko-look', 'Look At You', 'KO 가수', '', ART.dark)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('Look At You')", timeout=5000)
    wait_lyrics(page, "바라", timeout=8000)
    seek(page, 6)
    s6 = slots(page)
    check("다른 언어 싱크(줄 수 같음) → YouTube Music 가사 글에 그 시각만 얹음 (AI 요청 없음)", s6[2] == "바라 둘째 줄 멀리 있어도" and "Looking" not in "".join(s6) and n_gem() == g_before and "LRCLIB 타이밍" in title_of(), (s6, title_of()))
    seek(page, 9.7)
    check("  간주 빈 줄도 유지하고 9.6초에 셋째 줄", slots(page)[2] == "바라 셋째 줄 여기 있어", slots(page))
    page.evaluate("playVid('ko-same', '같은 가사', 'KO 가수', '', ART.dark)")
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-track').textContent.includes('같은 가사')", timeout=5000)
    wait_lyrics(page, "SAME-", timeout=8000)
    check("YouTube Music 글과 같은 가사의 LRCLIB 싱크 → 그대로 사용", title_of().startswith("가사 출처: LRCLIB") and n_gem() == g_before, title_of())
    page.evaluate("playVid('late', '늦은 가사', 'LATE 가수', '', ART.dark)")
    page.wait_for_function("() => [...document.querySelectorAll('#ytm5-root .ytm5-line')].some(e => e.textContent.startsWith('LATE-AI'))", timeout=15000)
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-pop').textContent.includes('받아 적은 가사')", timeout=15000)
    page.evaluate("localStorage.setItem('ytm5late', '1')")

    print("[싱크 직접 맞추기]")
    page.evaluate("playIndex(1)"); wait_lyrics(page, "B-")
    page.hover("#ytm5-root .ytm5-header"); page.click("#ytm5-root button[data-act=reset]"); page.wait_for_timeout(200)
    seek(page, 5.0)
    check("시작: 5초 → B-1", slots(page)[2] == "B-1 두 번째 곡 첫 줄", slots(page))
    page.click("#ytm5-root .ytm5-n1", modifiers=["Shift"]); page.wait_for_timeout(250)
    s1 = slots(page)
    check("Shift+클릭 '다음 줄(B-2)이 지금 불리는 중' → 바로 B-2가 현재 줄 + '싱크 맞춤 1곳'", s1[2] == "B-2 둘째 줄" and "1곳" in page.text_content("#ytm5-root .ytm5-offset"), (s1, page.text_content("#ytm5-root .ytm5-offset")))
    seek(page, 9.0)
    check("한 곳만 맞추면 곡 전체가 같은 만큼 이동 (9초 → B-3)", slots(page)[2] == "B-3 셋째 줄", slots(page))
    seek(page, 14.5)
    page.click("#ytm5-root .ytm5-p1", modifiers=["Shift"]); page.wait_for_timeout(250)
    check("두 번째 지점: Shift+클릭 '이전 줄(B-3)이 지금' → '2곳'", slots(page)[2] == "B-3 셋째 줄" and "2곳" in page.text_content("#ytm5-root .ytm5-offset"), slots(page))
    page.reload(); page.wait_for_selector("#ytm5-root", state="attached")
    page.wait_for_function("() => document.querySelector('video') && document.querySelector('video').duration > 0", timeout=10000)
    page.evaluate("playIndex(1)"); wait_lyrics(page, "B-")
    page.wait_for_timeout(300)
    check("곡별로 저장 (새로고침 후에도 '싱크 맞춤 2곳')", "2곳" in page.text_content("#ytm5-root .ytm5-offset"), page.text_content("#ytm5-root .ytm5-offset"))
    seek(page, 20.0)
    page.keyboard.press("Alt+Enter"); page.wait_for_timeout(250)
    check("Alt+Enter = 다음 줄이 지금 시작 (보정 지점 추가 → 3곳, 같은 줄을 다시 맞추면 교체)", "3곳" in page.text_content("#ytm5-root .ytm5-offset"), page.text_content("#ytm5-root .ytm5-offset"))
    page.hover("#ytm5-root .ytm5-header"); page.click("#ytm5-root button[data-act=reset]"); page.wait_for_timeout(200)
    check("↺ 로 전부 초기화", page.text_content("#ytm5-root .ytm5-offset") == "싱크 0.0초")

    print("[창 크기: 탭 안]")
    page.evaluate("playIndex(0)"); wait_lyrics(page, "A-")
    cdpm = ctx.new_cdp_session(page)
    for (W, H) in [(1280, 720), (700, 640), (480, 560), (360, 520), (1280, 400), (900, 300)]:
        cdpm.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": 1, "mobile": False})
        page.wait_for_timeout(450)
        L = page.evaluate(f"({LAYOUT_JS})(document)")
        check(f"{W}×{H}: 패널이 화면 안 · 재생 버튼·현재 가사 보임 · 가로 넘침 없음 [{L['level'] or '기본'}]", L["rootIn"] and L["btnsOk"] and L["curOk"] and L["noHOver"], L)
        if (W, H) in [(480, 560), (900, 300)]:
            page.locator("#ytm5-root").screenshot(path=f"{SHOTS}/16_tab_{W}x{H}.png")
    cdpm.send("Emulation.clearDeviceMetricsOverride"); page.wait_for_timeout(400)

    print("[PIP: 크롬 밖 창]")
    page.evaluate("setSong('테스트 곡', '테스트 가수', '테스트 앨범', ART.dark)")
    page.wait_for_function("() => document.querySelector('#ytm5-root').dataset.fg === 'light'", timeout=5000)
    seek(page, 23)
    page.hover("#ytm5-root")
    page.click("#ytm5-root button[data-act=pip]")
    page.wait_for_function("() => documentPictureInPicture.window && documentPictureInPicture.window.document.querySelector('#ytm5-root')", timeout=5000)
    info = page.evaluate("""() => { const w = documentPictureInPicture.window, r = w.document.querySelector('#ytm5-root');
        const cs = w.getComputedStyle(r), a = r.querySelector('.ytm5-art').getBoundingClientRect();
        return { w: w.innerWidth, h: w.innerHeight, rw: r.getBoundingClientRect().width, rh: r.getBoundingClientRect().height,
                 display: cs.display, art: Math.round(a.width), inMain: !!document.querySelector('#ytm5-root'),
                 btn: r.querySelector('[data-act=pip]').textContent, hideBtn: w.getComputedStyle(r.querySelector('[data-act=hide]')).display,
                 fontPx: cs.fontSize } }""")
    check(f"PIP 창 열림 ({info['w']}×{info['h']}, 컨트롤·재생목록 펼친 크기), 패널이 창으로 이동", info["w"] == 660 and info["h"] == 564 and not info["inMain"], info)
    check("PIP 창 크기에 꽉 차게 배치 + 커버 표시", abs(info["rw"] - info["w"]) < 2 and abs(info["rh"] - info["h"]) < 2 and info["display"] == "flex" and info["art"] > 150, info)
    check("PIP에서는 버튼이 '⧉ 탭으로', ✕는 숨김", info["btn"] == "⧉ 탭으로" and info["hideBtn"] == "none", info)
    pip_slots = page.evaluate(f"({SLOTS_JS})(documentPictureInPicture.window.document)")
    check("PIP에서도 2+1+2 그대로", pip_slots[2].startswith("A-5"), pip_slots)

    pip_page = next((pg for pg in ctx.pages if pg != page and pg.evaluate("!!document.querySelector('#ytm5-root')")), None)
    if pip_page:
        pip_page.mouse.move(5, 245); pip_page.wait_for_timeout(200)
        pip_page.screenshot(path=f"{SHOTS}/4_pip_window.png")
        tw = pip_page.evaluate("(() => { const t = document.querySelector('#ytm5-root .ytm5-track'); return [t.scrollWidth, t.clientWidth]; })()")
        check(f"PIP에서 마우스를 올려도 곡 제목 공간 확보 ({tw[1]}px)", tw[1] >= 80 or tw[0] <= tw[1], tw)
        pip_page.hover("#ytm5-root .ytm5-body"); pip_page.wait_for_timeout(200)
        ow = pip_page.evaluate("(() => { const h = document.querySelector('#ytm5-root .ytm5-header'), c = document.querySelector('#ytm5-root .ytm5-controls'); return [Math.round(c.getBoundingClientRect().right), Math.round(h.getBoundingClientRect().right)]; })()")
        check("PIP에서 마우스를 올리면 버튼이 창 안에 다 들어감", ow[0] <= ow[1] + 1, ow)
        pip_page.screenshot(path=f"{SHOTS}/5_pip_hover.png")
        sel_before = page.evaluate("__mock.sel")
        pip_page.click("#ytm5-root [data-act=next]"); page.wait_for_timeout(500)
        check("PIP 창에서 ⏭ 다음 곡", page.evaluate("__mock.sel") == (sel_before + 1) % 8)
        pip_page.click("#ytm5-root [data-act=prev]"); page.wait_for_timeout(500)
        check("PIP 창에서 ⏮ 이전 곡", page.evaluate("__mock.sel") == sel_before)
        pip_page.click("#ytm5-root [data-act=list]"); page.wait_for_timeout(500)
        h1 = page.evaluate("documentPictureInPicture.window.innerHeight")
        pip_page.click("#ytm5-root [data-act=list]"); page.wait_for_timeout(500)
        h2 = page.evaluate("documentPictureInPicture.window.innerHeight")
        check(f"PIP에서 재생목록 접기/펴기 → 창 높이도 맞춰 변경 ({h1}↔{h2})", abs(h1 - 334) <= 4 and abs(h2 - 564) <= 4, (h1, h2))
        lay = pip_page.evaluate("(() => { const r = document.querySelector('#ytm5-root'); const b = (s) => r.querySelector(s).getBoundingClientRect(); return { list: Math.round(b('.ytm5-list').bottom), art: Math.round(b('.ytm5-art').width), h: innerHeight }; })()")
        check(f"PIP 전체 펼침: 재생목록이 창 안에 들어가고 커버 {lay['art']}px", lay["list"] <= lay["h"] and lay["art"] >= 150, lay)
        pip_page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(500)
        h3 = page.evaluate("documentPictureInPicture.window.innerHeight")
        pip_page.mouse.move(5, 5); pip_page.wait_for_timeout(200)
        pip_page.screenshot(path=f"{SHOTS}/14_pip_folded.png")
        pip_page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(500)
        h4 = page.evaluate("documentPictureInPicture.window.innerHeight")
        check(f"PIP에서 컨트롤 접기/펴기 → 창 높이 {h3}↔{h4}", abs(h3 - 230) <= 4 and abs(h4 - 564) <= 4, (h3, h4))
        pip_page.mouse.move(5, 5); pip_page.wait_for_timeout(200)
        pip_page.screenshot(path=f"{SHOTS}/8_pip_full.png")
        print("[창 크기: PIP]")
        cdpp = ctx.new_cdp_session(pip_page)
        for (W, H) in [(660, 564), (420, 380), (320, 240), (300, 170), (660, 150), (900, 260), (260, 420)]:
            cdpp.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": 1, "mobile": False})
            pip_page.wait_for_timeout(450)
            L = pip_page.evaluate(f"({LAYOUT_JS})(document)")
            check(f"PIP {W}×{H}: 재생 버튼·현재 가사가 창 안 · 넘침 없음 [{L['level'] or '기본'}]", L["W"] == W and L["btnsOk"] and L["curOk"] and L["noHOver"], L)
            if (W, H) in [(420, 380), (300, 170), (900, 260)]:
                pip_page.screenshot(path=f"{SHOTS}/17_pip_{W}x{H}.png")
            if (W, H) == (900, 260):
                pass
        for (W, H) in [(900, 560), (1200, 800), (1600, 420)]:
            cdpp.send("Emulation.setDeviceMetricsOverride", {"width": W, "height": H, "deviceScaleFactor": 1, "mobile": False})
            pip_page.wait_for_timeout(450)
            info2 = pip_page.evaluate("""(() => { const r = document.querySelector('#ytm5-root'); const fs = parseFloat(getComputedStyle(r.querySelector('.ytm5-cur')).fontSize);
              const shown = [...r.querySelectorAll('.ytm5-line')].filter(e => getComputedStyle(e).display !== 'none').length;
              const art = r.querySelector('.ytm5-art').getBoundingClientRect();
              return { fs, shown, art: Math.round(art.width), cls: [...r.classList].filter(c => /ytm5-[fsw]\\\\d/.test(c)).join(' ') }; })()""")
            check(f"PIP 큰 창 {W}×{H}: 현재 줄 글자 {info2['fs']:.0f}px(상한 이하) · 가사 5줄 · 커버 {info2['art']}px 유지", info2["fs"] <= 35 and info2["shown"] == 5 and info2["art"] >= 60, info2)
            if (W, H) == (1200, 800):
                pip_page.screenshot(path=f"{SHOTS}/19_pip_big.png")
        cdpp.send("Emulation.setDeviceMetricsOverride", {"width": 420, "height": 300, "deviceScaleFactor": 1, "mobile": False})
        pip_page.wait_for_timeout(450)
        lstate = lambda: pip_page.evaluate("""(() => { const r = document.querySelector('#ytm5-root'); const l = r.querySelector('.ytm5-list'), b = r.querySelector('[data-act=list]');
          return { listH: getComputedStyle(l).display === 'none' ? 0 : Math.round(l.getBoundingClientRect().height), btnOk: getComputedStyle(b).pointerEvents !== 'none' && b.getBoundingClientRect().bottom <= innerHeight, ctrlOk: r.querySelector('[data-act=play]').getBoundingClientRect().bottom <= innerHeight }; })()""")
        def small():
            cdpp.send("Emulation.setDeviceMetricsOverride", {"width": 420, "height": 300, "deviceScaleFactor": 1, "mobile": False})
            pip_page.wait_for_timeout(450)
        a = lstate()
        pip_page.click("#ytm5-root [data-act=list]"); small(); b = lstate()
        pip_page.click("#ytm5-root [data-act=list]"); small(); c = lstate()
        lay = pip_page.evaluate(f"({LAYOUT_JS})(document)")
        check("작은 PIP + 재생목록 펼침: 재생 버튼·현재 가사도 창 안", lay["btnsOk"] and lay["curOk"] and lay["noHOver"], lay)
        check(f"작은 PIP(420×300)에서도 재생목록 버튼이 눌리고 접기/펴기 됨 (펼침 {a['listH']}px → 접음 {b['listH']}px → 다시 펼침 {c['listH']}px)", a["btnOk"] and a["listH"] >= 70 and b["listH"] == 0 and c["listH"] >= 70 and c["ctrlOk"], (a, b, c))
        pip_page.screenshot(path=f"{SHOTS}/20_pip_small_list.png")
        cdpp.send("Emulation.clearDeviceMetricsOverride"); pip_page.wait_for_timeout(400)
        print("[PIP 최소 크기]")
        cdpg = ctx.new_cdp_session(page)
        def ug(expr):  # 사용자 동작으로 실행 (크롬은 이때만 PIP 창 크기 변경을 허용)
            return cdpg.send("Runtime.evaluate", {"expression": expr, "userGesture": True, "returnByValue": True})["result"].get("value")
        PIP_STATE = """(() => { const r = document.querySelector('#ytm5-root'); const vis = (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0;
          const lines = [...r.querySelectorAll('.ytm5-line')].filter(vis);
          const trunc = lines.some((e) => e.classList.contains('ytm5-cur') && !r.classList.contains('ytm5-f2') ? e.scrollHeight > e.clientHeight + 1 : e.scrollWidth > e.clientWidth + 1);
          return { small: r.classList.contains('ytm5-toosmall'), hint: getComputedStyle(r.querySelector('.ytm5-smallhint')).display !== 'none', w: innerWidth, h: innerHeight,
                   shown: lines.length, trunc, prog: vis(r.querySelector('.ytm5-prog')), header: vis(r.querySelector('.ytm5-header')), list: vis(r.querySelector('.ytm5-list')),
                   cur: r.querySelector('.ytm5-cur').textContent, curFs: parseFloat(r.querySelector('.ytm5-cur').style.fontSize || 0) }; })()"""
        page.evaluate("document.querySelector('video').pause()")
        seek(page, 14.5)  # 긴 줄(A-3)이 현재 줄
        ug("documentPictureInPicture.window.resizeTo(340, 250)"); page.wait_for_timeout(800)
        s1 = pip_page.evaluate(PIP_STATE)
        check(f"PIP를 최소 크기보다 작게 줄이면 ({s1['w']}×{s1['h']}) '누르면 맞춰져요' 안내 표시", s1["small"] and s1["hint"], s1)
        pip_page.screenshot(path=f"{SHOTS}/21_pip_too_small.png")
        ug("documentPictureInPicture.window.document.querySelector('#ytm5-root .ytm5-body').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
        page.wait_for_timeout(900)
        s2 = pip_page.evaluate(PIP_STATE)
        check(f"PIP 창 안을 한 번 누르면 최소 크기로 커짐 ({s1['w']}×{s1['h']} → {s2['w']}×{s2['h']}): 가사 5줄 · 잘림 없음 · 재생바 · 제목 줄 · 재생목록",
              not s2["small"] and not s2["hint"] and s2["shown"] == 5 and not s2["trunc"] and s2["prog"] and s2["header"] and s2["list"] and s2["w"] <= 700 and s2["h"] <= 760, s2)
        pip_page.screenshot(path=f"{SHOTS}/22_pip_min_size.png")
        ug("(() => { const w = documentPictureInPicture.window; w.resizeBy(400 - w.innerWidth, 0); })()"); page.wait_for_timeout(700)
        seek(page, 13.0)  # 긴 줄(A-3)이 다음 줄(한 줄 표시)
        s3 = pip_page.evaluate(PIP_STATE)
        n1 = pip_page.evaluate("(() => { const e = document.querySelector('#ytm5-root .ytm5-n1'); return { t: e.textContent, fs: e.style.fontSize, over: e.scrollWidth > e.clientWidth + 1 }; })()")
        check(f"좁은 PIP({s3['w']}px)에서 긴 다음 줄은 말줄임 없이 글자만 작게 ({n1['fs'] or '원래 크기'})", n1["t"].startswith("A-3") and not n1["over"] and not s3["trunc"] and not s3["small"], (s3, n1))
        ug("(() => { const w = documentPictureInPicture.window; w.resizeBy(660 - w.innerWidth, 564 - w.innerHeight); })()"); page.wait_for_timeout(700)
        s4 = pip_page.evaluate(PIP_STATE)
        check(f"원래 크기({s4['w']}×{s4['h']})에서는 안내 없음 · 가사 5줄", not s4["small"] and s4["shown"] == 5 and not s4["trunc"], s4)


    # 다른 탭을 열어 YouTube Music 탭을 숨긴 상태(크롬 최소화와 같은 조건)에서도 가사가 진행되는지
    page.evaluate("playIndex(0)")
    page.wait_for_function("() => documentPictureInPicture.window.document.querySelector('#ytm5-root .ytm5-track').textContent.includes('테스트 곡')", timeout=8000)
    page.wait_for_timeout(500)
    cdp = ctx.new_cdp_session(page)
    tgt = cdp.send("Target.createTarget", {"url": "about:blank", "newWindow": False, "background": False})["targetId"]
    page.wait_for_timeout(700)
    vis = page.evaluate("document.visibilityState")
    seek(page, 8.6)
    page.evaluate("document.querySelector('video').play()")
    t_switch = None
    for _ in range(60):
        r = page.evaluate("() => ({ t: document.querySelector('video').currentTime, cur: documentPictureInPicture.window.document.querySelector('#ytm5-root .ytm5-cur').textContent })")
        if r["cur"].startswith("A-2"):
            t_switch = r["t"]; break
        page.wait_for_timeout(40)
    page.evaluate("document.querySelector('video').pause()")
    lag = (t_switch - 9.5 + 0.6) if t_switch else None  # 싱크 +0.6초 적용 중 → 8.9초에 바뀌어야 함
    check(f"PIP 창에서 재생 중 가사 진행 (지연 {lag if lag is None else round(lag, 2)}초)", lag is not None and lag < 0.25, (vis, t_switch))
    cdp.send("Target.closeTarget", {"targetId": tgt}); page.wait_for_timeout(300); page.bring_to_front()

    if pip_page:
        pip_page.click("#ytm5-root button[data-act=pip]", force=True)
    else:
        page.evaluate("documentPictureInPicture.window.close()")
    page.wait_for_function("() => !documentPictureInPicture.window && !!document.querySelector('#ytm5-root')", timeout=5000)
    page.wait_for_timeout(300)
    check("'⧉ 탭으로' → 패널이 탭 안으로 복귀", page.is_visible("#ytm5-root") and page.text_content("#ytm5-root button[data-act=pip]") == "⧉ PIP")

    print("[새로고침 후 설정 유지]")
    page.click("#ytm5-root [data-act=list]"); page.wait_for_timeout(300)
    page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(300)
    page.reload()
    page.wait_for_function("() => document.querySelector('#ytm5-root .ytm5-offset') && document.querySelector('#ytm5-root .ytm5-offset').textContent.includes('빠르게')", timeout=15000)
    check("곡별 싱크 보정값 저장", "0.6초 빠르게" in page.text_content("#ytm5-root .ytm5-offset"))
    check("컨트롤 접힘 상태 저장", not page.is_visible("#ytm5-root .ytm5-ctrlbox"))
    page.click("#ytm5-root .ytm5-foldbtn"); page.wait_for_timeout(300)
    check("재생목록 접힘 상태 저장", page.is_visible("#ytm5-root .ytm5-ctrlbox") and not page.is_visible("#ytm5-root .ytm5-list"))
    nb2 = page.locator("#ytm5-root").bounding_box()
    check("이동한 위치 저장", abs(nb2["y"] - nb["y"]) < 3, (nb, nb2))
    page.evaluate("playVid('late', '늦은 가사', 'LATE 가수', '', ART.dark)")
    wait_lyrics(page, "LATE-YT", timeout=10000)
    page.wait_for_timeout(800)
    check("저장된 AI 받아쓰기 가사보다 YouTube Music 자체 가사를 우선", slots(page)[2].startswith("LATE-YT") or slots(page)[3].startswith("LATE-YT"), slots(page))
    page.evaluate("localStorage.removeItem('ytm5late')")

    log = json.loads(page.evaluate("fetch('https://lrclib.net/_log').then(r=>r.text())"))
    check("LRCLIB 요청에 클라이언트 식별 헤더", all(e["client"] for e in log if e["path"].startswith("/api")))
    check("페이지 스크립트 오류 없음", not errors, errors)
    ctx.close()
shutil.rmtree(udd, ignore_errors=True)
fails = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(fails)}/{len(results)} 통과" + (f"  실패: {fails}" if fails else ""))
