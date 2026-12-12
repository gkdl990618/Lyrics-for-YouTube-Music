# Lyrics for YouTube Music

YouTube Music 웹(music.youtube.com)에서 **지난 2줄 · 현재 1줄 · 다음 2줄** 싱크 가사를 보여주는 크롬 확장 프로그램입니다.
앨범커버 색 배경, 재생 컨트롤, 재생목록, 크롬 밖에 띄우는 PIP 창, 가사가 없을 때 AI(Google Gemini)로 가사·싱크 만들기를 지원합니다.

- 버전: 1.8.1
- 지원 브라우저: Chrome · Edge · Whale (116 이상)
- 개인용 프로젝트입니다. YouTube Music 공식 기능이 아니며, YouTube Music 화면 구조가 바뀌면 일부 기능이 멈출 수 있습니다.

## 설치

1. 오른쪽 **[Releases](../../releases/latest)**에서 최신 `lyrics-for-youtube-music-v버전.zip`을 내려받아 압축을 풉니다.
2. 크롬 주소창에 `chrome://extensions` 입력 (엣지: `edge://extensions`, 웨일: `whale://extensions`)
3. 오른쪽 위 **개발자 모드**를 켭니다.
4. **압축해제된 확장 프로그램을 로드합니다**를 누르고 압축을 푼 **`lyrics-for-youtube-music` 폴더**를 선택합니다 (`manifest.json`이 바로 들어 있는 폴더).
5. music.youtube.com을 열고 (이미 열려 있으면 새로고침) 노래를 재생합니다.

업데이트할 때는 Releases에서 새 zip을 받아 기존 폴더 내용을 덮어쓰고, `chrome://extensions`에서 새로고침(↻)을 누른 뒤 YouTube Music 탭을 새로고침합니다. 같은 폴더에 덮어쓰면 Gemini API 키와 싱크 조정값이 그대로 유지됩니다. (v1.5.0까지의 이름은 'YTM 5줄 가사'였습니다.) 버전별 변경 내용은 [CHANGELOG.md](CHANGELOG.md)와 Releases에 있습니다.

## 기능

| 구분 | 내용 |
|---|---|
| 가사 표시 | 지난 2줄 · 현재 1줄 · 다음 2줄, 줄이 넘어갈 때 부드럽게 이동, 가사 줄 클릭 시 그 위치로 이동 |
| 화면 | 왼쪽 앨범커버, 커버 주요 색 그라데이션 배경, 배경 밝기에 따라 흰/검은 글씨 자동 전환 (대비 4.5:1 이상) |
| 재생 | 재생바(클릭·드래그 이동), 이전/재생·멈춤/다음, 한 곡 반복·전체 반복, 볼륨·음소거 (창이 좁아 볼륨 막대가 숨겨지면 볼륨 버튼을 눌러 세로 막대로 조절) |
| 재생목록 | 현재 곡 강조, 클릭하면 그 곡 재생, 접기/펴기 |
| PIP 창 | 크롬 밖 어디로든 옮길 수 있는 항상 위 창, 창 크기에 맞춰 자동 배치. 최소 크기보다 작게 줄이면 오른쪽 위에 "창 최적화" 버튼이 뜨고, 누르면 가사가 잘리지 않는 크기로 돌아감 |
| 싱크 보정 | ◀ ▶ 0.5초 단위(Shift 0.1초), Shift+가사 클릭 = "이 줄이 지금 불리는 중", 여러 지점 보정 시 사이를 자동으로 이어서 맞춤 |
| 설정 (⚙) | 재생목록 화살표 오른쪽 ⚙ 버튼: 믹서(5밴드 이퀄라이저·프리셋·좌우 밸런스), AI · API(키 설정 페이지 열기·연결 테스트·자동 실행), 언어(한국어·English·Español·日本語·中文), 프로그램 정보(버전·만든이·업데이트 확인) |
| AI 가사 | 가사 글만 있으면 줄별 시작 시각만 맞추고, 아무것도 없으면 받아 적기. 만들어지는 줄부터 바로 표시 (Gemini API 키 필요, 무료 등급 사용 가능) |

