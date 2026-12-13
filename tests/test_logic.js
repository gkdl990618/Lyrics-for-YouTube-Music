// 단위 테스트: 공통 로직 + background 검색 전략 (fetch 모의)
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const EXT = path.resolve(process.argv[2] || 'extension');
const C = require(path.join(EXT, 'lyrics-core.js'));

let pass = 0;
function ok(name, fn) { try { fn(); pass++; console.log('  ✓', name); } catch (e) { console.log('  ✗', name, '\n   ', e.message); process.exitCode = 1; } }

console.log('[parseLRC]');
const LRC = `[ar:테스트]
[offset:+500]
[00:05.00]첫 줄
[00:09.50][00:40.00]반복 줄
[00:14.123]<00:14.12>단어 <00:15.00>단위
[00:18.20]
[00:18.90]
[00:22:30]콜론 구분`;
const L = C.parseLRC(LRC);
ok('offset +500ms → 0.5초 앞당김', () => assert.strictEqual(L[0].time, 4.5));
ok('한 줄 다중 타임스탬프', () => assert.strictEqual(L.filter(l => l.text === '반복 줄').length, 2));
ok('단어 태그 제거', () => assert.ok(L.some(l => l.text === '단어 단위')));
ok('연속 빈 줄 병합', () => assert.strictEqual(L.filter(l => !l.text).length, 1));
ok('[mm:ss:xx] 형식', () => assert.ok(L.some(l => l.text === '콜론 구분' && Math.abs(l.time - 21.8) < 1e-9)));
ok('시간순 정렬', () => assert.ok(L.every((l, i) => i === 0 || L[i - 1].time <= l.time)));
ok('메타 태그 무시', () => assert.ok(!L.some(l => l.text.includes('테스트'))));
ok('맨 앞 빈 줄 제거', () => assert.ok(C.parseLRC('[00:01.00]\n[00:03.00]a')[0].text === 'a'));

console.log('[findIndex / windowSlots]');
const lines = [1, 2, 3, 4, 5, 6].map(n => ({ time: n * 10, text: 'L' + n }));
ok('첫 줄 이전 = -1', () => assert.strictEqual(C.findIndex(lines, 5), -1));
ok('경계값 포함', () => assert.strictEqual(C.findIndex(lines, 30), 2));
ok('마지막 이후', () => assert.strictEqual(C.findIndex(lines, 999), 5));
ok('전주: ♪ + 다음 2줄', () => assert.deepStrictEqual(C.windowSlots(lines, -1).map(s => s.text), ['', '', '♪', 'L1', 'L2']));
ok('중간: 2+1+2', () => assert.deepStrictEqual(C.windowSlots(lines, 3).map(s => s.text), ['L2', 'L3', 'L4', 'L5', 'L6']));
ok('끝: 다음 줄 비움', () => assert.deepStrictEqual(C.windowSlots(lines, 5).map(s => s.text), ['L4', 'L5', 'L6', '', '']));
ok('빈 가사 줄 → ♪', () => assert.strictEqual(C.windowSlots([{ time: 0, text: 'a' }, { time: 1, text: '' }], 1)[2].text, '♪'));

console.log('[제목/아티스트 정리]');
ok('MV 괄호 제거', () => assert.ok(C.titleVariants('Song Name (Official Music Video)', 'X').includes('Song Name')));
ok('feat 제거', () => assert.ok(C.titleVariants('Song (feat. Someone)', 'X').includes('Song')));
ok('따옴표 제목 추출', () => assert.ok(C.titleVariants("가수(Singer) '노래 제목' MV", '채널').includes('노래 제목')));
ok('아티스트 - 제목', () => assert.ok(C.titleVariants('Band - Track [Lyrics]', 'Band').includes('Track')));
ok('일반 괄호 유지', () => assert.strictEqual(C.titleVariants('Song (Acoustic)', 'X')[0], 'Song (Acoustic)'));
ok('- Topic 제거', () => assert.strictEqual(C.cleanArtist('Band - Topic'), 'Band'));
ok('첫 아티스트', () => assert.strictEqual(C.firstArtist('A & B, C'), 'A'));


