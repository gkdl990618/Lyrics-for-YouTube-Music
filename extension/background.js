/*
 * Lyrics for YouTube Music - background (service worker)
 * LRCLIB(https://lrclib.net)에서 싱크 가사를 찾아 content script에 돌려줌
 */
importScripts('i18n-dict.js', 'i18n.js', 'lyrics-core.js');
const C = self.YTM5Core;
const T = self.YTM5I18n.T;
self.YTM5I18n.init();

const API = 'https://lrclib.net/api';
const HEADERS = { 'Lrclib-Client': 'Lyrics-for-YouTube-Music/1.5 (personal use)' };
const MAX_CALLS = 10;
const GOOD_DIFF = 3;   // 재생 시간 차이 3초 이내면 바로 확정
const MAX_DIFF = 12;   // 12초 넘게 차이 나면 다른 버전으로 보고 버림
const memCache = new Map();

const KO_MIN = 0.15; // 한글 제목 곡의 가사에 필요한 최소 한글 비율

async function findLyrics(track) {
  const title = String(track.title || '');
  const album = String(track.album || '');
  const duration = Math.round(track.duration || 0);
  const artist = C.cleanArtist(track.artist);
  const artist1 = C.firstArtist(artist);
  const titles = C.titleVariants(title, artist);
  const koTitle = C.hasHangul(title);

  let calls = 0, okCalls = 0, netErrors = 0;
  const pool = [];
  const seen = new Set();

  async function get(path, params) {
    if (calls >= MAX_CALLS) return null;
    calls++;
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    try {
      const res = await fetch(url.toString(), { headers: HEADERS });
      okCalls++;
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      netErrors++;
      return null;
    }
  }
  // 가수가 다른 곡은 아예 후보에 넣지 않음 (예: 허각 '언제나' ≠ 김원준 '언제나')
  function add(data) {
    const arr = Array.isArray(data) ? data : data ? [data] : [];
    for (const r of arr) {
      if (!r || r.id == null || seen.has(r.id)) continue;
      seen.add(r.id);
      if (!C.artistOk(artist, title, r.artistName)) continue;
      // 한글 제목인데 가사에 한글이 거의 없음 → 영어 번역·로마자 표기본으로 보고 제외
      if (koTitle && !r.instrumental) {
        const hr = C.hangulRatio(r.syncedLyrics || r.plainLyrics || '');
        if (hr >= 0 && hr < KO_MIN) continue;
      }
      pool.push(r);
    }
  }
  function good() {
    const b = C.pickBest(pool, duration);
    return b && (!duration || b.diff <= GOOD_DIFF) ? b : null;
  }
  function meta(r) {
    return { track: r.trackName, artist: r.artistName, album: r.albumName, duration: r.duration, id: r.id };
  }
  function done(b) {
    return {
      status: 'synced',
      synced: b.item.syncedLyrics,
      meta: meta(b.item),
      diff: b.diff,
      warn: b.diff != null && b.diff > GOOD_DIFF ? T('음원 길이가 {n}초 달라 싱크가 어긋날 수 있어요', { n: b.diff }) : '',
    };
  }

  // 1) 정확 매칭 (제목·가수·앨범·길이)
  if (duration) {
    for (const t of titles.slice(0, 2)) {
      const r = await get('/get', { track_name: t, artist_name: artist, album_name: album, duration });
      if (r && r.instrumental && C.artistOk(artist, title, r.artistName) && Math.abs((r.duration || 0) - duration) <= GOOD_DIFF) {
        return { status: 'instrumental', meta: meta(r) };
      }
      add(r);
      const b = good(); if (b) return done(b);
    }
  }
  // 2) 제목 + 가수 검색
  for (const t of titles) {
    add(await get('/search', { track_name: t, artist_name: artist }));
    const b = good(); if (b) return done(b);
  }
  if (artist1 && artist1 !== artist) {
    add(await get('/search', { track_name: titles[titles.length > 1 ? 1 : 0], artist_name: artist1 }));
    const b = good(); if (b) return done(b);
  }
  // 3) 제목 + 가수 자유 검색
  add(await get('/search', { q: `${titles[titles.length > 1 ? 1 : 0]} ${artist1}`.trim() }));
  { const b = good(); if (b) return done(b); }
  // 4) 제목만 검색 — 결과는 가수 이름이 맞는 것만 남김 (한글/영문 표기가 달라 위에서 못 찾은 경우 대비)
  for (const t of titles.slice(-2)) {
    add(await get('/search', { track_name: t }));
    const b = good(); if (b) return done(b);
  }

  if (okCalls === 0 && netErrors > 0) {
    return { status: 'error', message: T('가사 서버(LRCLIB)에 연결할 수 없어요'), retry: true };
  }
  const b = C.pickBest(pool, duration);
  if (b && (!duration || b.diff <= MAX_DIFF)) return done(b);

  // 싱크 가사는 없지만 같은 가수의 가사 글은 있음 → 글만 넘겨서 AI가 타이밍을 맞출 수 있게
  const textSrc = pool.find((r) => r.plainLyrics && !r.instrumental) || pool.find((r) => r.syncedLyrics && !r.instrumental);
  if (textSrc) {
    return { status: 'plain', plain: textSrc.plainLyrics || C.stripLrc(textSrc.syncedLyrics), meta: meta(textSrc) };
  }
  return { status: 'notfound' };
}