### 가사를 찾는 순서

1. YouTube Music 자체 가사 (지금 재생 중인 바로 그 곡). 싱크가 있으면 그대로 쓰고, 가사 글만 있으면 그 글을 기준으로 삼음
2. [LRCLIB](https://lrclib.net) 싱크 가사 — 제목과 가수가 모두 맞는 것만 (한글/영문 표기 자동 비교: 허각 = Huh Gak)
   - YouTube Music 가사 글이 있으면 같은 가사일 때만 그대로 사용. 영어 번역·로마자 표기처럼 다른 가사면 시각만 빌려 YouTube Music 가사 글을 보여줌 (줄 수가 같을 때)
   - 한글 제목 곡은 한글이 거의 없는 가사(번역본)를 후보에서 뺌
3. 싱크 없는 가사 글만 있으면 → AI가 각 줄의 시작 시각만 맞춤 (가사 글자는 원본 그대로)
4. 아무 가사도 없으면 → AI가 직접 받아 적음

### 단축키

| 키 | 동작 |
|---|---|
| Alt+L | 패널 보이기/숨기기 |
| Alt+P | PIP 창 열기/닫기 |
| Alt+[ / Alt+] | 가사 늦게 / 빠르게 (0.5초, Shift와 함께 0.1초) |
| Alt+Enter | 다음 줄이 지금 시작 (싱크 맞추기) |

## AI 가사 설정 (선택)

1. [Google AI Studio API 키 페이지](https://aistudio.google.com/apikey)에서 키를 만듭니다. (키의 앞부분 형식은 계정마다 다를 수 있으며, 그대로 붙여넣으면 됩니다.)
2. 패널의 **⚙ → AI · API → API 키 입력 · 관리**(또는 `chrome://extensions` → 세부정보 → 확장 프로그램 옵션)에서 키를 붙여넣고 **저장 → 연결 테스트**.
   연결 테스트는 ① 키 확인 → ② AI 응답 확인 순서로 진행 상황과 걸린 시간을 보여줍니다.
3. Gemini만 지원합니다. YouTube 영상 주소를 직접 듣고 가사를 만들 수 있는 AI API가 현재 Gemini뿐이기 때문입니다.
4. 무료 등급은 하루 YouTube 영상 8시간 분량까지 쓸 수 있고, 보낸 내용(영상 주소·요청 문장)이 Google 서비스 개선에 쓰일 수 있습니다.
5. 키는 브라우저의 확장 프로그램 저장소에만 보관되며 이 저장소(코드)에는 들어 있지 않습니다.

## 폴더 구성

```
extension/            크롬에 설치하는 확장 프로그램
  manifest.json       확장 프로그램 설정 (Manifest V3)
  content.js / .css   패널 화면과 동작 (music.youtube.com 안에서 실행)
  page-bridge.js      YouTube Music 자체 기능(반복·볼륨·재생목록·가사·곡 기준 시간) 호출
  background.js       LRCLIB 가사 검색, 앨범커버 색 추출, Gemini 요청
  lyrics-core.js      공통 로직 (LRC 해석, 가수 이름 비교, 색상·대비 계산 등)
  options.html / .js  Gemini API 키 설정 페이지
  i18n.js / i18n-dict.js  화면 언어 (한국어·영어·스페인어·일본어·중국어 번역 사전)
tests/                자동 테스트 (tests/README.md 참고)
tools/                아이콘 생성 스크립트
```

## 참고

- YouTube Music 자체 기능 호출 방식은 오픈소스 [Pear Desktop](https://github.com/pear-devs/pear-desktop) (구 th-ch/youtube-music)을 참고했습니다.
- 아이콘 일부 경로 데이터는 Material Icons(Apache License 2.0)를 사용했습니다.
