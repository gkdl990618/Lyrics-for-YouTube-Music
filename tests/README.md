# 테스트

## 1. 단위 테스트 (Node.js 22 이상)

```bash
node tests/test_logic.js extension
```

LRC 해석, 5줄 계산, 제목·가수 정리와 한글/영문 가수 이름 비교, 앨범커버 색·글자 대비(무작위 2000개 커버),
LRCLIB 검색 순서(허각/김원준 '언제나' 구분, 한글 제목 곡의 영어 번역본 제외 포함), 가사 글 일치도(같은 가사 vs 번역·로마자·다른 노래),
Gemini 요청(스트리밍, 생각 단계 최소 설정과 모델별 기억, 모델 전환, 타이밍만 맞추기)을 확인합니다.

## 2. E2E 테스트 (실제 Chrome + 가짜 서버)

YouTube Music · LRCLIB · 앨범커버 서버 · Gemini를 흉내 내는 가짜 HTTPS 서버를 443 포트에 띄우고,
실제 확장 프로그램을 설치한 Chrome으로 화면과 동작을 확인합니다. (Linux, root 권한, 가상 모니터 기준)

필요: Chrome for Testing(`--load-extension` 지원), Python 3 + Playwright + Pillow, openssl, ffmpeg, Xvfb

```bash
cd tests/e2e
python3 make_assets.py                      # 인증서·가짜 커버·무음 오디오 생성
python3 mock_server.py &                    # 가짜 서버 (443 포트)
xvfb-run -a -s "-screen 0 1600x1000x24" python3 run_e2e.py ../../extension shots
xvfb-run -a -s "-screen 0 1600x1000x24" node hidden_tab_test.mjs ../../extension
```

Chrome 위치가 다르면 `CHROME_PATH=/경로/chrome` 환경 변수로 지정합니다.

- `run_e2e.py`: 가사 표시·싱크, 재생 컨트롤, 재생목록, 연속 재생 시간, 앨범커버 색, AI 가사, 가사 찾기 순서, 싱크 직접 맞추기, PIP, 창 크기별 배치 (132개 항목)
- `hidden_tab_test.mjs`: YouTube Music 탭이 숨겨진 상태(크롬 최소화와 같은 조건)에서 PIP 가사가 제때 넘어가는지 (Playwright 없이 Chrome 직접 제어)