// YouTube Music 모바일 클라이언트로 같은 가사 페이지를 다시 요청 (싱크 가사가 이쪽으로만 오는 경우가 있음)
async function ytmTimed(browseId) {
  try {
    const res = await fetch('https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ browseId, context: { client: { clientName: '26', clientVersion: '7.01.05', hl: 'ko' } } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const lines = data && data.contents && data.contents.elementRenderer && data.contents.elementRenderer.newElement &&
      data.contents.elementRenderer.newElement.type && data.contents.elementRenderer.newElement.type.componentType &&
      data.contents.elementRenderer.newElement.type.componentType.model &&
      data.contents.elementRenderer.newElement.type.componentType.model.timedLyricsModel &&
      data.contents.elementRenderer.newElement.type.componentType.model.timedLyricsModel.lyricsData &&
      data.contents.elementRenderer.newElement.type.componentType.model.timedLyricsModel.lyricsData.timedLyricsData;
    if (!Array.isArray(lines) || !lines.length || !lines[0].cueRange) return null;
    return lines.map((l) => ({ t: parseInt(l.cueRange.startTimeMilliseconds, 10) / 1000, text: String(l.lyricLine || '').trim() }));
  } catch (e) {
    return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'ytmTimed' && msg.browseId) {
    ytmTimed(msg.browseId).then((timed) => sendResponse({ timed })).catch(() => sendResponse({ timed: null }));
    return true;
  }
  if (!msg || msg.type !== 'findLyrics' || !msg.track) return;
  const t = msg.track;
  const key = JSON.stringify([t.title, t.artist, Math.round(t.duration || 0)]);
  if (memCache.has(key)) { sendResponse(memCache.get(key)); return; }
  findLyrics(t)
    .then((res) => { if (res.status !== 'error') memCache.set(key, res); sendResponse(res); })
    .catch((e) => sendResponse({ status: 'error', message: String((e && e.message) || e), retry: true }));
  return true; // 비동기 응답
});

// ---------- 앨범커버 색상 추출 ----------
const palCache = new Map();
async function getPalette(url) {
  if (palCache.has(url)) return palCache.get(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const bmp = await createImageBitmap(await res.blob());
  let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  // 유튜브 동영상 썸네일(4:3)은 위아래 검은 띠를 빼고 계산
  if (/ytimg\.com/.test(url) && Math.abs(sw / sh - 4 / 3) < 0.02) { sy = Math.round(sh * 0.125); sh = Math.round(sh * 0.75); }
  const N = 40;
  const cv = new OffscreenCanvas(N, N);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, N, N);
  const pal = C.computePalette(ctx.getImageData(0, 0, N, N).data);
  if (palCache.size > 200) palCache.clear();
  palCache.set(url, pal);
  return pal;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'palette' || !msg.url) return;
  getPalette(msg.url)
    .then((pal) => sendResponse({ ok: true, pal }))
    .catch((e) => sendResponse({ ok: false, message: String((e && e.message) || e) }));
  return true;
});