console.log('[앨범커버 색상 · 글자색]');
function img(colors) { // colors: [[r,g,b,weight],...] → 40x40 RGBA
  const N = 1600, d = new Uint8ClampedArray(N * 4); let p = 0;
  const tot = colors.reduce((s, c) => s + c[3], 0);
  for (const c of colors) { const cnt = Math.round(N * c[3] / tot); for (let k = 0; k < cnt && p < N; k++, p++) { d[p*4]=c[0]; d[p*4+1]=c[1]; d[p*4+2]=c[2]; d[p*4+3]=255; } }
  return d;
}
const hexToRgb = h => [1,3,5].map(i => parseInt(h.slice(i, i+2), 16));
const R = C.PALETTE_RULES;
let P = C.computePalette(img([[250,250,250,1]]));
ok('흰 커버 → 검은 글씨', () => assert.strictEqual(P.fg, 'dark'));
P = C.computePalette(img([[255,236,90,6],[255,255,255,4]]));
ok('노랑+흰색 커버 → 검은 글씨, 모든 색 휘도 ≥ 0.22', () => { assert.strictEqual(P.fg, 'dark'); assert.ok(P.stops.every(h => C.relLum(hexToRgb(h)) >= R.DARK_MIN - 0.005)); });
P = C.computePalette(img([[20,24,70,7],[120,30,60,3]]));
ok('남색+자주 커버 → 흰 글씨, 모든 색 휘도 ≤ 0.16', () => { assert.strictEqual(P.fg, 'light'); assert.ok(P.stops.every(h => C.relLum(hexToRgb(h)) <= R.LIGHT_MAX + 0.005)); });
P = C.computePalette(img([[30,80,200,7],[255,140,0,3]]));
ok('가장 많이 나온 색이 첫 번째(커버 쪽)', () => { const c = hexToRgb(P.stops[0]); assert.ok(c[2] > c[0]); });
ok('배경 평균 휘도 0.17 → 흰 글씨 / 0.19 → 검은 글씨 (기준 0.179)', () => {
  const g = L => { let lo=0,hi=255; for(let k=0;k<30;k++){const m=(lo+hi)/2; if(C.relLum([m,m,m])<L) lo=m; else hi=m;} return Math.round(hi); };
  const A = C.computePalette(img([[g(0.08),g(0.08),g(0.08),1],[g(0.26),g(0.26),g(0.26),1]]));
  const B = C.computePalette(img([[g(0.10),g(0.10),g(0.10),1],[g(0.28),g(0.28),g(0.28),1]]));
  assert.ok(Math.abs(A.meanL - 0.17) < 0.006 && Math.abs(B.meanL - 0.19) < 0.006, A.meanL + ' / ' + B.meanL);
  assert.strictEqual(A.fg, 'light'); assert.strictEqual(B.fg, 'dark');
});
// 무작위 2000개 커버로 대비 검증
let minLight = 99, minDark = 99, nLight = 0, nDark = 0, rnd = 12345;
const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let t = 0; t < 2000; t++) {
  const k = 1 + Math.floor(rand() * 3), cols = [];
  for (let j = 0; j < k; j++) cols.push([rand()*255|0, rand()*255|0, rand()*255|0, 1 + rand()*5]);
  const pal = C.computePalette(img(cols));
  if (pal.fg === 'light') { nLight++; minLight = Math.min(minLight, pal.minContrast); } else { nDark++; minDark = Math.min(minDark, pal.minContrast); }
}
ok(`무작위 2000개: 흰 글씨 ${nLight}개 최소 대비 ${minLight}:1 (≥5.0)`, () => assert.ok(minLight >= 4.95));
ok(`무작위 2000개: 검은 글씨 ${nDark}개 최소 대비 ${minDark}:1 (≥4.5)`, () => assert.ok(minDark >= 4.5));
ok('그라데이션 CSS 생성', () => assert.ok(C.gradientCss({ stops: ['#111111', '#222222', '#333333'] }).startsWith('linear-gradient(115deg, #111111 0%')));
ok('작은 썸네일 주소 → 큰 이미지', () => assert.strictEqual(C.upgradeArtUrl('https://lh3.googleusercontent.com/abc=w60-h60-l90-rj'), 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj'));
ok('이미 큰 주소는 유지', () => assert.strictEqual(C.upgradeArtUrl('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj'), 'https://lh3.googleusercontent.com/abc=w544-h544-l90-rj'));



console.log('[가수 이름 비교 · 가사 형식 변환]');
ok('허각 = Huh Gak (한글↔영문)', () => assert.ok(C.artistOk('허각', '언제나', 'Huh Gak')));
ok('허각 ≠ 김원준 / Kim Won Jun', () => assert.ok(!C.artistOk('허각', '언제나', '김원준') && !C.artistOk('허각', '언제나', 'Kim Won Jun')));
ok('박효신 = Park Hyo Shin, 이적 = Lee Juck, 성시경 = Sung Si Kyung', () => assert.ok(C.artistOk('박효신', 'x', 'Park Hyo Shin') && C.artistOk('이적', 'x', 'Lee Juck') && C.artistOk('성시경', 'x', 'Sung Si Kyung')));
ok('성시경 ≠ 신승훈, Coldplay ≠ The Cold War Kids', () => assert.ok(!C.artistOk('성시경', 'x', '신승훈') && !C.artistOk('Coldplay', 'Yellow', 'The Cold War Kids')));
ok('채널명(HYBE LABELS) 영상 → 제목 속 가수 이름(BTS)으로 확인', () => assert.ok(C.artistOk('HYBE LABELS', "BTS (방탄소년단) 'Butter' Official MV", 'BTS')));
ok('여러 가수 / 괄호 표기', () => assert.ok(C.artistOk('허각, 정은지', 'x', 'Huh Gak & Jung Eun Ji') && C.artistOk('아이유', 'x', 'IU (아이유)')));
ok('YouTube Music 싱크 가사 → LRC (♪는 빈 줄)', () => assert.strictEqual(C.timedToLrc([{ t: 1.5, text: '하나' }, { t: 62.25, text: '♪' }]), '[00:01.50]하나\n[01:02.25]'));
ok('가사 글 정리 (빈 줄·[Chorus] 제거)', () => assert.deepStrictEqual(C.plainLines('하나\n\n[Chorus]\n 둘 \n'), ['하나', '둘']));
ok('AI 타이밍 + 원래 가사 글 (줄 수 같을 때만 교체)', () => {
  assert.strictEqual(C.applyKnownText('[00:01.00]하나아\n[00:03.00]둘', ['하나', '둘']), '[00:01.00]하나\n[00:03.00]둘');
  assert.strictEqual(C.applyKnownText('[00:01.00]하나', ['하나', '둘']), '[00:01.00]하나');
});

console.log('[가사 글 비교]');
{
  const ko = '너를 바라보다 하루가 다 가고\n멀리 있어도 나는 여기 있어\n언제나 그 자리에서 기다릴게';
  const pairs = [
    ['같은 가사, 띄어쓰기·문장부호 다름', ko, '너를 바라보다, 하루가 다가고\n멀리 있어도… 나는 여기있어\n언제나 그 자리에서 기다릴게!', true],
    ['같은 가사, 몇 단어 다름(받아쓰기 차이)', ko, '너를 바라보며 하루가 다 가고\n멀리 있어도 난 여기 있어\n언제나 이 자리에서 기다릴게', true],
    ['같은 가사, 한 줄 빠짐', ko, '너를 바라보다 하루가 다 가고\n멀리 있어도 나는 여기 있어', true],
    ['영어 번역', ko, 'Looking at you the whole day passes\nEven far away I am here\nI will always wait in that place', false],
    ['로마자 표기', ko, 'neoreul baraboda haruga da gago\nmeolli isseodo naneun yeogi isseo\neonjena geu jarieseo gidarilge', false],
    ['다른 한국어 노래', ko, '사랑했지만 그대를 사랑했지만\n그저 이렇게 멀리서 바라볼 뿐 다가설 수 없어\n지친 그대 곁에 머물고 싶지만', false],
  ];
  const vals = pairs.map(([name, a, b, same]) => [name, C.lyricSimilarity(a, b), same]);
  console.log('    일치도: ' + vals.map(([n, v]) => `${n} ${v.toFixed(2)}`).join(' · '));
  ok(`같은 가사는 ${C.SAME_LYRICS} 이상, 번역·로마자·다른 노래는 미만 (경계와 0.1 이상 차이)`, () => {
    for (const [name, v, same] of vals) assert.ok(same ? v >= C.SAME_LYRICS + 0.1 : v < C.SAME_LYRICS - 0.1, name + ' ' + v);
  });
  ok('한글 비율 (한글 제목 곡의 번역본 거르기)', () => { assert.ok(C.hangulRatio(ko) > 0.9); assert.strictEqual(C.hangulRatio('I keep looking'), 0); assert.ok(C.hangulRatio('너를 baby 바라보다') > 0.5); assert.strictEqual(C.hangulRatio('[00:01.00]'), -1); });
  ok('싱크 시각에 YouTube Music 가사 글 얹기 (부른 줄 수가 같을 때만, 간주 빈 줄 유지)', () => {
    assert.strictEqual(C.retimeWithText('[00:10.00]Looking at you\n[00:20.00]\n[00:30.00]Far away', ['너를 바라보다', '멀리 있어도']), '[00:10.00]너를 바라보다\n[00:20.00]\n[00:30.00]멀리 있어도');
    assert.strictEqual(C.retimeWithText('[00:10.00]Looking at you', ['너를 바라보다', '멀리 있어도']), null);
  });
}

console.log('[AI 응답 → LRC]');
let A = C.aiToLrc("```\n[00:02.00]첫 줄\n00:06.5 괄호 없는 형식\n[1:10] - 대시 형식\n[00:15.00]\n잡담 줄\n[09:59.00]범위 밖\n```", 120);
ok('여러 형식 정리 + 코드블록 제거 + 범위 밖 제거', () => { assert.strictEqual(A.status, 'synced'); assert.strictEqual(A.synced, '[00:02.00]첫 줄\n[00:06.50]괄호 없는 형식\n[00:15.00]\n[01:10.00]대시 형식'); });
ok('정리된 LRC를 다시 파싱 가능', () => assert.strictEqual(C.parseLRC(A.synced).length, 4));
ok('INSTRUMENTAL → 연주곡', () => assert.deepStrictEqual(C.aiToLrc('INSTRUMENTAL', 100), { status: 'instrumental' }));
ok('형식 없는 응답 → null', () => assert.strictEqual(C.aiToLrc('Sorry, I cannot help.', 100), null));

// ---------- background 검색 전략 ----------
const DB = [
  { id: 1, trackName: 'Clean Song', artistName: 'Test Artist', albumName: 'Album A', duration: 200, syncedLyrics: '[00:01.00]a', plainLyrics: 'a' },
  { id: 2, trackName: '노래 제목', artistName: '가수', albumName: '앨범', duration: 180, syncedLyrics: '[00:01.00]노래 가사', plainLyrics: '노래 가사' },
  { id: 3, trackName: 'Long Intro', artistName: 'Band', albumName: 'X', duration: 240, syncedLyrics: '[00:01.00]c', plainLyrics: 'c' },
  { id: 4, trackName: 'Plain Only', artistName: 'Band', albumName: 'X', duration: 150, syncedLyrics: null, plainLyrics: 'p' },
  { id: 5, trackName: 'Instr', artistName: 'Band', albumName: 'X', duration: 100, instrumental: true, syncedLyrics: null, plainLyrics: null },
  { id: 6, trackName: '언제나', artistName: '김원준', albumName: 'K', duration: 240, syncedLyrics: '[00:10.00]김원준 가사', plainLyrics: '김원준 가사' },
  { id: 7, trackName: '언제나', artistName: 'Huh Gak', albumName: 'H', duration: 244, syncedLyrics: null, plainLyrics: '허각 가사 첫 줄\n허각 가사 둘째 줄' },
  { id: 10, trackName: '바라보기', artistName: 'Singer B', albumName: 'E', duration: 250, syncedLyrics: '[00:10.00]I keep looking at you\n[00:14.00]Even if you are far away', plainLyrics: 'I keep looking at you' },
  { id: 11, trackName: '바라보기', artistName: '가수B', albumName: 'K', duration: 252, syncedLyrics: '[00:10.20]너를 바라보다\n[00:14.10]멀리 있어도', plainLyrics: '너를 바라보다\n멀리 있어도' },
  { id: 12, trackName: '혼자 보기', artistName: '가수C', albumName: 'E', duration: 200, syncedLyrics: '[00:10.00]Looking alone\n[00:14.00]In the night', plainLyrics: 'Looking alone' },
  { id: 9, trackName: '나를 잊지 말아요', artistName: 'Huh Gak', albumName: 'H', duration: 200, syncedLyrics: '[00:05.00]허각 싱크', plainLyrics: 'x' },
];
const n = s => String(s || '').toLowerCase().replace(/\s+/g, '');
let NET_DOWN = false, CALLS = [];
async function mockFetch(url) {
  if (NET_DOWN) throw new TypeError('Failed to fetch');
  const u = new URL(url); CALLS.push(u.pathname + u.search);
  const p = Object.fromEntries(u.searchParams);
  let res;
  if (u.pathname === '/api/get') {
    res = DB.find(r => n(r.trackName) === n(p.track_name) && n(r.artistName) === n(p.artist_name) && Math.abs(r.duration - +p.duration) <= 2);
    if (!res) return { ok: false, status: 404, json: async () => ({}) };
  } else {
    res = DB.filter(r => (p.q ? n(p.q).includes(n(r.trackName)) : n(r.trackName).includes(n(p.track_name))) && (!p.artist_name || n(r.artistName).includes(n(p.artist_name))));
  }
  return { ok: true, status: 200, json: async () => res };
}
const listeners = [];
let STORE = {}, OPENED = 0, TABS = [], GEM = { calls: [], mode: {} };
let SENT = [];
function sse(text) {
  const evs = [{ candidates: [{ content: { parts: [{ text: '생각 중…', thought: true }] } }] }];
  for (let i = 0; i < text.length; i += 7) evs.push({ candidates: [{ content: { parts: [{ text: text.slice(i, i + 7) }] } }] });
  const all = evs.map(e => 'data: ' + JSON.stringify(e) + '\r\n\r\n').join('');
  const bytes = new TextEncoder().encode(all);
  let pos = 0;
  return new ReadableStream({ pull(c) { if (pos >= bytes.length) { c.close(); return; } c.enqueue(bytes.slice(pos, pos + 23)); pos += 23; } });
}
async function gemFetch(url, opts) {
  const u = new URL(url);
  if (/\/v1beta\/models$/.test(u.pathname)) { // 모델 목록 (연결 테스트 1단계: 키 확인)
    GEM.calls.push({ list: true, key: opts.headers['x-goog-api-key'] });
    const ok = opts.headers['x-goog-api-key'] === 'GOODKEY' || opts.headers['x-goog-api-key'] === 'AQ.Ab8RN6GOOD';
    return { ok, status: ok ? 200 : 400, json: async () => (ok ? { models: [{ name: 'models/gemini-flash-latest' }] } : { error: { message: 'API key not valid. Please pass a valid API key.' } }) };
  } const model = decodeURIComponent(u.pathname.split('/models/')[1].split(':')[0]);
  const stream = u.pathname.includes(':streamGenerateContent') && u.searchParams.get('alt') === 'sse';
  const body = JSON.parse(opts.body); const key = opts.headers['x-goog-api-key'] === 'AQ.Ab8RN6GOOD' ? 'GOODKEY' : opts.headers['x-goog-api-key'];
  const hasVideo = body.contents[0].parts.some(p => p.file_data);
  const gc = body.generationConfig || {};
  const prompt = body.contents[0].parts.map(p => p.text || '').join('');
  GEM.calls.push({ model, stream, low: !!gc.mediaResolution, think0: !!(gc.thinkingConfig && gc.thinkingConfig.thinkingBudget === 0), level: gc.thinkingConfig && gc.thinkingConfig.thinkingLevel, hasVideo, prompt, uri: hasVideo ? body.contents[0].parts[0].file_data.file_uri : null });
  const j = (status, obj) => ({ ok: status === 200, status, json: async () => obj });
  if (key !== 'GOODKEY') return j(400, { error: { message: 'API key not valid. Please pass a valid API key.' } });
  const m = GEM.mode[model];
  if (m === 429) return j(429, { error: { message: 'Resource has been exhausted' } });
  if (m === 404) return j(404, { error: { message: 'models/x is not found' } });
  if (m === 'nolow' && body.generationConfig && body.generationConfig.mediaResolution) return j(400, { error: { message: 'Invalid JSON payload: unknown field media_resolution' } });
  if (m === 'nolevel' && body.generationConfig && body.generationConfig.thinkingConfig && body.generationConfig.thinkingConfig.thinkingLevel) return j(400, { error: { message: 'Invalid JSON payload received. Unknown name "thinkingLevel"' } });
  if (m === 'private') return j(400, { error: { message: 'The YouTube video is private or unavailable' } });
  if (!hasVideo) return j(200, { candidates: [{ content: { parts: [{ text: 'OK' }] } }] });
  const align = prompt.includes('Lyrics, in order');
  const text = m === 'garbage' ? 'I cannot transcribe this.' : m === 'instr' ? 'INSTRUMENTAL'
    : align ? '[00:02.10]첫 줄 (조금 다르게)\n[00:05.40]둘째 줄\n[00:09.80]셋째 줄\n' : '[00:01.00]가사 하나\n[00:04.00]가사 둘\n';
  if (stream) return { ok: true, status: 200, body: sse(text), json: async () => ({}) };
  return j(200, { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text }] } }] });
}
const ctx = { URL, console, setTimeout, clearTimeout, AbortSignal, AbortController, TextDecoder,
  fetch: (url, opts) => (String(url).includes('generativelanguage') ? gemFetch(url, opts) : mockFetch(url, opts)),
  navigator: { language: 'ko-KR' },
  chrome: { runtime: { onMessage: { addListener: f => listeners.push(f) }, openOptionsPage: async () => { OPENED++; }, getManifest: () => ({ version: '1.8.1' }), getURL: (f) => 'chrome-extension://test/' + f },
            windows: { getAll: async () => [{ id: 1, focused: true }], update: async () => {}, create: async () => {} },
            storage: { local: { get: async () => STORE, set: async (o) => { Object.assign(STORE, o); } }, onChanged: { addListener() {} } }, action: { onClicked: { addListener() {} } },
            tabs: { sendMessage: (tabId, m) => { SENT.push(m); }, get: async (id) => ({ id, index: 0, windowId: 1 }), create: async (a) => { if (/options\.html$/.test(a.url)) OPENED++; TABS.push(a); return { id: 99, windowId: a.windowId || 1 }; } } } };
