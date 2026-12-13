# 테스트

## 1. 단위 테스트 (Node.js 22 이상)

```bash
node tests/test_logic.js extension
```

LRC 해석, 5줄 계산, 제목·가수 정리와 한글/영문 가수 이름 비교, 앨범커버 색·글자 대비(무작위 2000개 커버),
LRCLIB 검색 순서(허각/김원준 '언제나' 구분, 한글 제목 곡의 영어 번역본 제외 포함), 가사 글 일치도(같은 가사 vs 번역·로마자·다른 노래),
Gemini 요청(스트리밍, 생각 단계 최소 설정과 모델별 기억, 모델 전환, 타이밍만 맞추기),
화면 언어 번역 누락, 노래방 모드 음 높이 계산(YIN, 옥타브 무시 비교, 합성 노래의 원곡 멜로디 정확도, 음표 묶기, 음정·박자 채점)을 확인합니다.

### 노래방 모드 음 높이 정확도 (합성 노래, 정답 멜로디를 앎)

```bash
node tests/pitch_eval.js extension          # 곡 12개 × 6개 조건 (몇 분 걸림), --quick: 곡 4개
```

보컬·반주 크기, 화음 위치(양옆/가운데), 가운데 아르페지오 등 조건별로 원곡 멜로디 검출률, 음정 정확도(±½반음),
옥타브 무시 정확도, 마이크 목소리(YIN) 정확도, 음표(네모) 단위 정확도, 채점 점수 확인을 출력합니다. 실제 곡은 합성 노래보다 어려울 수 있습니다.

## 2. E2E 테스트 (실제 Chrome + 가짜 서버)

YouTube Music · LRCLIB · 앨범커버 서버 · Gemini를 흉내 내는 가짜 HTTPS 서버를 443 포트에 띄우고,
실제 확장 프로그램을 설치한 Chrome으로 화면과 동작을 확인합니다. (Linux, root 권한, 가상 모니터 기준)

필요: Chrome for Testing(`--load-extension` 지원), Python 3 + Playwright + Pillow, openssl, ffmpeg, Xvfb

```bash
cd tests/e2e
python3 make_assets.py                      # 인증서·가짜 커버·무음 오디오·노래방 테스트 소리 생성
python3 mock_server.py &                    # 가짜 서버 (443 포트)
xvfb-run -a -s "-screen 0 1600x1000x24" python3 run_e2e.py ../../extension shots
xvfb-run -a -s "-screen 0 1600x1000x24" node hidden_tab_test.mjs ../../extension
```

Chrome 위치가 다르면 `CHROME_PATH=/경로/chrome` 환경 변수로 지정합니다.

- `run_e2e.py`: 가사 표시·싱크, 재생 컨트롤, 재생목록, 연속 재생 시간, 앨범커버 색, AI 가사, 가사 찾기 순서, 싱크 직접 맞추기, PIP, 창 크기별 배치 (171개 항목: 노래방 모드는 합성 스테레오 곡 + Chrome 가짜 마이크로 화면 배치·점수·음표 저장·PIP까지 확인)
- `hidden_tab_test.mjs`: YouTube Music 탭이 숨겨진 상태(크롬 최소화와 같은 조건)에서 PIP 가사가 제때 넘어가는지 (Playwright 없이 Chrome 직접 제어)
