/*
 * Lyrics for YouTube Music - 공통 로직 (content script와 background가 같이 사용)
 * - LRC 파싱, 현재 줄 찾기, 5줄 창 계산, 제목/아티스트 정리, 검색 결과 선택
 */
(function (root) {
  'use strict';

  // ---------- LRC 파싱 ----------
  // "[01:23.45]가사" 형식. 한 줄에 타임스탬프가 여러 개여도 처리.
  // 단어 단위 태그 <01:23.45> 는 제거. [offset:+500] 태그 반영.
  function parseLRC(text) {
    if (!text) return [];
    const out = [];
    let offsetSec = 0;
    const leadRe = /^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/;
    const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

    for (const raw of String(text).split(/\r?\n/)) {
      const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i);
      if (off) { offsetSec = parseInt(off[1], 10) / 1000; continue; }

      const m = raw.match(leadRe);
      if (!m) continue;
      const body = m[2]
        .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      let t;
      tagRe.lastIndex = 0;
      while ((t = tagRe.exec(m[1])) !== null) {
        const sec = parseInt(t[1], 10) * 60 + parseInt(t[2], 10) + (t[3] ? parseFloat('0.' + t[3]) : 0);
        out.push({ time: sec, text: body });
      }
    }

    // LRC 관례: offset 양수 = 가사를 더 일찍 표시
    if (offsetSec) for (const l of out) l.time = Math.max(0, l.time - offsetSec);
    out.sort((a, b) => a.time - b.time);

    // 연속된 빈 줄은 하나로, 맨 앞 빈 줄은 제거 (전주는 별도로 처리)
    const merged = [];
    for (const l of out) {
      if (!l.text && merged.length && !merged[merged.length - 1].text) continue;
      merged.push(l);
    }
    while (merged.length && !merged[0].text) merged.shift();
    return merged;
  }

  // ---------- 현재 줄 찾기 ----------
  // time <= t 인 마지막 줄의 index. 첫 줄 이전이면 -1.
  function findIndex(lines, t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= t) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return ans;
  }

  // ---------- 5줄 창 (지난 2 · 현재 1 ·다음 2) ----------
  function windowSlots(lines, idx) {
    const slots = [];
    for (let k = -2; k <= 2; k++) {
      const i = idx + k;
      if (k === 0 && idx === -1) { slots.push({ i: -1, text: lines.length ? '♪' : '' }); continue; }
      if (i < 0 || i >= lines.length) { slots.push({ i: null, text: '' }); continue; }
      slots.push({ i, text: lines[i].text || '♪' });
    }
    return slots;
  }

  // ---------- 제목/아티스트 정리 ----------
  const NOISE = /(official|m\/?v\b|music\s*video|lyrics?|audio|visuali[sz]er|video|teaser|performance|live\s*clip|special\s*clip|뮤직\s*비디오|뮤비|가사|4k|\bhd\b|\bhq\b|remaster)/i;

  function stripNoiseBrackets(s) {
    return s
      .replace(/\s*[(\[【「『]([^)\]】」』]*)[)\]】」』]/g, (all, inner) => (NOISE.test(inner) ? '' : all))
      .replace(/\s+(official\s+)?(m\/v|mv)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripFeat(s) {
    return s
      .replace(/\s*[(\[]\s*(feat\.?|ft\.?|featuring|with|prod\.?)\s[^)\]]*[)\]]/gi, '')
      .replace(/\s+(feat\.?|ft\.?)\s.+$/i, '')
      .trim();
  }

  function quotedTitle(s) {
    const m = s.match(/['‘’"“”「『]([^'‘’"“”」』]{1,80})['‘’"“”」』]/);
    return m ? m[1].trim() : '';
  }

  function cleanArtist(a) {
    return String(a || '')
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .replace(/\s*(official|공식)$/i, '')
      .trim();
  }

  function firstArtist(a) {
    return String(a || '').split(/\s*(?:,|&|×|·|\band\b|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
  }

  function titleVariants(title, artist) {
    const s = String(title || '').trim();
    const list = [s];
    const noNoise = stripNoiseBrackets(s);
    list.push(noNoise, stripFeat(noNoise));

    // "아티스트 - 제목" 형식 (왼쪽이 아티스트와 일치할 때만)
    const a1 = firstArtist(artist).toLowerCase();
    if (a1 && noNoise.includes(' - ')) {
      const [left, ...rest] = noNoise.split(' - ');
      if (left.toLowerCase().includes(a1) || a1.includes(left.toLowerCase().trim())) list.push(rest.join(' - ').trim());
    }
    // "아티스트 '제목' MV" 형식
    const q = quotedTitle(s);
    if (q) list.push(q);

    const seen = new Set();
    return list.filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
  }

  // ---------- 앨범커버 색상 ----------
  // 상대 휘도 (WCAG 2.x). 0 = 검정, 1 = 흰색
  function relLum(rgb) {
    const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrast(l1, l2) {
    const a = Math.max(l1, l2), b = Math.min(l1, l2);
    return (a + 0.05) / (b + 0.05);
  }
  function mix(rgb, to, t) {
    return rgb.map((v, i) => Math.round(v + (to[i] - v) * t));
  }
  function hex(rgb) {
    return '#' + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
  }

  // 글자색 전환 기준
  //  - 배경 평균 휘도 > 0.179 이면 검은 글씨 (이 지점에서 흰 글씨·검은 글씨의 대비가 같아짐)
  //  - 흰 글씨일 때: 각 색을 휘도 0.16 이하로 어둡게 → 흰 글씨 대비 5.0:1 이상
  //  - 검은 글씨(#111)일 때: 각 색을 휘도 0.22 이상으로 밝게 → 검은 글씨 대비 4.8:1 이상
  //  (WCAG AA 일반 글자 기준 4.5:1 충족)
  const FG_SWITCH = 0.179, LIGHT_MAX = 0.16, DARK_MIN = 0.22;
  const DARK_TEXT = [17, 17, 17];

  function clampLum(rgb, toward, ok) {
    if (ok(relLum(rgb))) return rgb;
    let lo = 0, hi = 1;
    for (let k = 0; k < 18; k++) {
      const mid = (lo + hi) / 2;
      if (ok(relLum(mix(rgb, toward, mid)))) hi = mid; else lo = mid;
    }
    return mix(rgb, toward, hi);
  }

  // RGBA 픽셀 배열 → 많이 나오는 색 최대 3개 + 글자색
  function computePalette(data) {
    const bins = new Map();
    let total = 0;
    for (let p = 0; p + 3 < data.length; p += 4) {
      if (data[p + 3] < 128) continue;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      let e = bins.get(key);
      if (!e) { e = { n: 0, r: 0, g: 0, b: 0 }; bins.set(key, e); }
      e.n++; e.r += r; e.g += g; e.b += b; total++;
    }
    if (!total) return null;

    const entries = [...bins.values()]
      .map((e) => ({ n: e.n, rgb: [Math.round(e.r / e.n), Math.round(e.g / e.n), Math.round(e.b / e.n)] }))
      .sort((a, b) => b.n - a.n);
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const picks = [];
    for (const e of entries) {
      if (picks.length >= 3) break;
      if (picks.length && e.n < total * 0.03) break; // 3% 미만은 무시
      if (picks.every((p) => dist(p.rgb, e.rgb) >= 56)) picks.push(e);
    }
    let stops = picks.map((p) => p.rgb);
    if (stops.length === 1) {
      const c = stops[0];
      stops.push(relLum(c) > 0.5 ? mix(c, [0, 0, 0], 0.3) : mix(c, [255, 255, 255], 0.22));
    }

    const meanL = stops.reduce((s, c) => s + relLum(c), 0) / stops.length;
    const fg = meanL > FG_SWITCH ? 'dark' : 'light';
    stops = stops.map((c) => (fg === 'light'
      ? clampLum(c, [0, 0, 0], (l) => l <= LIGHT_MAX)
      : clampLum(c, [255, 255, 255], (l) => l >= DARK_MIN)));

    const textL = fg === 'light' ? 1 : relLum(DARK_TEXT);
    const minContrast = Math.min(...stops.map((c) => contrast(relLum(c), textL)));
    return { stops: stops.map(hex), fg, meanL: Math.round(meanL * 1000) / 1000, minContrast: Math.round(minContrast * 100) / 100 };
  }

  function gradientCss(pal) {
    if (!pal || !pal.stops || pal.stops.length < 2) return '';
    const s = pal.stops;
    return s.length >= 3
      ? `linear-gradient(115deg, ${s[0]} 0%, ${s[1]} 55%, ${s[2]} 100%)`
      : `linear-gradient(115deg, ${s[0]} 0%, ${s[1]} 100%)`;
  }

  // 작은 썸네일 주소를 큰 이미지로 (googleusercontent: =w60-h60 → =w544-h544)
  function upgradeArtUrl(u) {
    if (!u) return '';
    return String(u).replace(/=w(\d+)-h(\d+)([^?#/]*)$/, (all, w) => (parseInt(w, 10) < 300 ? '=w544-h544-l90-rj' : all));
  }

  // ---------- 가수 이름 비교 (한글 ↔ 영문 표기) ----------
  // 한글을 로마자로 바꾼 뒤 표기 차이(eo/u, k/g, l/r …)를 줄여서 비슷한지 비교
  const RR_I = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
  const RR_V = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
  const RR_F = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];
  function romanize(s) {
    let out = '';
    for (const ch of String(s || '')) {
      const c = ch.codePointAt(0) - 0xac00;
      if (c >= 0 && c < 11172) out += RR_I[Math.floor(c / 588)] + RR_V[Math.floor((c % 588) / 28)] + RR_F[c % 28];
      else out += ch;
    }
    return out;
  }
  function canonName(s) {
    return romanize(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')
      .replace(/ck/g, 'k').replace(/sh/g, 's').replace(/ch/g, 'j').replace(/eo/g, 'u').replace(/oo/g, 'u')
      .replace(/ee/g, 'i').replace(/ae/g, 'e').replace(/k/g, 'g').replace(/p/g, 'b').replace(/t/g, 'd').replace(/l/g, 'r');
  }
  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m || !n) return m + n;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function splitArtists(s) {
    return String(s || '').split(/\s*(?:,|&|×|·|\/|\band\b|\bfeat\.?|\bft\.?|\bwith\b|\bx\b)\s*/i)
      .map((x) => x.replace(/\(.*?\)|\[.*?\]/g, ' ').trim()).filter(Boolean)
      .concat((String(s || '').match(/\(([^)]+)\)/g) || []).map((x) => x.slice(1, -1).trim())); // "허각 (Huh Gak)" 괄호 속 이름도
  }
  function nameSimilar(a, b) {
    const x = norm(a), y = norm(b);
    if (x && y && x.length >= 2 && y.length >= 2 && (x === y || (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x))))) return true;
    const p = canonName(a), q = canonName(b);
    if (p.length < 3 || q.length < 3) return p && p === q;
    return 1 - lev(p, q) / Math.max(p.length, q.length) >= 0.72;
  }
  function norm(s) {
    return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  }
  // 재생 중인 곡의 가수(또는 제목 속 가수 이름)와 검색 결과 가수가 같은지
  function artistOk(ytmArtist, ytmTitle, candArtist) {
    const mine = splitArtists(cleanArtist(ytmArtist));
    const theirs = splitArtists(candArtist);
    if (!theirs.length) return false;
    if (mine.some((a) => theirs.some((b) => nameSimilar(a, b)))) return true;
    const t = norm(ytmTitle);
    return theirs.some((b) => { const nb = norm(b); return nb.length >= 2 && t.includes(nb); });
  }

  // ---------- YouTube Music 자체 가사 → LRC ----------
  function lrcTime(sec) {
    const cs = Math.round(Math.max(0, sec) * 100);
    const pad = (n) => String(n).padStart(2, '0');
    return `[${pad(Math.floor(cs / 6000))}:${pad(Math.floor((cs % 6000) / 100))}.${pad(cs % 100)}]`;
  }
  function timedToLrc(timed) {
    return (timed || []).map((l) => lrcTime(l.t) + (l.text === '♪' ? '' : l.text || '')).join('\n');
  }
  function plainLines(text) {
    return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^\[?(chorus|verse|bridge|intro|outro|후렴|간주)\]?:?$/i.test(s));
  }
  function stripLrc(lrc) {
    return parseLRC(lrc).map((l) => l.text).filter(Boolean).join('\n');
  }
  // AI가 돌려준 LRC에 원래 가사 문장을 덮어씀 (줄 수가 같을 때만)
  function applyKnownText(lrc, known) {
    const lines = parseLRC(lrc).filter((l) => l.text);
    if (!known || !known.length || lines.length !== known.length) return lrc;
    return lines.map((l, i) => lrcTime(l.time) + known[i]).join('\n');
  }

  // ---------- 가사 글 비교 (같은 가사인지, 같은 언어인지) ----------
  function hasHangul(s) { return /[가-힣]/.test(String(s || '')); }
  // 글자(한글+영문) 중 한글 비율 (0~1). 글자가 없으면 -1
  function hangulRatio(text) {
    const s = String(text || '');
    const h = (s.match(/[가-힣]/g) || []).length;
    const l = (s.match(/[A-Za-z]/g) || []).length;
    return h + l ? h / (h + l) : -1;
  }
  function lyricNorm(text) {
    return String(Array.isArray(text) ? text.join('\n') : text || '')
      .replace(/\[[^\]]*\]/g, '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
  }
  // 두 가사 글이 얼마나 같은지 (글자 2개 묶음 일치도, 0~1). 띄어쓰기·문장부호·타임스탬프는 무시
  function lyricSimilarity(a, b) {
    const A = lyricNorm(a), B = lyricNorm(b);
    if (A.length < 2 || B.length < 2) return A && A === B ? 1 : 0;
    const m = new Map();
    for (let i = 0; i < A.length - 1; i++) { const g = A.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
    let inter = 0;
    for (let i = 0; i < B.length - 1; i++) {
      const g = B.slice(i, i + 2), c = m.get(g);
      if (c) { inter++; m.set(g, c - 1); }
    }
    return (2 * inter) / (A.length - 1 + B.length - 1);
  }
  const SAME_LYRICS = 0.5; // 이 값 이상이면 같은 가사로 봄 (단위 테스트에서 근거 확인)
  // 싱크 가사의 시각에 다른 가사 글을 그대로 얹기 (부른 줄 수가 정확히 같을 때만, 빈 줄=간주는 유지)
  function retimeWithText(lrc, known) {
    const lines = parseLRC(lrc);
    const sung = lines.filter((l) => l.text);
    if (!known || known.length < 2 || sung.length !== known.length) return null;
    let k = 0;
    return lines.map((l) => lrcTime(l.time) + (l.text ? known[k++] : '')).join('\n');
  }

  // 버전 비교: a가 b보다 새 버전이면 true ('1.10.0' > '1.9.2')
  function versionNewer(a, b) {
    const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
  }

  // ---------- AI(Gemini) 응답 → LRC ----------
  // "[01:23.45] 가사", "01:23 가사", "[1:23] - 가사" 등 다양한 형식을 받아 LRC로 정리
  function aiToLrc(text, duration) {
    let t = String(text || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim();
    if (!t) return null;
    const lineRe = /^\s*\[?\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.:,](\d{1,3}))?\s*\]?\s*[-–—:]?\s*(.*)$/;
    const out = [];
    for (const raw of t.split(/\r?\n/)) {
      const m = raw.match(lineRe);
      if (!m) continue;
      const sec = (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + (m[4] ? parseFloat('0.' + m[4]) : 0);
      if (duration && sec > duration + 5) continue;
      const body = m[5].replace(/^\[|\]$/g, '').trim();
      out.push({ time: sec, text: body });
    }
    if (!out.some((l) => l.text)) {
      return /^\W*instrumental\W*$/i.test(t) || /\binstrumental\b/i.test(t.slice(0, 40)) ? { status: 'instrumental' } : null;
    }
    out.sort((a, b) => a.time - b.time);
    const pad = (n, w) => String(n).padStart(w, '0');
    const lrc = out.map((l) => {
      const cs = Math.round(l.time * 100);
      return `[${pad(Math.floor(cs / 6000), 2)}:${pad(Math.floor((cs % 6000) / 100), 2)}.${pad(cs % 100, 2)}]${l.text}`;
    }).join('\n');
    return { status: 'synced', synced: lrc };
  }

  // ---------- 검색 결과 중 최선 선택 ----------
  // 싱크 가사가 있는 것 중 재생 시간 차이가 가장 작은 것
  function pickBest(results, duration) {
    const synced = (results || []).filter((r) => r && r.syncedLyrics && !r.instrumental);
    if (!synced.length) return null;
    if (!duration) return { item: synced[0], diff: null };
    return synced
      .map((r) => ({ item: r, diff: Math.round(Math.abs((r.duration || 0) - duration) * 10) / 10 }))
      .sort((a, b) => a.diff - b.diff)[0];
  }

  const api = {
    parseLRC, findIndex, windowSlots,
    titleVariants, cleanArtist, firstArtist, pickBest,
    relLum, contrast, computePalette, gradientCss, upgradeArtUrl, aiToLrc,
    romanize, canonName, nameSimilar, artistOk, timedToLrc, plainLines, stripLrc, applyKnownText, lrcTime,
    hasHangul, hangulRatio, lyricSimilarity, retimeWithText, SAME_LYRICS, versionNewer,
    PALETTE_RULES: { FG_SWITCH, LIGHT_MAX, DARK_MIN },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTM5Core = api;
})(typeof self !== 'undefined' ? self : globalThis);