// ---------- AI 가사 (Google Gemini) ----------
// YouTube 영상 주소를 Gemini에 넘겨 곡 전체를 듣고 줄 단위 타임스탬프가 붙은 가사를 받음
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models/';
const DEFAULT_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest'];
// 생성 설정 (앞에서부터 시도). 생각 단계를 줄일수록 첫 줄이 빨리 나옴
const GEN_CONFIGS = [
  { mediaResolution: 'MEDIA_RESOLUTION_LOW', thinkingConfig: { thinkingLevel: 'minimal' } }, // Gemini 3.x (minimal 지원 모델)
  { mediaResolution: 'MEDIA_RESOLUTION_LOW', thinkingConfig: { thinkingLevel: 'low' } },     // Gemini 3.x (minimal 미지원 모델)
  { temperature: 0.2, mediaResolution: 'MEDIA_RESOLUTION_LOW', thinkingConfig: { thinkingBudget: 0 } }, // Gemini 2.5
  { mediaResolution: 'MEDIA_RESOLUTION_LOW' },
  {},
];

function mmss(t) {
  t = Math.round(t || 0);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
function buildPrompt(track) {
  return [
    'Transcribe the sung lyrics of the attached YouTube music video.',
    `Song title: "${track.title || ''}". Artist: "${track.artist || ''}".` + (track.duration ? ` Duration: ${mmss(track.duration)}.` : ''),
    '',
    'Rules:',
    '- Write the lyrics as they are actually sung, in the original language and script (Korean in Hangul, Japanese in Japanese script, English in English). Do not translate or romanize.',
    '- If you recognize the song, you may use that knowledge only to correct words that are hard to hear.',
    '- Output ONLY lines in LRC format: [mm:ss.xx]lyric text',
    '- The timestamp must be the moment that line starts being sung, measured from the start of the video. Be as precise as possible.',
    '- One short phrase per line, like karaoke subtitles. Include repeated choruses every time they are sung.',
    '- For instrumental breaks longer than 8 seconds, add a line with only the timestamp, e.g. [01:02.50]',
    '- No title, no artist name, no section labels like [Chorus], no notes, no code block.',
    '- If the video has no vocals at all, output exactly: INSTRUMENTAL',
  ].join('\n');
}
// 가사 글은 이미 있을 때: AI는 각 줄이 시작되는 시각만 찾음 (글자 오류 없음, 더 빠름)
function buildAlignPrompt(track, known) {
  return [
    'Listen to the attached music video and find the moment each lyric line below starts being sung.',
    `Song title: "${track.title || ''}". Artist: "${track.artist || ''}".` + (track.duration ? ` Duration: ${mmss(track.duration)}.` : ''),
    '',
    'Lyrics, in order (one line per number):',
    known.map((l, i) => `${i + 1}. ${l}`).join('\n'),
    '',
    'Output ONLY LRC lines, one for every numbered line above, in the same order: [mm:ss.xx]<that line text exactly as given, without the number>',
    '- The timestamp is the moment the first word of the line is heard, measured from the start of the video. Be as precise as possible (0.1 s).',
    '- Repeated lines (choruses) appear several times in the list: give each occurrence its own time.',
    '- If a line is not clearly sung, still output it with your best estimate between its neighbours.',
    '- No other text, no code block.',
  ].join('\n');
}
async function geminiCall(key, model, body, timeoutMs) {
  const res = await fetch(GEMINI + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || 240000),
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* 빈 응답 */ }
  return { ok: res.ok, status: res.status, data };
}
function textOf(data) {
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  return parts.filter((p) => !p.thought).map((p) => p.text || '').join('\n');
}
function friendly(status, msg) {
  msg = msg || '';
  const detail = msg ? ' (' + msg.replace(/\s+/g, ' ').slice(0, 140) + ')' : '';
  if ((status === 400 && /api.?key/i.test(msg)) || status === 401) return T('Gemini API 키가 올바르지 않아요. 설정에서 다시 확인해 주세요') + detail;
  if (status === 403) return T('Gemini API를 쓸 권한이 없어요. API 키를 확인해 주세요') + detail;
  if (status === 429) return T('Gemini 무료 사용량을 다 썼어요. 잠시 후(또는 내일) 다시 시도해 주세요');
  if (status === 400 && /(youtube|video|url|private|unlisted)/i.test(msg)) return T('이 영상은 AI가 열어볼 수 없어요 (공개된 YouTube 영상만 가능)');
  if (status >= 500) return T('Gemini 서버가 잠시 응답하지 않아요. 잠시 후 다시 시도해 주세요');
  if (status === 0) return T('Gemini에 연결하지 못했어요') + detail;
  return T('AI 가사를 만들지 못했어요') + (msg ? detail : ` (HTTP ${status})`);
}
// 붙여넣을 때 섞인 따옴표·공백·줄바꿈 제거 (키 형식은 AIza…, AQ.… 등 여러 가지라 형식은 따지지 않음)
function cleanKey(k) {
  return String(k || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, '');
}
async function getGeminiSettings() {
  const v = await chrome.storage.local.get(['geminiKey', 'geminiModel']);
  const models = [...new Set([String(v.geminiModel || '').trim(), ...DEFAULT_MODELS].filter(Boolean))];
  return { key: cleanKey(v.geminiKey), models };
}