ctx.self = ctx;
ctx.importScripts = (...fs_) => fs_.forEach((f) => vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx));
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx);
const ask = track => new Promise(r => { CALLS = []; for (const l of listeners) l({ type: 'findLyrics', track }, {}, r); });
const askMsg = msg => new Promise(r => { GEM.calls = []; SENT = []; for (const l of listeners) l(msg, { tab: { id: 7 } }, r); });
const T = { title: '곡', artist: '가수', duration: 120, videoId: 'abc123' };

(async () => {
  console.log('[background 검색]');
  let r = await ask({ title: 'Clean Song', artist: 'Test Artist', album: 'Album A', duration: 200.4 });
  ok('정확 매칭 → synced, 경고 없음, 1회 호출', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.warn, ''); assert.strictEqual(CALLS.length, 1); });

  r = await ask({ title: "가수(Singer) '노래 제목' MV", artist: 'SOME LABEL', album: '', duration: 181 });
  ok('MV 제목 + 채널명 아티스트 → 찾음, 아티스트 경고 문구 없음', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.meta.id, 2); assert.ok(!r.warn.includes('아티스트')); });

  r = await ask({ title: 'Long Intro', artist: 'Band', album: 'X', duration: 247 });
  ok('길이 7초 차이 → synced + 길이 경고', () => { assert.strictEqual(r.status, 'synced'); assert.ok(r.warn.includes('7초')); });

  r = await ask({ title: 'Long Intro', artist: 'Band', album: 'X', duration: 280 });
  ok('길이 40초 차이 → 버림', () => assert.notStrictEqual(r.status, 'synced'));

  r = await ask({ title: 'Plain Only', artist: 'Band', album: 'X', duration: 150 });
  ok('일반 가사만 → plain + 가사 글 전달', () => { assert.strictEqual(r.status, 'plain'); assert.strictEqual(r.plain, 'p'); });

  r = await ask({ title: 'Instr', artist: 'Band', album: 'X', duration: 100 });
  ok('연주곡 → instrumental', () => assert.strictEqual(r.status, 'instrumental'));

  r = await ask({ title: 'Nothing Here', artist: 'Nobody', album: '', duration: 120 });
  ok('없음 → notfound, 호출 10회 이하', () => { assert.strictEqual(r.status, 'notfound'); assert.ok(CALLS.length <= 10); });


  r = await ask({ title: '언제나', artist: '허각', album: '', duration: 245 });
  ok('허각 "언제나" → 김원준 "언제나" 싱크 가사를 쓰지 않고, 허각(Huh Gak) 가사 글을 돌려줌', () => { assert.strictEqual(r.status, 'plain'); assert.ok(r.plain.includes('허각 가사')); assert.ok(!JSON.stringify(r).includes('김원준')); });
  r = await ask({ title: '나를 잊지 말아요', artist: '허각', album: '', duration: 200 });
  ok('한글 가수명으로 영문 표기(Huh Gak) 싱크 가사 찾기', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.meta.id, 9); });
  r = await ask({ title: '언제나', artist: '김원준', album: '', duration: 240 });
  ok('김원준 "언제나" → 김원준 가사', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.meta.id, 6); });
  r = await ask({ title: '바라보기', artist: '가수B', album: '', duration: 250 });
  ok('한글 제목 "바라보기" → 길이가 더 가까운 영어 번역본 대신 한글 가사', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.meta.id, 11); });
  r = await ask({ title: '혼자 보기', artist: '가수C', album: '', duration: 200 });
  ok('한글 제목인데 영어 가사만 있음 → 쓰지 않음 (AI로 넘어감)', () => assert.strictEqual(r.status, 'notfound'));
  NET_DOWN = true;
  r = await ask({ title: 'Net Test', artist: 'X', album: '', duration: 100 });
  ok('네트워크 오류 → error + retry', () => { assert.strictEqual(r.status, 'error'); assert.strictEqual(r.retry, true); });
  NET_DOWN = false;
  r = await ask({ title: 'Net Test', artist: 'X', album: '', duration: 100 });
  ok('오류 결과는 캐시하지 않음', () => assert.ok(CALLS.length > 0));


  console.log('[AI 가사 (Gemini) 요청]');
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('API 키 없음 → nokey + 설정 창 열기', () => { assert.strictEqual(r.status, 'nokey'); assert.strictEqual(OPENED, 1); assert.strictEqual(GEM.calls.length, 0); });
  STORE = { geminiKey: 'BADKEY' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('잘못된 키 → 한 번만 시도하고 키 오류 안내', () => { assert.strictEqual(r.status, 'error'); assert.ok(r.message.includes('키가 올바르지')); assert.strictEqual(GEM.calls.length, 1); });
  STORE = { geminiKey: 'GOODKEY' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('정상 → 스트리밍 요청, YouTube 주소, 저해상도 + 생각 최소(minimal), 생각(thought) 부분 제외하고 LRC', () => {
    assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.synced, '[00:01.00]가사 하나\n[00:04.00]가사 둘');
    const c = GEM.calls[0];
    assert.ok(c.stream && c.low && c.level === 'minimal'); assert.strictEqual(c.uri, 'https://www.youtube.com/watch?v=abc123'); assert.strictEqual(r.model, 'gemini-flash-latest'); });
  ok('만들어지는 대로 화면에 부분 결과 전송 (줄이 늘어날 때마다)', () => {
    assert.strictEqual(SENT.length, 2); assert.strictEqual(SENT[0].type, 'aiPartial'); assert.strictEqual(SENT[0].synced, '[00:01.00]가사 하나'); assert.strictEqual(SENT[1].synced.split('\n').length, 2); });
  r = await askMsg({ type: 'aiLyrics', track: T, known: ['첫 줄', '둘째 줄', '셋째 줄'], jobKey: 'k' });
  ok('가사 글이 있으면 타이밍만 요청하고, 결과에 원래 가사 글을 덮어씀', () => {
    assert.ok(GEM.calls[0].prompt.includes('1. 첫 줄') && GEM.calls[0].prompt.includes('Lyrics, in order'));
    assert.strictEqual(r.mode, 'align'); assert.strictEqual(r.synced, '[00:02.10]첫 줄\n[00:05.40]둘째 줄\n[00:09.80]셋째 줄');
    assert.strictEqual(SENT[0].total, 3); assert.strictEqual(SENT[0].jobKey, 'k'); });
  GEM.mode = { 'gemini-flash-latest': 429 };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('사용량 초과(429) → 다음 모델(gemini-2.5-flash)로 자동 전환', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.model, 'gemini-2.5-flash'); });
  GEM.mode = { 'gemini-flash-latest': 'nolow' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('빠른 설정(저해상도)을 모르는 모델 → 기본 설정으로 같은 모델 재시도', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(GEM.calls.length, 5); const c = GEM.calls[4]; assert.ok(!c.low && !c.think0 && !c.level); assert.strictEqual(c.model, 'gemini-flash-latest'); });
  STORE = { geminiKey: 'GOODKEY' }; GEM.mode = { 'gemini-flash-latest': 'nolevel' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('thinkingLevel을 모르는 모델(2.5 계열) → thinkingBudget 0으로 재시도', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(GEM.calls.length, 3); assert.ok(GEM.calls[2].think0 && GEM.calls[2].low && !GEM.calls[2].level); });
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('통한 설정을 기억 → 다음 요청은 거절 없이 한 번에', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(GEM.calls.length, 1); assert.ok(GEM.calls[0].think0); });
  STORE = { geminiKey: 'GOODKEY' };
  GEM.mode = { 'gemini-flash-latest': 429, 'gemini-2.5-flash': 429, 'gemini-flash-lite-latest': 429 };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('모든 모델 사용량 초과 → 무료 사용량 안내', () => { assert.strictEqual(r.status, 'error'); assert.ok(r.message.includes('무료 사용량')); });
  GEM.mode = { 'gemini-flash-latest': 'private' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('비공개 영상 → 공개 영상만 가능 안내 (다른 모델 시도 안 함)', () => { assert.ok(r.message.includes('공개된 YouTube')); assert.strictEqual(GEM.calls.length, 1); });
  GEM.mode = { 'gemini-flash-latest': 'instr' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('연주곡 응답 → instrumental', () => assert.strictEqual(r.status, 'instrumental'));
  GEM.mode = { 'gemini-flash-latest': 'garbage' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('첫 모델 응답이 형식에 안 맞으면 → 다음 모델로', () => { assert.strictEqual(r.status, 'synced'); assert.strictEqual(r.model, 'gemini-2.5-flash'); });
  GEM.mode = { 'gemini-flash-latest': 'garbage', 'gemini-2.5-flash': 'garbage', 'gemini-flash-lite-latest': 'garbage' };
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('모든 모델 응답이 형식에 안 맞으면 → 다시 시도 안내', () => { assert.strictEqual(r.status, 'error'); assert.ok(r.message.includes('읽지 못했')); });
  STORE = { geminiKey: 'GOODKEY', geminiModel: 'my-custom-model' }; GEM.mode = {};
  r = await askMsg({ type: 'aiLyrics', track: T });
  ok('설정한 모델을 먼저 사용', () => assert.strictEqual(GEM.calls[0].model, 'my-custom-model'));
  r = await askMsg({ type: 'geminiTest' });
  ok('연결 테스트: ① 모델 목록으로 키 확인 → ② 글자만 보내는 짧은 요청(생각 최소) 성공', () => { assert.ok(r.ok); assert.ok(GEM.calls[0].list); assert.ok(!GEM.calls[1].hasVideo && GEM.calls[1].level === 'minimal'); });
  STORE = { geminiKey: '  "AQ.Ab8RN6GOOD"\n' };
  r = await askMsg({ type: 'geminiTest' });
  ok('AQ.로 시작하는 새 형식 키도 사용 (붙여넣을 때 섞인 따옴표·공백·줄바꿈 제거)', () => { assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(GEM.calls[0].key, 'AQ.Ab8RN6GOOD'); });
  STORE = { geminiKey: 'BADKEY' };
  r = await askMsg({ type: 'geminiTest' });
  ok('틀린 키 → 1단계에서 바로 실패, 생성 요청 없음, Google 오류 문구 함께 표시', () => { assert.ok(!r.ok); assert.strictEqual(r.step, 1); assert.strictEqual(GEM.calls.length, 1); assert.ok(/올바르지 않아요/.test(r.message) && /API key not valid/.test(r.message)); });
  STORE = { geminiKey: 'GOODKEY' }; GEM.mode = { 'gemini-flash-latest': 404 };
  r = await askMsg({ type: 'geminiTest' });
  ok('첫 모델이 없으면(404) 다음 모델로 연결 테스트', () => { assert.ok(r.ok); assert.strictEqual(r.model, 'gemini-2.5-flash'); });
  GEM.mode = {};
  console.log('[화면 언어]');
  {
    const ictx = { navigator: { language: 'ko-KR' } }; ictx.globalThis = ictx;
    vm.createContext(ictx);
    for (const f of ['i18n-dict.js', 'i18n.js']) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ictx);
    const I = ictx.YTM5I18n;
    const keys = require('./i18n_keys.js')(EXT);
    const dict = new Map(ictx.YTM5I18nEntries.map((e) => [e[0], e]));
    const missing = keys.filter((k) => !dict.has(k));
    ok(`코드의 한국어 문장 ${keys.length}개 모두 번역 사전에 있음`, () => assert.deepStrictEqual(missing, []));
    const bad = [];
    for (const e of ictx.YTM5I18nEntries) {
      if (e.length !== 5 || e.some((x) => typeof x !== 'string' || !x)) { bad.push('빈칸: ' + e[0]); continue; }
      const ph = (x) => (x.match(/\{\w+\}/g) || []).sort().join(','), tags = (x) => (x.match(/<\/?[a-z]+/g) || []).sort().join(',');
      for (let i = 1; i < 5; i++) {
        if (ph(e[i]) !== ph(e[0])) bad.push(`자리표시 다름(${i}): ${e[0]}`);
        if (tags(e[i]) !== tags(e[0])) bad.push(`태그 다름(${i}): ${e[0]}`);
        if (/[\uac00-\ud7a3]/.test(e[i])) bad.push(`한국어 남음(${i}): ${e[0]}`);
      }
    }
    ok('영어·스페인어·일본어·중국어 번역이 모두 있고, {값} 자리와 HTML 태그가 원문과 같음', () => assert.deepStrictEqual(bad, []));
    ok('사전에 쓰이지 않는 문장 없음', () => { const ks = new Set(keys); const extra = [...ictx.YTM5I18nEntries].map((e) => e[0]).filter((k) => !ks.has(k)); assert.strictEqual(extra.length, 0, extra.join(' | ')); });
    I.setLang('ja');
    ok('언어 바꾸기 + {값} 채우기', () => { assert.strictEqual(I.T('연결 성공 ({model}, {s}초)', { model: 'm', s: 1.5 }), '接続成功 (m, 1.5秒)'); assert.strictEqual(I.T('없는 문장'), '없는 문장'); });
    ok('자동 = 브라우저 언어 (지원 안 하면 영어)', () => { ictx.navigator.language = 'es-ES'; assert.strictEqual(I.setLang('auto'), 'es'); ictx.navigator.language = 'fr-FR'; assert.strictEqual(I.setLang('auto'), 'en'); ictx.navigator.language = 'zh-CN'; assert.strictEqual(I.setLang('auto'), 'zh'); });
    ok('버전 비교 (업데이트 확인)', () => { assert.ok(C.versionNewer('1.10.0', '1.9.2')); assert.ok(!C.versionNewer('1.8.0', '1.8.0')); assert.ok(!C.versionNewer('1.7.9', '1.8.0')); });
  }
  console.log('[노래방 모드 음 높이]');
  {
    const pctx = {}; pctx.globalThis = pctx; vm.createContext(pctx);
    vm.runInContext(fs.readFileSync(path.join(EXT, 'pitch-core.js'), 'utf8'), pctx);
    const PZ = pctx.YTM5Pitch;
    const sr = 16000, buf = new Float32Array(1024);
    for (const f of [98, 220, 440, 880]) {
      for (let i = 0; i < buf.length; i++) { let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * i / sr) / h; buf[i] = v * 0.3; }
      const r = PZ.yin(buf, sr);
      ok(`목소리 음 높이(YIN) ${f}Hz → ${r.f0.toFixed(1)}Hz (오차 10센트 이내)`, () => assert.ok(Math.abs(1200 * Math.log2(r.f0 / f)) < 10));
    }
    buf.fill(0);
    ok('조용하면 음 없음', () => assert.strictEqual(PZ.yin(buf, sr).f0, 0));
    ok('옥타브 무시 차이 · 옥타브 옮기기 · 음 이름', () => {
      assert.ok(Math.abs(PZ.chromaDiff(57, 69)) < 1e-9); assert.strictEqual(PZ.chromaDiff(60, 69), 3); assert.strictEqual(PZ.chromaDiff(68, 57), -1);
      assert.strictEqual(PZ.foldNear(57, 69), 69); assert.ok(Math.abs(PZ.foldNear(45.4, 69) - 69.4) < 1e-9);
      assert.strictEqual(PZ.noteName(69), 'A4'); assert.strictEqual(PZ.noteName(60), 'C4');
    });
    const st = PZ.makeStats();
    st.addMelody(true, true); st.addMelody(true, false); st.addMelody(false, true);
    st.addMic(57, 69); st.addMic(58.8, 69); st.addMic(60, 0);
    ok('측정값: 원곡 멜로디 검출률(노래 부분만) · 음정 일치율(둘 다 소리 있을 때, ±1반음)', () => { assert.strictEqual(st.detectRate(), 0.5); assert.strictEqual(st.matchRate(), 0.5); assert.strictEqual(st.s.micFrames, 3); });
    const nt = PZ.makeNotes();
    const seq = [];
    for (let t = 0; t < 0.6; t += 0.04) seq.push([t, 69 + 0.25 * Math.sin(t * 30)]); // 비브라토가 있는 A4
    for (let t = 0.6; t < 0.64; t += 0.04) seq.push([t, 70.2]);                       // 한 칸짜리 튐
    for (let t = 0.64; t < 1.0; t += 0.04) seq.push([t, 69]);
    for (let t = 1.0; t < 1.5; t += 0.04) seq.push([t, 72.1]);                        // C5로 이동
    for (let t = 1.5; t < 1.7; t += 0.04) seq.push([t, 0]);
    for (const [t, m] of seq) nt.push(t, m);
    nt.flush();
    ok('음표로 묶기: 비브라토·한 칸 튐은 한 음, 높이가 바뀌면 새 음 → A4(0~1초), C5(1~1.5초)', () => {
      assert.strictEqual(nt.notes.length, 2, JSON.stringify(nt.notes));
      assert.strictEqual(nt.notes.map((n) => n.midi).join(','), '69,72');
      assert.ok(Math.abs(nt.notes[1].t0 - 1.0) < 0.05);
    });
    const note = { t0: 1, t1: 2, midi: 69 };
    const micAt = (f) => { const m = []; for (let t = 0; t < 2.5; t += 0.032) m.push({ t, midi: f(t) }); return m; };
    ok('음표 채점: 정확히 부름 → PERFECT/PERFECT, 한 옥타브 낮게 → 같은 점수', () => {
      const a = PZ.judgeNote(note, micAt((t) => (t >= 1 ? 69.1 : 0)));
      const b = PZ.judgeNote(note, micAt((t) => (t >= 1 ? 57.1 : 0)));
      assert.strictEqual(a.pitch, 'PERFECT'); assert.strictEqual(a.timing, 'PERFECT'); assert.ok(Math.abs(a.score - b.score) < 1e-9);
    });
    ok('음표 채점: 0.6반음 틀림 → GREAT, 2반음 → MISS, 0.25초 늦게 → 박자 GOOD, 안 부름 → MISS', () => {
      assert.strictEqual(PZ.judgeNote(note, micAt((t) => (t >= 1 ? 69.6 : 0))).pitch, 'GREAT');
      assert.strictEqual(PZ.judgeNote(note, micAt((t) => (t >= 1 ? 71 : 0))).pitch, 'MISS');
      assert.strictEqual(PZ.judgeNote(note, micAt((t) => (t >= 1.25 ? 69 : 0))).timing, 'GOOD');
      const z = PZ.judgeNote(note, micAt(() => 0)); assert.strictEqual(z.pitch, 'MISS'); assert.strictEqual(z.score, 0);
    });
    ok('같은 음을 이어 부르는 중이면 박자는 제때로 봄', () => assert.strictEqual(PZ.judgeNote(note, micAt(() => 69)).timing, 'PERFECT'));
    const E = require('./pitch_eval.js');
    const song = E.makeSong(99, { dur: 12, voice: 'female', vocalDb: 0 });
    const r = E.evalMelody(song);
    ok(`합성 노래(보컬 = 반주)에서 원곡 멜로디 옥타브 무시 정확도 ${(100 * r.chroma / r.gtV).toFixed(1)}% (75% 이상)`, () => assert.ok(r.chroma / r.gtV >= 0.75));
    const sc = E.evalScoring(E.makeSong(11, { dur: 20, voice: 'female', vocalDb: 0 }));
    const v = [sc.good.total(), sc.late.total(), sc.semitone.total(), sc.silent.total()];
    ok(`종합 점수 순서: 원곡대로 ${v[0].toFixed(1)} > 0.25초 늦게 ${v[1].toFixed(1)} > 1.5반음 틀림 ${v[2].toFixed(1)} > 안 부름 ${v[3].toFixed(1)}`, () => { assert.ok(v[0] > 95 && v[0] > v[1] && v[1] > v[2] && v[2] >= v[3] && v[3] === 0); });
  }
  console.log(`\n${pass}개 통과${process.exitCode ? ' (실패 있음)' : ''}`);
})();