// 스트리밍 요청: 줄이 만들어지는 대로 onText(지금까지의 전체 글) 호출
async function geminiStream(key, model, body, onText, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 240000);
  try {
    const res = await fetch(GEMINI + encodeURIComponent(model) + ':streamGenerateContent?alt=sse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) {
      let data = {};
      try { data = await res.json(); } catch (e) { /* 빈 응답 */ }
      return { ok: false, status: res.status, data };
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        try {
          const ev = JSON.parse(line.slice(5));
          if (ev.error) return { ok: false, status: ev.error.code || 500, data: ev };
          const add = textOf(ev);
          if (add) { text += add; if (onText) onText(text); }
        } catch (e) { /* 조각난 줄은 무시 */ }
      }
      if (done) break;
    }
    return { ok: true, status: 200, text };
  } finally {
    clearTimeout(timer);
  }
}

async function aiLyrics(track, known, tabId, jobKey) {
  const { key, models } = await getGeminiSettings();
  if (!key) {
    let from = null;
    try { if (tabId != null) from = await chrome.tabs.get(tabId); } catch (e) { /* 탭 정보 없음 */ }
    await openOptions(from);
    return { status: 'nokey' };
  }
  if (!track || !track.videoId) return { status: 'error', message: T('영상 주소가 없어요') };
  const align = Array.isArray(known) && known.length >= 2;
  const parts = [
    { file_data: { file_uri: 'https://www.youtube.com/watch?v=' + track.videoId } },
    { text: align ? buildAlignPrompt(track, known) : buildPrompt(track) },
  ];
  // 만들어지는 대로 화면에 보내기 (완성된 줄이 늘어날 때만)
  let sentLines = 0;
  const onText = (text) => {
    if (tabId == null) return;
    const done = text.slice(0, text.lastIndexOf('\n') + 1);
    const out = C.aiToLrc(done, track.duration);
    const n = out && out.status === 'synced' ? out.synced.split('\n').length : 0;
    if (n > sentLines) {
      sentLines = n;
      try { chrome.tabs.sendMessage(tabId, { type: 'aiPartial', jobKey, synced: out.synced, total: align ? known.length : 0 }); } catch (e) { /* 탭 닫힘 */ }
    }
  };
  // 첫 줄이 빨리 나오도록 '생각' 단계를 최소로: Gemini 3 이후는 thinkingLevel, 2.5는 thinkingBudget 0.
  // 모델이 모르는 설정이면(400) 다음 설정으로, 통한 설정은 모델별로 기억해 다음부터 바로 사용
  const remembered = (await chrome.storage.local.get('geminiCfg')).geminiCfg || {};
  let last = { status: 0, msg: '' };
  for (const model of models) {
    const start = Math.max(0, Math.min(GEN_CONFIGS.length - 1, remembered[model] | 0));
    for (let ci = start; ci < GEN_CONFIGS.length; ci++) {
      sentLines = 0;
      let r;
      try {
        r = await geminiStream(key, model, { contents: [{ role: 'user', parts }], generationConfig: GEN_CONFIGS[ci] }, onText);
      } catch (e) {
        last = { status: 0, msg: e && e.name === 'AbortError' ? T('응답 시간 초과') : String((e && e.message) || e) };
        break;
      }
      if (r.ok) {
        if ((remembered[model] | 0) !== ci) { remembered[model] = ci; chrome.storage.local.set({ geminiCfg: remembered }); }
        let out = C.aiToLrc(r.text, track.duration);
        if (out && out.status === 'synced' && align) out.synced = C.applyKnownText(out.synced, known);
        if (out) return Object.assign(out, { model, mode: align ? 'align' : 'transcribe' });
        last = { status: 200, msg: T('AI 응답에서 가사를 읽지 못했어요. 다시 시도해 주세요') };
        break;
      }
      const msg = (r.data && r.data.error && r.data.error.message) || '';
      last = { status: r.status, msg };
      if ((r.status === 400 && /api.?key/i.test(msg)) || r.status === 401 || r.status === 403) {
        return { status: 'error', message: friendly(r.status, msg) };
      }
      if (r.status === 400 && /(youtube|private|unlisted)/i.test(msg)) return { status: 'error', message: friendly(r.status, msg) };
      if (r.status === 400) continue; // 이 모델이 모르는 설정 → 다음 설정으로
      break; // 다음 모델로
    }
  }
  return { status: 'error', message: last.status === 200 ? last.msg : friendly(last.status, last.msg) };
}

// 연결 테스트: ① 키 확인(모델 목록 — 생성 없이 바로 응답) → ② 실제 응답(생각 최소, 짧게).
// 단계마다 testProgress 메시지를 보내 화면에 진행 상황 표시
async function geminiTest(key) {
  const s = await getGeminiSettings();
  const k = cleanKey(key || s.key);
  if (!k) return { ok: false, step: 1, message: T('API 키를 입력해 주세요') };
  const t0 = Date.now();
  const progress = (step, model) => { try { chrome.runtime.sendMessage({ type: 'testProgress', step, model }).catch(() => {}); } catch (e) { /* 받는 곳 없음 */ } };
  progress(1);
  let r;
  try {
    const res = await fetch(GEMINI.replace(/\/$/, '') + '?pageSize=100', { headers: { 'x-goog-api-key': k }, signal: AbortSignal.timeout(12000) });
    let data = {};
    try { data = await res.json(); } catch (e) { /* 빈 응답 */ }
    r = { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, step: 1, message: friendly(0, e && e.name === 'TimeoutError' ? T('응답 시간 초과') : String((e && e.message) || e)) };
  }
  if (!r.ok) return { ok: false, step: 1, message: friendly(r.status, (r.data && r.data.error && r.data.error.message) || '') };
  const keyMs = Date.now() - t0;
  const remembered = (await chrome.storage.local.get('geminiCfg')).geminiCfg || {};
  let last = { status: 0, msg: '' };
  for (const model of s.models) {
    progress(2, model);
    const start = Math.max(0, Math.min(GEN_CONFIGS.length - 1, remembered[model] | 0));
    for (let ci = start; ci < GEN_CONFIGS.length; ci++) {
      try {
        r = await geminiCall(k, model, {
          contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }],
          generationConfig: Object.assign({}, GEN_CONFIGS[ci], { maxOutputTokens: 64 }),
        }, 20000);
      } catch (e) {
        last = { status: 0, msg: e && e.name === 'TimeoutError' ? T('응답 시간 초과') : String((e && e.message) || e) };
        break; // 다음 모델
      }
      if (r.ok) {
        if ((remembered[model] | 0) !== ci) { remembered[model] = ci; chrome.storage.local.set({ geminiCfg: remembered }); }
        return { ok: true, model, ms: Date.now() - t0, keyMs };
      }
      last = { status: r.status, msg: (r.data && r.data.error && r.data.error.message) || '' };
      if (r.status === 401 || r.status === 403) return { ok: false, step: 2, message: friendly(r.status, last.msg) };
      if (r.status === 400 && !/api.?key/i.test(last.msg)) continue; // 이 모델이 모르는 설정 → 다음 설정
      if (r.status === 400) return { ok: false, step: 2, message: friendly(r.status, last.msg) };
      break; // 404(모델 없음)·429·5xx → 다음 모델
    }
  }
  return { ok: false, step: 2, message: friendly(last.status, last.msg) };
}

// 최신 버전 확인 (GitHub Releases)
const REPO = 'gkdl990618/Lyrics-for-YouTube-Music';
async function checkUpdate() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { ok: false, message: T('업데이트 정보를 가져오지 못했어요') + ` (HTTP ${res.status})` };
    const d = await res.json();
    const latest = String(d.tag_name || '').replace(/^v/i, '');
    const cur = chrome.runtime.getManifest().version;
    const zip = (d.assets || []).find((a) => /\.zip$/i.test(a.name || ''));
    return { ok: true, latest, current: cur, newer: C.versionNewer(latest, cur), url: d.html_url || `https://github.com/${REPO}/releases/latest`, zip: zip ? zip.browser_download_url : '' };
  } catch (e) {
    return { ok: false, message: T('업데이트 정보를 가져오지 못했어요') };
  }
}
// 새 탭 열기: PIP 창이 앞에 있을 때도 열리도록 YouTube Music이 있는 크롬 창(일반 창)을 지정하고, 그 창을 앞으로
async function openTab(url, fromTab) {
  const tries = [];
  if (fromTab) tries.push({ url, windowId: fromTab.windowId, index: fromTab.index + 1, openerTabId: fromTab.id });
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const w = wins.find((x) => x.focused) || wins[0];
    if (w) tries.push({ url, windowId: w.id });
  } catch (e) { /* 창 목록 없음 */ }
  for (const arg of tries) {
    try {
      const tab = await chrome.tabs.create(arg);
      try { await chrome.windows.update(tab.windowId, { focused: true }); } catch (e) { /* 앞으로 못 가져와도 탭은 열림 */ }
      return { ok: true };
    } catch (e) { /* 다음 방법 */ }
  }
  try { await chrome.windows.create({ url, focused: true }); return { ok: true }; } // 일반 창이 없으면 새 창
  catch (e) { return { ok: false, message: String((e && e.message) || e) }; }
}
// ---------- 노래방 모드: 마이크 (보이지 않는 확장 프로그램 페이지에서 측정) ----------
let micTab = null; // 권한을 기다리는 YouTube Music 탭
async function hasOffscreen() {
  try {
    const c = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return c.length > 0;
  } catch (e) { return false; }
}
async function micStart(fromTab) {
  try {
    if (!(await hasOffscreen())) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Karaoke mode: measure the pitch the user sings into the microphone' });
    }
  } catch (e) {
    if (!/single offscreen/i.test(String(e && e.message))) return { ok: false, error: 'Offscreen', message: String((e && e.message) || e) };
  }
  let r = null;
  try { r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'micStart' }); } catch (e) { r = { ok: false, error: 'Offscreen', message: String((e && e.message) || e) }; }
  r = r || { ok: false, error: 'Offscreen' };
  if (!r.ok && /NotAllowed|Permission|Security/i.test(r.error + ' ' + (r.message || ''))) {
    micTab = fromTab ? fromTab.id : null;
    r.need = 'permission';
  }
  return r;
}
async function micStop() {
  try { await chrome.runtime.sendMessage({ target: 'offscreen', type: 'micStop' }); } catch (e) { /* 없음 */ }
  try { if (await hasOffscreen()) await chrome.offscreen.closeDocument(); } catch (e) { /* 이미 닫힘 */ }
}

// 설정 페이지 열기 (PIP 창이 앞에 있어도 크롬 창에 열림)
function openOptions(fromTab) { return openTab(chrome.runtime.getURL('options.html'), fromTab); }
// 패널에서 여는 주소 (정해진 곳만)
const OPEN_OK = /^https:\/\/(github\.com\/gkdl990618\/|scholar\.google\.com\/citations\?|aistudio\.google\.com\/)/;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'aiLyrics') {
    aiLyrics(msg.track, msg.known, sender && sender.tab ? sender.tab.id : null, msg.jobKey).then(sendResponse).catch((e) => sendResponse({ status: 'error', message: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'geminiTest') {
    geminiTest(msg.key).then(sendResponse).catch((e) => sendResponse({ ok: false, message: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'micStart') { micStart(sender && sender.tab).then(sendResponse); return true; }
  if (msg.type === 'micStop') { micStop().then(() => sendResponse({ ok: true })); return true; }
  if (msg.type === 'micIdle') { micStop(); return; }
  if (msg.type === 'micPermission') { micTab = sender && sender.tab ? sender.tab.id : micTab; openTab(chrome.runtime.getURL('mic.html'), sender && sender.tab).then(sendResponse); return true; }
  if (msg.type === 'micGranted') {
    if (micTab != null) chrome.tabs.sendMessage(micTab, { type: 'micGranted' }).catch(() => {});
    return;
  }
  if (msg.type === 'checkUpdate') {
    checkUpdate().then(sendResponse);
    return true;
  }
  if (msg.type === 'openUrl') {
    if (!OPEN_OK.test(String(msg.url || ''))) { sendResponse({ ok: false }); return; }
    openTab(msg.url, sender && sender.tab).then(sendResponse);
    return true;
  }
  if (msg.type === 'openOptions') {
    openOptions(sender && sender.tab).then(sendResponse);
    return true;
  }
});

// 툴바 아이콘 클릭 → 패널 보이기/숨기기
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || tab.id == null) return;
  try { await chrome.tabs.sendMessage(tab.id, { type: 'toggle' }); } catch (e) { /* YouTube Music 탭이 아님 */ }
});
