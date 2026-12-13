/*
 * Lyrics for YouTube Music - content script (music.youtube.com 에서 실행)
 * 재생 중인 곡을 감지 → 가사·앨범커버 색상 요청 → 재생 시간에 맞춰 5줄 표시
 * PIP 모드: 패널을 크롬 밖에서도 움직일 수 있는 별도 창(Document Picture-in-Picture)으로 이동
 */
(() => {
  'use strict';
  if (window.__ytm5Loaded) return;
  window.__ytm5Loaded = true;

  const C = window.YTM5Core;
  const I18N = window.YTM5I18n;
  const T = I18N.T;
  // 고정된 글자(버튼 이름·설명)는 등록해 두고, 언어를 바꾸면 한 번에 다시 씀
  const BOUND = [];
  function bindT(node, prop, ko) { BOUND.push([node, prop, ko]); node[prop] = T(ko); return node; }
  function applyStaticLang() { for (const [n, p, k] of BOUND) n[p] = T(k); }
  const STEP = 0.5;   // 싱크 버튼 1회 = 0.5초
  const FINE = 0.1;   // Shift 누르고 클릭 = 0.1초
  const PIP_W = 660;
  const PIP_MIN_W = 380; // PIP 창 최소 너비 (안쪽 기준)
  const PIP_H = { top: 230, ctrl: 104, list: 230 }; // PIP 창 높이 = 가사 + (컨트롤 + 재생목록)

  // 곡이 바뀐 뒤 새 곡의 재생 길이가 들어올 때까지 기다림
  // (durationchange가 오면 0.4초 뒤 바로 검색, 안 오면 최대 2.5초 후 검색)
  const WAIT_MIN = 400, WAIT_FALLBACK = 2500, WAIT_MAX = 4000;
  let lastDurChange = 0;
  document.addEventListener('durationchange', () => { lastDurChange = Date.now(); }, true);

  const S = {
    key: null, track: null, pendingSince: 0,
    status: 'idle', lines: [], info: null, warn: '', errorMsg: '', retryAt: 0,
    offset: 0, idx: -99, visible: true, reqId: 0,
    artUrl: '', pipWin: null,
    // 재생 컨트롤 · 재생목록
    repeat: null, volume: null, muted: null, volDragUntil: 0,
    queue: [], qsig: null, qsel: -1, hasQueue: false, queueTried: false, listOpen: true, userScrollUntil: 0,
    ctrlOpen: true, seeking: false, seekFrac: 0, vid: null, lastSec: -1,
    source: null, lrclibRes: null, aiBusy: false, aiStart: 0, aiFor: null, aiEntry: null, lastRes: null, needResolve: false,
    known: null, knownSrc: null, srcLabel: '', hasKey: false, aiAuto: true, aiTried: new Set(),
    anchors: [], adj: [], adjDirty: true, nudges: 0, narrow: false, fitLevel: 0,
    tOff: 0, pDur: 0, pDurAt: 0, timeBusy: false, popOpen: false,
  };
  // 노래방 모드 상태 (보컬 줄이기·멜로디 분석도 같은 오디오 연결을 씀)
  const K = { on: false, cut: true, cutAmt: 0.7, mono: false, mic: 'off', micLabel: '', port: null, mel: null, stats: null,
    melHist: [], micHist: [], pending: [], log: [], key: null, lastT: 0, timer: 0, raf: 0, sideE: 0, midE: 0, center: 64, songTitle: '',
    notes: null, scorer: null, judgeQ: [], cov: [], cache: [], cacheKey: null, lastJudge: null, startT: null };
  const resultCache = new Map();
  const palCache = new Map();
  let offsets = {};
  let savedPos = null;
  let cssText = '';

  // ---------- 저장소 ----------
  const store = {
    get: (keys) => new Promise((res) => {
      try { chrome.storage.local.get(keys, (v) => res(v || {})); } catch (e) { res({}); }
    }),
    set: (obj) => { try { chrome.storage.local.set(obj); } catch (e) { /* 무시 */ } },
  };
  function send(msg) {
    return new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? null : r));
      } catch (e) { res(null); }
    });
  }

  // ---------- 화면 구성 (innerHTML 미사용) ----------
  function el(tag, cls, text) {
    const d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }
  function btn(text, title, act) {
    const b = el('button', 'ytm5-btn', text);
    b.type = 'button'; bindT(b, 'title', title); b.dataset.act = act; b.tabIndex = -1;
    return b;
  }

  const root = el('div', 'ytm5-root');
  root.id = 'ytm5-root';
  root.dataset.fg = 'light';

  const art = el('div', 'ytm5-art');
  const artImg = el('img');
  artImg.alt = ''; artImg.decoding = 'async'; artImg.draggable = false;
  art.appendChild(artImg);

  const main = el('div', 'ytm5-main');
  const header = el('div', 'ytm5-header');
  bindT(header, 'title', '드래그해서 이동 · 더블클릭하면 원래 위치');
  const trackEl = el('span', 'ytm5-track', '');
  const controls = el('div', 'ytm5-controls');
  const offEl = el('span', 'ytm5-offset', T('싱크 {s}초', { s: '0.0' }));
  const pipBtn = btn('⧉ PIP', '크롬 밖으로 꺼내기 (Alt+P)', 'pip');
  const aiHdrBtn = btn('✨ AI', 'AI(Gemini)가 노래를 듣고 가사 새로 만들기', 'ai');
  const lateBtn = btn('◀ 늦게', '가사를 0.5초 늦게 (Alt+[ · Shift+클릭: 0.1초)', 'late');
  const earlyBtn = btn('빠르게 ▶', '가사를 0.5초 빠르게 (Alt+] · Shift+클릭: 0.1초)', 'early');
  controls.append(
    lateBtn,
    offEl,
    earlyBtn,
    btn('↺', '싱크 초기화', 'reset'),
    pipBtn,
    aiHdrBtn,
    btn('✕', '숨기기 (Alt+L)', 'hide'),
  );
  const infoBtn = el('button', 'ytm5-info', 'ⓘ');
  infoBtn.type = 'button'; infoBtn.tabIndex = -1; bindT(infoBtn, 'title', '안내 보기');
  infoBtn.style.display = 'none';
  header.append(trackEl, infoBtn, controls);

  const body = el('div', 'ytm5-body');
  const slotEls = ['ytm5-p2', 'ytm5-p1', 'ytm5-cur', 'ytm5-n1', 'ytm5-n2'].map((c) => {
    const d = el('div', 'ytm5-line ' + c);
    body.appendChild(d);
    return d;
  });
  // 안내 말풍선 (ⓘ를 눌렀을 때만 보임)
  const pop = el('div', 'ytm5-pop');
  const popText = el('div', 'ytm5-pop-text', '');
  const statusLink = el('button', 'ytm5-link', '');
  statusLink.type = 'button'; statusLink.tabIndex = -1;
  pop.append(popText, statusLink);
  pop.style.display = 'none';
  const aiBtn = el('button', 'ytm5-aibtn', T('✨ AI로 가사 만들기'));
  aiBtn.type = 'button'; aiBtn.tabIndex = -1; bindT(aiBtn, 'title', 'Google Gemini가 이 곡을 듣고 싱크 가사를 만듭니다');
  aiBtn.style.display = 'none';
  main.append(header, body, aiBtn);
  const top = el('div', 'ytm5-top');
  top.append(art, main);

  // ---------- 재생 컨트롤 바 ----------
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = { // Material Icons (Apache License 2.0)
    prev: 'M6 6h2v12H6zm3.5 6l8.5 6V6z',
    next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z',
    play: 'M8 5v14l11-7z',
    pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    repeatOne: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z',
    vol: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z',
    mute: 'M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z',
    chevron: 'M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z',
    settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  };
  function svgIcon(name, cls) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[name]);
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }
  function setIcon(b, name) {
    if (b._icon === name) return;
    const path = b.querySelector('path');
    if (path) path.setAttribute('d', ICONS[name]);
    b._icon = name;
  }
  function ibtn(icon, title, act, extra) {
    const b = el('button', 'ytm5-ibtn' + (extra ? ' ' + extra : ''));
    b.type = 'button'; bindT(b, 'title', title); b.dataset.act = act; b.tabIndex = -1;
    b.appendChild(svgIcon(icon)); b._icon = icon;
    return b;
  }
  function tbtn(icon, label, title, act, iconAfter) {
    const b = el('button', 'ytm5-tbtn');
    b.type = 'button'; bindT(b, 'title', title); b.dataset.act = act; b.tabIndex = -1;
    const t = bindT(el('span'), 'textContent', label);
    if (iconAfter) b.append(t, svgIcon(icon, 'ytm5-chev')); else b.append(svgIcon(icon), t);
    return b;
  }

  const ctrl = el('div', 'ytm5-ctrl');
  const ctrlL = el('div', 'ytm5-ctrl-left');
  const repOneBtn = tbtn('repeatOne', '한 곡', '현재 곡 반복 (다시 누르면 해제)', 'rep-one');
  const repAllBtn = tbtn('repeat', '전체', '재생목록 전체 반복 (다시 누르면 해제)', 'rep-all');
  ctrlL.append(repOneBtn, repAllBtn);
  const ctrlM = el('div', 'ytm5-ctrl-mid');
  const prevBtn = ibtn('prev', '이전 곡', 'prev');
  const playBtn = ibtn('play', '재생 / 멈춤', 'play', 'ytm5-big');
  const nextBtn = ibtn('next', '다음 곡', 'next');
  ctrlM.append(prevBtn, playBtn, nextBtn);
  const ctrlR = el('div', 'ytm5-ctrl-right');
  const muteBtn = ibtn('vol', '음소거 / 해제', 'mute');
  const volIn = document.createElement('input');
  volIn.type = 'range'; volIn.min = '0'; volIn.max = '100'; volIn.step = '1'; volIn.value = '0';
  volIn.className = 'ytm5-vol'; bindT(volIn, 'title', '볼륨 (마우스 휠로도 조절)'); volIn.tabIndex = -1;
  const volVal = el('span', 'ytm5-volval', '–');
  const listBtn = tbtn('chevron', '재생목록', '재생목록 접기 / 펴기', 'list', true);
  ctrlR.append(muteBtn, volIn, volVal, listBtn);
  ctrl.append(ctrlL, ctrlM, ctrlR);
  // 창이 좁아 볼륨 막대가 숨겨졌을 때: 볼륨 버튼을 누르면 위로 세로 막대가 나옴
  const volPop = el('div', 'ytm5-volpop');
  const volWrap = el('div', 'ytm5-volwrap');
  const popMute = ibtn('vol', '음소거 / 해제', 'mute-pop');
  volPop.append(volWrap, popMute);

  // 재생바
  const prog = el('div', 'ytm5-prog');
  const tCur = el('span', 'ytm5-time', '0:00');
  const pbar = el('div', 'ytm5-pbar');
  const pfill = el('div', 'ytm5-pfill');
  const pknob = el('div', 'ytm5-pknob');
  pbar.append(pfill, pknob);
  bindT(pbar, 'title', '클릭하거나 끌어서 이동');
  const tDur = el('span', 'ytm5-time ytm5-time-r', '0:00');
  prog.append(tCur, pbar, tDur);

  const ctrlBox = el('div', 'ytm5-ctrlbox');
  ctrlBox.append(prog, ctrl);

  // 접기 손잡이 (재생 컨트롤 영역 접기/펴기)
  const foldRow = el('div', 'ytm5-foldrow');
  const foldBtn = el('button', 'ytm5-foldbtn');
  foldBtn.type = 'button'; foldBtn.tabIndex = -1; bindT(foldBtn, 'title', '재생 컨트롤 접기 / 펴기');
  foldBtn.appendChild(svgIcon('chevron'));
  foldRow.appendChild(foldBtn);

  // ---------- 재생목록 ----------
  const list = el('div', 'ytm5-list');
  let qRows = [];

  // PIP 창이 최소 크기보다 작을 때 오른쪽 위에 표시 (누르면 가사가 잘리지 않는 최소 크기로)
  const smallHint = bindT(el('button', 'ytm5-smallhint'), 'textContent', '창 최적화');
  smallHint.type = 'button'; smallHint.tabIndex = -1;
  bindT(smallHint, 'title', '창이 작아 가사가 잘려요. 누르면 가사가 모두 보이는 최소 크기로 맞춰요');
  root.append(top, foldRow, ctrlBox, list, pop, volPop, smallHint);
  smallHint.addEventListener('click', () => growPip());
  root.style.display = 'none';

  const reopen = bindT(el('button', 'ytm5-reopen'), 'textContent', '♪ 가사');
  reopen.type = 'button'; bindT(reopen, 'title', '가사 보이기 (Alt+L)'); reopen.tabIndex = -1;
  reopen.style.display = 'none';

  function mount() {
    if (S.pipWin) return; // PIP 창에 있는 동안은 건드리지 않음
    const fe = document.fullscreenElement;
    const host = fe && fe.tagName !== 'VIDEO' ? fe : document.body;
    if (!host) return;
    if (root.parentNode !== host) host.appendChild(root);
    if (reopen.parentNode !== host) host.appendChild(reopen);
  }

  // ---------- 재생 정보 읽기 ----------
  function getVideo() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }
  // 지금 곡 기준 재생 시각 = <video> 시각 + (플레이어 시각 − <video> 시각)
  function songTime() {
    const v = getVideo();
    return v ? Math.max(0, v.currentTime + S.tOff) : 0;
  }
  function songDur() {
    if (S.pDur > 0 && isFinite(S.pDur)) return S.pDur;
    const v = getVideo();
    return v && isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
  }

  function readTrack() {
    let title = '', artist = '', album = '';
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    if (md) { title = md.title || ''; artist = md.artist || ''; album = md.album || ''; }

    const bar = document.querySelector('ytmusic-player-bar');
    if (bar) {
      if (!title) { const t = bar.querySelector('.title'); title = t ? t.textContent.trim() : ''; }
      if (!artist || !album) {
        const b = bar.querySelector('.byline');
        if (b) {
          const parts = b.textContent.split('•').map((s) => s.trim()).filter(Boolean);
          if (!artist && parts[0]) artist = parts[0];
          if (!album && parts.length >= 3 && !/views|likes|조회수|좋아요/i.test(parts[1])) album = parts[1];
        }
      }
    }
    if (!title) return null;
    return { title: title.trim(), artist: artist.trim(), album: album.trim() };
  }

  function readArtwork() {
    let best = '', bestSize = -1;
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    if (md && md.artwork) {
      for (const a of md.artwork) {
        const size = parseInt(String(a.sizes || '').split(/x/i)[0], 10) || 0;
        if (a.src && size > bestSize) { best = a.src; bestSize = size; }
      }
    }
    if (!best) {
      const im = document.querySelector('ytmusic-player-bar img.image, ytmusic-player-bar .thumbnail img, ytmusic-player-bar img');
      if (im && im.src && /^https:/.test(im.src)) best = im.src;
    }
    return C.upgradeArtUrl(best);
  }

  // ---------- 앨범커버 · 배경색 ----------
  function applyPalette(pal) {
    const g = C.gradientCss(pal);
    if (g) {
      root.style.setProperty('--ytm5-bg', g);
      root.dataset.fg = pal.fg;
    } else {
      root.style.removeProperty('--ytm5-bg');
      root.dataset.fg = 'light';
    }
  }

  function updateArt(url) {
    if (url === S.artUrl) return;
    S.artUrl = url;
    art.classList.remove('ytm5-letterbox');
    if (!url) {
      artImg.removeAttribute('src');
      art.classList.add('ytm5-noart');
      applyPalette(null);
      return;
    }
    art.classList.remove('ytm5-noart');
    artImg.src = url;
    if (palCache.has(url)) { applyPalette(palCache.get(url)); return; }
    send({ type: 'palette', url }).then((r) => {
      const pal = r && r.ok ? r.pal : null;
      if (pal) palCache.set(url, pal);
      if (S.artUrl === url) applyPalette(pal);
    });
  }
  artImg.addEventListener('load', () => {
    // 유튜브 동영상 썸네일(4:3, 위아래 검은 띠)은 확대해서 띠를 가림
    const ratio = artImg.naturalWidth / (artImg.naturalHeight || 1);
    art.classList.toggle('ytm5-letterbox', /ytimg\.com/.test(artImg.src) && Math.abs(ratio - 4 / 3) < 0.02);
  });
  artImg.addEventListener('error', () => art.classList.add('ytm5-noart'));

  // ---------- 표시 ----------
  function offsetLabel() {
    const o = S.offset, n = S.anchors.length;
    const sh = Math.abs(o) < 0.001 ? '' : `${o > 0 ? '+' : '−'}${Math.abs(o).toFixed(1)}${T('초')}`;
    if (S.narrow) return n ? `⚑${n}${sh ? ' ' + sh : ''}` : sh || '0.0' + T('초'); // 좁은 창은 짧게
    if (n) return T('싱크 맞춤 {n}곳', { n }) + (sh ? ' ' + sh : '');
    if (!sh) return T('싱크 {s}초', { s: '0.0' });
    return o > 0 ? T('가사 {s}초 빠르게', { s: o.toFixed(1) }) : T('가사 {s}초 늦게', { s: (-o).toFixed(1) });
  }

  const MESSAGES = {
    idle: '',
    aiwork: 'AI가 노래를 듣고 가사를 만드는 중…',
    waiting: '곡 정보를 확인하는 중…',
    searching: '가사를 찾는 중…',
    plain: '이 곡은 싱크 가사가 없어요',
    notfound: '가사를 찾지 못했어요',
    instrumental: '♪ 연주곡',
  };

  const LINK_TEXT = { clear: 'AI 가사 지우기', options: '설정 열기', retry: '다시 시도' };
  let linesDirty = false;
  function render() {
    renderLines();
    if (linesDirty) { linesDirty = false; fitLinesAndCheck(); }
    renderRest();
  }
  function renderLines() {
    if (S.status === 'synced') {
      body.classList.remove('ytm5-msg');
      const slots = C.windowSlots(S.lines, S.idx);
      slots.forEach((s, k) => {
        const d = slotEls[k];
        if (d.textContent !== s.text) { d.textContent = s.text; linesDirty = true; }
        d._i = s.i;
        d.classList.toggle('ytm5-clickable', typeof s.i === 'number' && s.i >= 0);
      });
    } else {
      body.classList.add('ytm5-msg');
      let msg = S.status === 'error' ? (S.errorMsg || T('가사를 불러오지 못했어요')) : T(MESSAGES[S.status] || '');
      if (S.status === 'aiwork') msg = T(S.aiMode === 'align' ? 'AI가 가사 타이밍을 맞추는 중…' : 'AI가 노래를 듣고 가사를 받아 적는 중…') + ` (${Math.round((Date.now() - S.aiStart) / 1000)}${T('초')})`;
      if (!msg && S.pipWin && !S.key) msg = T('재생 중인 곡이 없어요');
      slotEls.forEach((d, k) => {
        const tx = k === 2 ? msg : '';
        if (d.textContent !== tx) { d.textContent = tx; linesDirty = true; }
        d._i = null;
        d.classList.remove('ytm5-clickable');
      });
    }

  }
  function renderRest() {
    // 상태줄 (경고·AI 안내) + 링크 버튼
    let st = '', link = '';
    const secs = Math.round((Date.now() - S.aiStart) / 1000);
    if (S.status === 'synced' && S.source === 'ai' && S.aiBusy && S.aiFor === S.key) {
      st = T(S.aiMode === 'align' ? '✨ AI가 타이밍을 맞추는 중… {n}줄 ({s}초)' : '✨ AI가 받아 적는 중… {n}줄 ({s}초)', { n: (S.aiPartialN || 0) + (S.aiPartialTotal ? '/' + S.aiPartialTotal : ''), s: secs });
    } else if (S.status === 'synced' && S.source === 'ai') {
      st = S.aiMode === 'align'
        ? T('✨ AI가 타이밍을 맞춘 가사예요 (가사 글: {src}). 어긋나는 줄은 Shift+클릭으로 맞출 수 있어요.', { src: S.aiKnownSrc || T('등록된 가사') })
        : T('✨ AI가 받아 적은 가사예요. 틀린 부분이나 타이밍 차이가 있을 수 있어요.');
      link = 'clear';
    } else if (S.status === 'synced') {
      st = S.warn || (S.nudges >= 3 && !S.anchors.length ? T('팁: 지금 불리는 줄을 Shift+클릭하면 싱크가 한 번에 맞춰져요.') : '');
    } else if (S.status === 'plain') {
      st = T('싱크 없는 가사만 있어요 (출처: {src}).', { src: S.knownSrc }) + (S.hasKey ? '' : ' ' + T('AI로 타이밍을 맞출 수 있어요.'));
    } else if (S.status === 'aiwork') st = T('줄이 만들어지는 대로 바로 보여드려요 ({s}초). 다른 곡으로 넘어가도 끝까지 만들어 저장해요.', { s: secs });
    else if (S.status === 'error' && S.errorLink) link = S.errorLink;
    if (S.notice) st = S.notice;
    const busyHere = S.aiBusy && S.aiFor === S.key;
    popText.textContent = st;
    statusLink.dataset.code = link;
    statusLink.textContent = link ? T(LINK_TEXT[link] || link) : '';
    statusLink.style.display = link ? '' : 'none';
    const hasInfo = !!(st || link);
    infoBtn.style.display = hasInfo ? '' : 'none';
    const chip = busyHere ? `✨ ${S.aiPartialN || 0}${S.aiPartialTotal ? '/' + S.aiPartialTotal : ''}` : 'ⓘ';
    if (infoBtn.textContent !== chip) infoBtn.textContent = chip;
    infoBtn.classList.toggle('ytm5-busy', busyHere);
    infoBtn.classList.toggle('ytm5-warnflag', !busyHere && !!S.warn && S.status === 'synced' && S.source !== 'ai');
    infoBtn.title = T(busyHere ? 'AI가 만드는 중 (눌러서 자세히)' : '안내 보기');
    if (!hasInfo) S.popOpen = false;
    pop.style.display = S.popOpen ? '' : 'none';
    const canAi = !!S.key && !S.aiBusy && ['notfound', 'plain', 'error', 'instrumental'].includes(S.status);
    aiBtn.style.display = canAi ? '' : 'none';
    aiBtn.textContent = T(S.known ? '✨ AI로 싱크 맞추기' : '✨ AI로 가사 만들기');
    aiHdrBtn.textContent = S.narrow ? '✨' : '✨ AI';
    aiHdrBtn.classList.toggle('ytm5-dis', !S.key || S.aiBusy);

    // 제목·가수: 지금 재생 중인 YouTube Music 곡 정보 그대로
    const label = S.track ? `♫ ${S.track.title}${S.track.artist ? ' — ' + S.track.artist : ''}` : '';
    if (trackEl.textContent !== label) trackEl.textContent = label;
    trackEl.title = S.source === 'ai' ? (S.aiMode === 'align' ? T('가사 글: {src} · 타이밍: AI(Gemini)', { src: T(S.aiKnownSrc || '등록된 가사') }) : T('가사: AI(Gemini) 받아쓰기'))
      : S.srcLabel ? T('가사 출처: ') + T(S.srcLabel) : '';
    offEl.textContent = offsetLabel();
    offEl.title = T('+ = 가사 빠르게, − = 가사 늦게 · ⚑ = Shift+클릭으로 맞춘 곳 수');
    lateBtn.textContent = S.narrow ? '◀' : T('◀ 늦게');
    earlyBtn.textContent = S.narrow ? '▶' : T('빠르게 ▶');
    pipBtn.textContent = S.pipWin ? (S.narrow && !S.pipWin ? '⧉' : T('⧉ 탭으로')) : (S.narrow ? '⧉' : '⧉ PIP');
    pipBtn.title = T(S.pipWin ? '크롬 탭 안으로 되돌리기 (Alt+P)' : '크롬 밖으로 꺼내기 (Alt+P)');
    // 화면 구성이 바뀌었을 때만 다시 배치 (가사 줄이 넘어갈 때마다 하지 않음)
    const sig = [S.status, canAi, S.narrow, !!S.track, S.ctrlOpen, S.listOpen, K.on].join('|');
    if (sig !== S.fitSig) { S.fitSig = sig; queueFit(true); }
  }

  function animate() {
    body.classList.remove('ytm5-shift');
    void body.offsetWidth; // 애니메이션 재시작
    body.classList.add('ytm5-shift');
  }

  function place(x, y) {
    const w = root.offsetWidth, h = root.offsetHeight;
    x = Math.min(Math.max(0, x), Math.max(0, window.innerWidth - w));
    y = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - h));
    root.style.left = x + 'px';
    root.style.top = y + 'px';
  }

  function updateVisibility() {
    if (S.pipWin) {
      root.style.display = '';
      reopen.style.display = 'none';
      return;
    }
    const has = !!S.key;
    root.style.display = has && S.visible ? '' : 'none';
    reopen.style.display = has && !S.visible ? '' : 'none';
    if (has && S.visible && savedPos) {
      root.classList.add('ytm5-moved');
      place(savedPos.left, savedPos.top);
    }
    queueFit(true);
  }

  function setVisible(v) {
    if (!v && S.pipWin) { S.visible = false; store.set({ visible: false }); S.pipWin.close(); return; }
    S.visible = v;
    store.set({ visible: v });
    updateVisibility();
  }

  // ---------- PIP (크롬 밖 창) ----------
  const PIP_EXTRA_CSS = 'html,body{margin:0;height:100%;overflow:hidden;background:#111;}';

  async function togglePip() {
    if (S.pipWin) { S.pipWin.close(); return; }
    const dpip = window.documentPictureInPicture;
    if (!dpip) {
      S.notice = T('이 브라우저는 PIP 창을 지원하지 않아요 (크롬·엣지 116 이상 필요)'); S.popOpen = true; render();
      return;
    }
    let pw;
    try {
      pw = await dpip.requestWindow({ width: PIP_W, height: pipHeight() });
    } catch (e) {
      S.notice = T('PIP 창을 열 수 없어요: ') + (e && e.message ? e.message : e); S.popOpen = true; render();
      return;
    }
    const doc = pw.document;
    doc.title = 'Lyrics for YouTube Music';
    try { // 스타일 적용 (두 가지 방식 모두 시도)
      const sheet = new pw.CSSStyleSheet();
      sheet.replaceSync(cssText + PIP_EXTRA_CSS);
      doc.adoptedStyleSheets = [sheet];
    } catch (e) { /* 아래 style 태그로 대체 */ }
    const st = doc.createElement('style');
    st.textContent = cssText + PIP_EXTRA_CSS;
    doc.head.appendChild(st);

    S.pipWin = pw;
    S.visible = true;
    store.set({ visible: true });
    root.classList.add('ytm5-in-pip');
    root.style.left = ''; root.style.top = '';
    doc.body.appendChild(root);
    updateVisibility();
    render();
    markSelected(true);

    pw.addEventListener('keydown', onKey, true);
    pw.addEventListener('resize', () => queueFit(true));
    pw.addEventListener('pointerdown', volPopOutside, true);
    pw.setInterval(tick, 50); // 크롬 창이 최소화돼도 PIP 창 기준으로 가사 진행
    queueFit(true); // PIP 창 크기에 맞춰 다시 배치 (창이 열릴 때 resize가 오지 않을 수 있음)
    pw.addEventListener('pagehide', () => {
      S.pipWin = null; S.pipSmall = false;
      root.classList.remove('ytm5-in-pip', 'ytm5-toosmall');
      root.style.maxHeight = '';
      mount();
      updateVisibility();
      S.idx = -99;
      render();
      queueFit(true);
    }, { once: true });
  }

  // ---------- 페이지 브리지 (YouTube Music 자체 기능 호출) ----------
  const bridge = { seq: 0, pending: new Map(), ok: false, busy: false };
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__ytm5 !== 'res') return;
    const done = bridge.pending.get(e.data.id);
    if (!done) return;
    bridge.pending.delete(e.data.id);
    bridge.ok = true;
    done(e.data.error ? null : e.data.result);
  });
  function call(cmd, args, timeoutMs) {
    return new Promise((res) => {
      const id = 'ytm5-' + (++bridge.seq);
      bridge.pending.set(id, res);
      window.postMessage({ __ytm5: 'req', id, cmd, args: args || {} }, location.origin);
      setTimeout(() => { if (bridge.pending.has(id)) { bridge.pending.delete(id); res(null); } }, timeoutMs || 1500);
    });
  }
  function domClick(sel) {
    const b = document.querySelector(sel);
    if (b) { b.click(); return true; }
    return false;
  }

  // ---------- 재생 컨트롤 ----------
  function applyPlayerState(r) {
    if (!r) return;
    if (r.repeat) S.repeat = r.repeat;
    if (r.volume != null) S.volume = r.volume;
    if (r.muted != null) S.muted = r.muted;
    renderControls();
  }

  function renderControls() {
    const v = getVideo();
    const playing = !!(v && !v.paused);
    setIcon(playBtn, playing ? 'pause' : 'play');
    playBtn.title = T(playing ? '멈춤' : '재생');
    const noRepeat = S.repeat == null;
    repOneBtn.classList.toggle('ytm5-on', S.repeat === 'ONE');
    repAllBtn.classList.toggle('ytm5-on', S.repeat === 'ALL');
    repOneBtn.classList.toggle('ytm5-dis', noRepeat);
    repAllBtn.classList.toggle('ytm5-dis', noRepeat);
    const noVol = S.volume == null;
    ctrlR.classList.toggle('ytm5-novol', noVol);
    if (!noVol && Date.now() > S.volDragUntil) {
      const shown = S.muted ? 0 : Math.round(S.volume);
      if (volIn.value !== String(shown)) volIn.value = String(shown);
      volVal.textContent = String(shown);
    }
    setIcon(muteBtn, S.muted || S.volume === 0 ? 'mute' : 'vol');
    setIcon(popMute, S.muted || S.volume === 0 ? 'mute' : 'vol');
    listBtn.classList.toggle('ytm5-open', S.listOpen);
    root.classList.toggle('ytm5-list-closed', !S.listOpen);
    root.classList.toggle('ytm5-ctrl-closed', !S.ctrlOpen);
    foldBtn.classList.toggle('ytm5-open', S.ctrlOpen);
  }

  function prevNext(cmd) {
    const sel = cmd === 'prev' ? '.previous-button.ytmusic-player-bar' : '.next-button.ytmusic-player-bar';
    if (bridge.ok) call(cmd); else domClick(sel);
  }
  function togglePlay() {
    if (bridge.ok) { call('toggle'); return; }
    if (!domClick('#play-pause-button')) {
      const v = getVideo();
      if (v) { if (v.paused) v.play(); else v.pause(); }
    }
  }
  function setRepeat(mode) {
    if (S.repeat == null) return;
    S.repeat = mode; // 화면 먼저 반영
    renderControls();
    call('repeat', { mode }).then((r) => { if (r && r.repeat) { S.repeat = r.repeat; renderControls(); } });
  }

  let volTimer = null, volPending = 0;
  function sendVolume(v) {
    volPending = v;
    S.volDragUntil = Date.now() + 800;
    volVal.textContent = String(v);
    if (volTimer) return;
    volTimer = setTimeout(() => {
      volTimer = null;
      call('volume', { value: volPending }).then((r) => {
        if (r) { S.volume = r.volume; S.muted = r.muted; }
        setIcon(muteBtn, S.muted || S.volume === 0 ? 'mute' : 'vol');
        setIcon(popMute, S.muted || S.volume === 0 ? 'mute' : 'vol');
      });
    }, 60);
  }

  function toggleList() {
    if (S.pipWin && S.listOpen && root.classList.contains('ytm5-f1') && S.ctrlOpen) { // 공간이 없어 숨겨진 재생목록 → 창을 키워서 보여 줌
      resizePip(PIP_H.list);
      queueFit(true);
      return;
    }
    S.listOpen = !S.listOpen;
    store.set({ listOpen: S.listOpen });
    renderControls();
    if (S.pipWin) {
      if (S.ctrlOpen) resizePip(S.listOpen ? PIP_H.list : -PIP_H.list);
    } else if (root.classList.contains('ytm5-moved')) {
      place(parseFloat(root.style.left) || 0, parseFloat(root.style.top) || 0);
    }
    if (S.listOpen) markSelected(true);
    queueFit(true);
  }

  // ---------- 재생목록 ----------
  function buildQueue() {
    while (list.firstChild) list.removeChild(list.firstChild);
    qRows = [];
    if (!S.queue.length) {
      const msg = T(S.hasQueue ? '재생목록이 비어 있어요' : S.queueTried ? '재생목록을 불러올 수 없어요' : '재생목록을 불러오는 중…');
      list.appendChild(el('div', 'ytm5-qempty', msg));
      return;
    }
    S.queue.forEach((q, i) => {
      const row = el('div', 'ytm5-qitem');
      const th = el('div', 'ytm5-qthumb');
      if (q && q.thumb) {
        const im = el('img');
        im.alt = ''; im.loading = 'lazy'; im.decoding = 'async'; im.draggable = false;
        im.addEventListener('load', () => {
          const ratio = im.naturalWidth / (im.naturalHeight || 1);
          th.classList.toggle('ytm5-letterbox', /ytimg\.com/.test(im.src) && Math.abs(ratio - 4 / 3) < 0.02);
        });
        im.src = q.thumb;
        th.appendChild(im);
      }
      const tx = el('div', 'ytm5-qtext');
      tx.append(el('div', 'ytm5-qtitle', (q && q.title) || T('(알 수 없음)')), el('div', 'ytm5-qartist', (q && q.artist) || ''));
      row.append(th, tx, el('div', 'ytm5-qlen', (q && q.length) || ''));
      row.title = q ? `${q.title}${q.artist ? ' — ' + q.artist : ''}` : '';
      row.addEventListener('click', () => {
        if (i === S.qsel) return;
        S.qsel = i;
        markSelected(false);
        call('play', { index: i });
      });
      list.appendChild(row);
      qRows.push(row);
    });
    markSelected(true);
  }

  function markSelected(scroll) {
    qRows.forEach((r, i) => r.classList.toggle('ytm5-sel', i === S.qsel));
    const row = qRows[S.qsel];
    if (scroll && row && S.listOpen && Date.now() > S.userScrollUntil) {
      list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2);
    }
  }
  ['wheel', 'pointerdown'].forEach((ev) => list.addEventListener(ev, () => { S.userScrollUntil = Date.now() + 4000; }, { passive: true }));

  function pollPlayer() {
    if (bridge.busy || root.style.display === 'none') return;
    bridge.busy = true;
    call('state', { sig: S.qsig }).then((r) => {
      bridge.busy = false;
      const first = !S.queueTried;
      S.queueTried = true;
      if (!r) { renderControls(); if (first && !S.queue.length) buildQueue(); return; }
      applyPlayerState(r);
      if (r.vid) S.vid = r.vid;
      S.hasQueue = !!r.hasQueue;
      if (r.list) { S.queue = r.list; S.qsig = r.qsig; buildQueue(); }
      else if (first && !S.queue.length) buildQueue();
      if (r.selected !== S.qsel) { S.qsel = r.selected; markSelected(true); }
    });
  }

  // ---------- 창 크기에 맞춘 배치 ----------
  // 공간이 모자라면: 가사 글자를 조금씩 줄임 → 맨 위·아래 가사 줄 숨김 → 더 줄임 → 가운데 위·아래 줄
  //   → (탭) 커버 → 재생바 → 곡 제목 줄 → 마지막에 재생목록. 재생 버튼 줄과 현재 가사 줄은 항상 남김
  //   펼친 재생목록은 가사 줄을 숨기기 전에 먼저 2곡 높이까지 줄이고, 그 이하로는 줄이지 않음
  const FIT_STEPS = [
    [],
    ['ytm5-s1'],
    ['ytm5-s2'],
    ['ytm5-s2', 'ytm5-l1'],                 // 재생목록 높이 줄이기 (3곡)
    ['ytm5-s2', 'ytm5-l2'],                 // 재생목록 최소 (2곡)
    ['ytm5-s2', 'ytm5-l2', 'ytm5-f2'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2', 'ytm5-f4'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2', 'ytm5-f4', 'ytm5-f3'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2', 'ytm5-f4', 'ytm5-f3', 'ytm5-f5'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2', 'ytm5-f4', 'ytm5-f3', 'ytm5-f5', 'ytm5-f6'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f2', 'ytm5-f4', 'ytm5-f3', 'ytm5-f5', 'ytm5-f6', 'ytm5-f1'],
  ];
  // PIP: 가사 줄은 맨 마지막에 숨김 (그 전에 재생바 → 곡 제목 줄 → 재생목록 순)
  const FIT_STEPS_PIP = [
    [],
    ['ytm5-s1'],
    ['ytm5-s2'],
    ['ytm5-s2', 'ytm5-l1'],
    ['ytm5-s2', 'ytm5-l2'],
    ['ytm5-s3', 'ytm5-l2'],                                         // 모든 것이 보이는 가장 작은 배치 (= 최소 크기 기준)
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f5'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f5', 'ytm5-f6'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f5', 'ytm5-f6', 'ytm5-f1'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f5', 'ytm5-f6', 'ytm5-f1', 'ytm5-f2'],
    ['ytm5-s3', 'ytm5-l2', 'ytm5-f5', 'ytm5-f6', 'ytm5-f1', 'ytm5-f2', 'ytm5-f4'],
  ];
  const PIP_FULL = 5;
  const FIT_ALL = ['ytm5-s1', 'ytm5-s2', 'ytm5-s3', 'ytm5-l1', 'ytm5-l2', 'ytm5-f1', 'ytm5-f2', 'ytm5-f3', 'ytm5-f4', 'ytm5-f5', 'ytm5-f6'];
  const FIT_MAX = FIT_STEPS.length - 1;
  const W_LEVELS = [[720, 'ytm5-w1'], [580, 'ytm5-w2'], [460, 'ytm5-w3'], [360, 'ytm5-w4']];
  let fitQueued = false, fitFull = false;
  function queueFit(full) {
    if (full) fitFull = true;
    if (fitQueued) return;
    fitQueued = true;
    const w = S.pipWin || window;
    w.requestAnimationFrame(() => { fitQueued = false; const f = fitFull; fitFull = false; fitLayout(f); });
  }
  function setLevel(n) {
    const on = (S.pipWin ? FIT_STEPS_PIP : FIT_STEPS)[n];
    FIT_ALL.forEach((c) => root.classList.toggle(c, on.includes(c)));
  }
  // 애니메이션(위로 올라오는 효과)에 영향받지 않는 배치 크기(offsetHeight)로 판단
  // 노래방 화면(PIP)에서 내용이 창을 넘는 양 (애니메이션 영향 없는 배치 위치로 계산)
  function kOverflow() {
    if (!K.on || !S.pipWin) return 0;
    let bottom = 0;
    for (const c of main.children) if (c.offsetParent !== null) bottom = Math.max(bottom, c.offsetTop + c.offsetHeight);
    return bottom - main.clientHeight;
  }
  function fits() {
    if (root.scrollHeight > root.clientHeight + 1) return false;
    if (main.offsetHeight > top.clientHeight + 1) return false;
    if (kOverflow() > 1) return false; // 노래방 화면(PIP)에서 내용이 넘침
    if (root.scrollWidth > root.clientWidth + 1) return false;
    if (S.ctrlOpen && S.listOpen && list.offsetParent !== null && list.scrollHeight > list.clientHeight + 1 && list.clientHeight < 76) return false;
    return true;
  }
  function fitLayout(full) {
    if (root.style.display === 'none' || !root.isConnected) return;
    const pip = !!S.pipWin;
    const W = pip ? S.pipWin.innerWidth : root.getBoundingClientRect().width;
    if (pip) { S.fitW = S.pipWin.innerWidth; S.fitH = S.pipWin.innerHeight; }
    W_LEVELS.forEach(([lim, cls]) => root.classList.toggle(cls, W < lim));
    const narrow = pip || W < 580;
    if (narrow !== S.narrow) { S.narrow = narrow; render(); }
    if (!pip) {
      const avail = root.classList.contains('ytm5-moved') ? window.innerHeight - 16 : window.innerHeight - 96 - 12;
      root.style.maxHeight = Math.max(110, avail) + 'px';
    } else {
      root.style.maxHeight = '';
    }
    const maxLvl = (pip ? FIT_STEPS_PIP : FIT_STEPS).length - 1;
    let lvl = full ? 0 : Math.min(S.fitLevel, maxLvl);
    setLevel(lvl);
    while (lvl < maxLvl && !fits()) setLevel(++lvl);
    S.fitLevel = lvl;
    fitLinesAndCheck();
    if (volPopOpen()) { if (!root.classList.contains('ytm5-w2')) toggleVolPop(false); else placeVolPop(); }
    listBtn.title = T(root.classList.contains('ytm5-f1') && S.listOpen ? '창이 너무 작아 재생목록을 잠시 숨겼어요 (누르면 창을 키워 다시 보여줘요)' : '재생목록 접기 / 펴기');
    if (!pip && root.classList.contains('ytm5-moved')) place(parseFloat(root.style.left) || 0, parseFloat(root.style.top) || 0);
  }

  // 긴 가사 줄: 말줄임(…) 대신 글자를 조금 줄여 다 보이게 (원래 크기의 70%까지). 그래도 넘치는 양을 돌려줌
  const LINE_MIN_SCALE = 0.7;
  function fitLines() {
    let w = 0, h = 0;
    for (const d of slotEls) {
      d.style.fontSize = '';
      if (!d.textContent || d.offsetParent === null) continue;
      const wrap = d.classList.contains('ytm5-cur') && !root.classList.contains('ytm5-f2'); // 현재 줄은 2줄까지 줄바꿈
      const over = () => (wrap ? d.scrollHeight > d.clientHeight + 1 : d.scrollWidth > d.clientWidth + 1);
      if (!over()) continue;
      const base = parseFloat(d.ownerDocument.defaultView.getComputedStyle(d).fontSize) || 16;
      let sc = wrap ? 0.9 : Math.max(LINE_MIN_SCALE, (d.clientWidth - 1) / d.scrollWidth);
      d.style.fontSize = (base * sc).toFixed(2) + 'px';
      for (let k = 0; k < 6 && over() && sc > LINE_MIN_SCALE; k++) {
        sc = Math.max(LINE_MIN_SCALE, sc - 0.05);
        d.style.fontSize = (base * sc).toFixed(2) + 'px';
      }
      if (over()) { if (wrap) h = Math.max(h, d.scrollHeight - d.clientHeight); else w = Math.max(w, d.scrollWidth - d.clientWidth); }
    }
    return { w, h };
  }
  // PIP 창이 최소 크기(모든 것이 보이고 가사가 잘리지 않는 크기)보다 작은지
  function fitLinesAndCheck() {
    const o = fitLines();
    const small = !!S.pipWin && (S.fitLevel > PIP_FULL || o.w > 0 || o.h > 0 || S.pipWin.innerWidth < PIP_MIN_W);
    if (small !== !!S.pipSmall) { S.pipSmall = small; root.classList.toggle('ytm5-toosmall', small); }
  }
  // 최소 크기까지 모자라는 너비·높이 (모든 것이 보이는 배치로 잠깐 바꿔서 잼)
  function pipNeed() {
    const pw = S.pipWin, cur = S.fitLevel;
    setLevel(Math.min(cur, PIP_FULL));
    let dh = Math.max(0, main.offsetHeight - top.clientHeight) + Math.max(0, root.scrollHeight - root.clientHeight) + Math.max(0, kOverflow());
    if (S.ctrlOpen && S.listOpen && list.offsetParent !== null && list.scrollHeight > list.clientHeight + 1 && list.clientHeight < 76) dh += 76 - list.clientHeight;
    const o = fitLines();
    let dw = Math.max(0, PIP_MIN_W - pw.innerWidth) + (o.w > 0 ? o.w + 24 : 0) + (o.h > 0 ? 80 : 0);
    setLevel(cur);
    fitLines();
    dh = dh > 0 ? Math.ceil(dh * 1.15 + 12) : 0;
    return { dw: Math.ceil(dw), dh };
  }
  // 창 크기는 PIP 창 안을 누를 때만 바꿀 수 있음 (크롬 규칙) → 누르는 순간 최소 크기로
  function growPip() {
    if (!S.pipWin || !S.pipSmall) return false;
    const { dw, dh } = pipNeed();
    if (!dw && !dh) return false;
    try { S.pipWin.resizeBy(dw, dh); return true; } catch (e) { return false; }
  }

  // ---------- 재생바 ----------
  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    t = Math.floor(t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
  }
  function renderProgress() {
    const dur = songDur();
    prog.classList.toggle('ytm5-nodur', !dur);
    const cur = S.seeking ? S.seekFrac * dur : Math.min(songTime(), dur || Infinity);
    const frac = dur ? Math.min(1, Math.max(0, cur / dur)) : 0;
    const pct = (frac * 100).toFixed(2) + '%';
    pfill.style.width = pct;
    pknob.style.left = pct;
    const sec = Math.floor(cur);
    if (sec !== S.lastSec || S.seeking) { S.lastSec = sec; tCur.textContent = fmt(cur); }
    const d = fmt(dur);
    if (tDur.textContent !== d) tDur.textContent = d;
  }
  function seekTo(t) { // t = 곡 기준 시각
    const v = getVideo();
    const fallback = () => { if (v) v.currentTime = Math.max(0, t - S.tOff); };
    if (bridge.ok) call('seek', { t }).then((r) => { if (!(r && r.ok)) fallback(); syncTime(); });
    else fallback();
  }
  function seekFracFrom(e) {
    const r = pbar.getBoundingClientRect();
    return r.width ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0;
  }
  pbar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (!songDur()) return;
    e.preventDefault();
    try { pbar.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
    S.seeking = true;
    S.seekFrac = seekFracFrom(e);
    prog.classList.add('ytm5-dragging');
    renderProgress();
  });
  pbar.addEventListener('pointermove', (e) => {
    if (!S.seeking) return;
    S.seekFrac = seekFracFrom(e);
    renderProgress();
  });
  function endSeek(e, commit) {
    if (!S.seeking) return;
    if (e && e.clientX != null) S.seekFrac = seekFracFrom(e);
    if (commit && songDur()) seekTo(S.seekFrac * songDur());
    setTimeout(() => { S.seeking = false; prog.classList.remove('ytm5-dragging'); }, commit ? 250 : 0);
  }
  pbar.addEventListener('pointerup', (e) => endSeek(e, true));
  pbar.addEventListener('pointercancel', (e) => endSeek(e, false));

  // ---------- 접기 / PIP 창 높이 ----------
  function pipHeight() {
    return PIP_H.top + (S.ctrlOpen ? PIP_H.ctrl + (S.listOpen ? PIP_H.list : 0) : 0);
  }
  function resizePip(delta) {
    if (!S.pipWin || !delta) return;
    try { S.pipWin.resizeBy(0, delta); } catch (e) { /* 창 크기를 못 바꾸면 안에서 자동 배치 */ }
  }
  function toggleCtrl() {
    const before = pipHeight();
    S.ctrlOpen = !S.ctrlOpen;
    store.set({ ctrlOpen: S.ctrlOpen });
    renderControls();
    resizePip(pipHeight() - before);
    queueFit(true);
    if (!S.pipWin && root.classList.contains('ytm5-moved')) place(parseFloat(root.style.left) || 0, parseFloat(root.style.top) || 0);
    if (S.ctrlOpen && S.listOpen) markSelected(true);
  }

  // ---------- AI 가사 (Gemini) ----------
  function currentVideoId() {
    try {
      const v = new URL(location.href).searchParams.get('v');
      if (v) return v;
    } catch (e) { /* 다음 방법 */ }
    return S.vid;
  }
  const aiKey = (key) => 'ai:k:' + key;

  function applyAi(entry) {
    S.source = 'ai';
    S.aiMode = entry.mode || 'transcribe';
    S.aiKnownSrc = entry.knownSrc || '';
    S.status = entry.status === 'instrumental' ? 'instrumental' : 'synced';
    S.lines = entry.status === 'instrumental' ? [] : C.parseLRC(entry.synced);
    if (S.status === 'synced' && !S.lines.length) S.status = 'notfound';
    S.info = null; S.warn = ''; S.idx = -99; S.adjDirty = true;
    render();
  }

  // 저장된 AI 가사: 직접 다시 만든 것이면 바로, 아니면 가사 찾기 결과와 비교한 뒤 보여줌
  function loadAiCache(key) {
    store.get([aiKey(key)]).then((v) => {
      if (key !== S.key) return;
      const entry = v[aiKey(key)] || null;
      S.aiEntry = entry;
      if (!entry || S.aiBusy) return;
      if (entry.userOverride || (S.lastRes && aiWins(entry, S.lastRes))) applyAi(entry);
    });
  }

  function generateAi() {
    if (!S.key || S.aiBusy) return;
    const key = S.key;
    const vid = currentVideoId();
    if (!vid) {
      applyResult({ status: 'error', message: T('이 곡의 YouTube 영상 주소를 찾지 못했어요') });
      return;
    }
    const v = getVideo();
    const track = Object.assign({}, S.track, { duration: songDur(), videoId: vid });
    const known = S.known, knownSrc = S.knownSrc;
    const override = S.status === 'synced' && (S.source !== 'ai' || !!(S.aiEntry && S.aiEntry.userOverride));
    S.aiBusy = true; S.aiFor = key; S.aiStart = Date.now(); S.aiPartialN = 0;
    S.status = 'aiwork'; S.lines = []; S.idx = -99; S.aiMode = known ? 'align' : 'transcribe';
    render();
    const timer = setInterval(() => { if (S.key === key && S.aiBusy && (S.status === 'aiwork' || S.source === 'ai')) render(); }, 1000);
    send({ type: 'aiLyrics', track, known, jobKey: key }).then((r) => {
      clearInterval(timer);
      S.aiBusy = false; S.aiFor = null;
      const ok = r && (r.status === 'synced' || r.status === 'instrumental');
      if (ok) {
        const entry = { status: r.status, synced: r.synced || '', model: r.model || '', mode: r.mode || '', knownSrc: known ? knownSrc : '', at: Date.now(), vid, userOverride: override };
        store.set({ [aiKey(key)]: entry });
        if (key === S.key) S.aiEntry = entry;
        if (key === S.key) applyAi(entry);
        return;
      }
      if (key !== S.key) return;
      const res = r || { status: 'error', message: T('확장 프로그램과 연결이 끊겼어요. 페이지를 새로고침해 주세요.') };
      if (res.status === 'nokey') {
        applyResult({ status: 'error', message: T('Gemini API 키를 먼저 등록해 주세요 (설정 창을 열었어요)'), link: 'options', known, knownSrc });
      } else {
        applyResult({ status: 'error', message: res.message || T('AI 가사를 만들지 못했어요'), link: 'retry', known, knownSrc });
      }
    });
  }

  function clearAi() {
    if (!S.key) return;
    try { chrome.storage.local.remove(aiKey(S.key)); } catch (e) { /* 무시 */ }
    S.source = null; S.aiEntry = null;
    S.aiTried.add(S.key); // 지운 직후 자동으로 다시 만들지 않음
    if (resultCache.has(S.key)) applyResult(resultCache.get(S.key));
    else { S.status = 'waiting'; S.pendingSince = Date.now() - WAIT_FALLBACK; render(); }
  }

  // ---------- 가사 요청 ----------
  function applyResult(res) {
    S.errorLink = res.link || '';
    if ('known' in res) { S.known = res.known || null; S.knownSrc = res.knownSrc || null; }
    S.source = res.status === 'synced' ? (res.source || 'lrclib') : null;
    S.srcLabel = res.srcLabel || '';
    S.status = res.status || 'error';
    S.info = res.meta || null;
    S.warn = res.warn || '';
    S.errorMsg = res.message || '';
    S.retryAt = res.status === 'error' && res.retry ? Date.now() + 10000 : 0;
    S.lines = res.status === 'synced' ? C.parseLRC(res.synced) : [];
    if (S.status === 'synced' && !S.lines.length) S.status = S.known ? 'plain' : 'notfound';
    S.idx = -99; S.adjDirty = true;
    render();
  }

  function findLrclib(track) {
    return new Promise((res) => {
      try {
        chrome.runtime.sendMessage({ type: 'findLyrics', track }, (r) => res(chrome.runtime.lastError ? null : r));
      } catch (e) { res(null); }
    });
  }

  // 가사 찾기 순서: ① YouTube Music 자체 가사 — 싱크가 있으면 그대로, 글만 있으면 그 글을 기준으로 삼음
  //   ② LRCLIB 싱크 가사(가수 일치) — YouTube Music 글이 있으면 같은 가사일 때만 그대로 쓰고,
  //      다른 가사(번역·로마자 등)면 시각만 빌려 YouTube Music 글을 얹음(부른 줄 수가 같을 때)
  //   ③ 싱크 없는 가사 글(YouTube Music → LRCLIB) + AI 타이밍 ④ AI 받아쓰기
  async function resolveLyrics(key, track) {
    if (S.source !== 'ai') { S.status = 'searching'; render(); }
    const id = ++S.reqId;
    const stale = () => id !== S.reqId || key !== S.key || (S.aiBusy && S.aiFor === key);
    const finish = (res) => {
      if (res.status !== 'error') resultCache.set(key, res);
      if (stale()) return;
      S.lastRes = res;
      if (S.aiEntry && aiWins(S.aiEntry, res)) { // 저장된 AI 가사를 계속 보여줌
        if (S.source !== 'ai') applyAi(S.aiEntry);
        return;
      }
      applyResult(res);
      maybeAutoAi();
    };
    const vid = currentVideoId();
    const ytmP = vid ? call('ytmLyrics', { videoId: vid }, 9000) : Promise.resolve(null);
    const lrcP = findLrclib(track);

    const y = await ytmP;
    if (stale()) return;
    const ytmText = y && y.plain ? C.plainLines(y.plain) : [];
    const hasYtm = ytmText.length >= 2;
    const ytmKnown = hasYtm ? { known: ytmText, knownSrc: 'YouTube Music' } : { known: null, knownSrc: null };
    // 싱크 가사가 YouTube Music 가사 글과 같은 가사인지 확인
    const matchYtm = (lrc) => {
      if (!hasYtm) return { synced: lrc };
      if (C.lyricSimilarity(C.stripLrc(lrc), ytmText) >= C.SAME_LYRICS) return { synced: lrc };
      const re = C.retimeWithText(lrc, ytmText);
      return re ? { synced: re, retimed: true } : null;
    };
    const ytmSynced = (timed) => {
      const m = timed && timed.length >= 3 ? matchYtm(C.timedToLrc(timed)) : null;
      if (m) finish(Object.assign({ status: 'synced', synced: m.synced, source: 'ytm', srcLabel: 'YouTube Music' }, ytmKnown));
      return !!m;
    };
    if (y && ytmSynced(y.timed)) return;
    if (y && y.browseId) { // 웹에서는 글만 왔을 때, 모바일 형식으로 한 번 더
      const t = await send({ type: 'ytmTimed', browseId: y.browseId });
      if (stale()) return;
      if (t && ytmSynced(t.timed)) return;
    }
    const r = await lrcP;
    if (stale()) return;
    if (!r) {
      if (hasYtm) finish(Object.assign({ status: 'plain' }, ytmKnown));
      else finish({ status: 'error', message: T('확장 프로그램과 연결이 끊겼어요. 페이지를 새로고침해 주세요.'), known: null });
      return;
    }
    S.lrclibRes = r;
    if (r.status === 'synced') {
      const mt = r.meta || {};
      const m = matchYtm(r.synced);
      if (m && !m.retimed) {
        finish(Object.assign({}, r, { source: 'lrclib', srcLabel: `LRCLIB (${mt.track || ''} / ${mt.artist || ''}${mt.album ? ' / ' + mt.album : ''})` }, ytmKnown));
        return;
      }
      if (m) {
        finish(Object.assign({}, r, { synced: m.synced, source: 'ytm', srcLabel: 'YouTube Music 가사 · LRCLIB 타이밍' }, ytmKnown));
        return;
      }
      // YouTube Music 가사와 다른 가사이고 줄 수도 다름 → 쓰지 않고 YouTube Music 글로 (AI 타이밍)
    }
    if (r.status === 'instrumental' && !hasYtm) { finish(Object.assign({}, r, { known: null })); return; }
    const lrcText = r.status === 'plain' && r.plain ? C.plainLines(r.plain) : [];
    if (hasYtm) finish(Object.assign({ status: 'plain' }, ytmKnown));
    else if (lrcText.length >= 2) finish({ status: 'plain', known: lrcText, knownSrc: 'LRCLIB' });
    else if (r.status === 'error') finish(Object.assign({}, r, { known: null }));
    else finish({ status: 'notfound', known: null });
  }

  // 저장된 AI 가사(e)와 새로 찾은 결과(res) 중 AI 가사를 계속 보여줄지
  function aiWins(e, res) {
    if (!e) return false;
    if (e.userOverride) return true;              // 싱크 가사가 있는데도 직접 다시 만든 AI 가사
    if (res.status === 'synced') return false;    // 싱크 가사를 찾음 (YouTube Music 우선)
    if (res.knownSrc === 'YouTube Music') return e.mode === 'align' && e.knownSrc === 'YouTube Music'; // YouTube Music 글로 맞춘 것만
    return true;
  }

  function maybeAutoAi() {
    if (!S.key || !S.hasKey || !S.aiAuto || S.aiBusy) return;
    if (!['plain', 'notfound'].includes(S.status) || S.aiTried.has(S.key)) return;
    S.aiTried.add(S.key);
    generateAi();
  }

  // ---------- 곡 변경 감지 (0.4초 간격) ----------
  function poll() {
    mount();
    const t = readTrack();
    const key = t ? `${t.title}|||${t.artist}` : null;
    updateArt(key ? readArtwork() : '');

    if (key !== S.key) {
      S.key = key; S.track = t;
      S.lines = []; S.info = null; S.warn = ''; S.idx = -99; S.reqId++;
      S.source = null; S.lrclibRes = null; S.known = null; S.knownSrc = null; S.srcLabel = '';
      S.popOpen = false; S.notice = '';
      S.aiEntry = null; S.lastRes = key && resultCache.has(key) ? resultCache.get(key) : null; S.needResolve = false;
      loadAnchors(key);
      if (!key) S.status = 'idle';
      else if (S.aiBusy && S.aiFor === key) S.status = 'aiwork';
      else if (S.lastRes) { applyResult(S.lastRes); }
      else { S.status = 'waiting'; S.pendingSince = Date.now(); S.needResolve = true; }
      if (key) loadAiCache(key);
      updateVisibility();
      render();
      pollPlayer();
      syncTime();
      return;
    }

    if (!key) return;
    const dur = songDur();

    if (S.needResolve && !(S.aiBusy && S.aiFor === key)) {
      const elapsed = Date.now() - S.pendingSince;
      // 새 곡 길이가 들어왔는지 (<video> 길이 변경 또는 플레이어가 알려준 곡 길이 변경)
      const fresh = lastDurChange >= S.pendingSince - 1500 || S.pDurAt >= S.pendingSince - 1500;
      if ((elapsed >= WAIT_MIN && dur > 0 && fresh) || (elapsed >= WAIT_FALLBACK && dur > 0) || elapsed >= WAIT_MAX) {
        S.track = Object.assign({}, t, { duration: dur });
        S.needResolve = false;
        resolveLyrics(key, S.track);
      }
    } else if (S.status === 'error' && S.retryAt && Date.now() > S.retryAt) {
      S.retryAt = 0;
      resolveLyrics(key, Object.assign({}, t, { duration: dur }));
    }
  }

  // ---------- 곡 기준 시간 맞추기 (0.3초 간격) ----------
  function syncTime() {
    if (S.timeBusy || !bridge.ok && bridge.seq > 20) return;
    S.timeBusy = true;
    call('time', {}, 1000).then((r) => {
      S.timeBusy = false;
      if (!r) return;
      if (r.ct != null && r.vt != null && isFinite(r.ct) && isFinite(r.vt)) {
        const off = r.ct - r.vt;
        if (Math.abs(off - S.tOff) > 0.05) { S.tOff = off; S.idx = -99; }
      }
      if (r.dur > 0 && isFinite(r.dur) && Math.abs(r.dur - S.pDur) > 0.5) { S.pDur = r.dur; S.pDurAt = Date.now(); }
      if (r.vid) S.vid = r.vid;
    });
  }

  // ---------- 재생 시간 추적 (0.05초 간격) ----------
  function tick() {
    if (root.style.display === 'none') return;
    // PIP 창 크기가 마지막 배치 때와 다르면 다시 배치 (창이 열린 직후 크기가 늦게 정해지는 경우 포함)
    if (S.pipWin && (S.pipWin.innerWidth !== S.fitW || S.pipWin.innerHeight !== S.fitH)) queueFit(true);
    if (S.ctrlOpen) renderProgress();
    if (S.status !== 'synced' || !S.lines.length) return;
    if (!getVideo()) return;
    ensureAdj();
    const idx = C.findIndex(S.adj, songTime());
    if (idx !== S.idx) {
      const step = idx === S.idx + 1;
      S.idx = idx;
      render();
      if (step) animate();
    }
  }

  // ---------- 조작 ----------
  // ---------- 싱크 보정 ----------
  // 전체 보정(S.offset, ◀ ▶) + 줄별 보정 지점(S.anchors, Shift+클릭)
  // 보정 지점 사이는 직선으로 이어서, 곡 중간에 점점 어긋나는 싱크도 맞출 수 있음
  function loadAnchors(key) {
    const v = key ? offsets[key] : null;
    if (typeof v === 'number') { S.offset = v; S.anchors = []; }
    else if (v && typeof v === 'object') { S.offset = v.o || 0; S.anchors = Array.isArray(v.a) ? v.a.slice() : []; }
    else { S.offset = 0; S.anchors = []; }
    S.nudges = 0; S.adjDirty = true;
  }
  function saveAnchors() {
    if (!S.key) return;
    if (Math.abs(S.offset) < 0.001) S.offset = 0;
    if (!S.offset && !S.anchors.length) delete offsets[S.key];
    else offsets[S.key] = S.anchors.length ? { o: S.offset, a: S.anchors } : S.offset;
    store.set({ offsets });
    S.adjDirty = true; S.idx = -99;
    render();
  }
  function corrAt(t) {
    const a = S.anchors;
    if (!a.length) return 0;
    if (t <= a[0].at) return a[0].d;
    if (t >= a[a.length - 1].at) return a[a.length - 1].d;
    for (let k = 1; k < a.length; k++) {
      if (t <= a[k].at) {
        const f = (t - a[k - 1].at) / ((a[k].at - a[k - 1].at) || 1);
        return a[k - 1].d + (a[k].d - a[k - 1].d) * f;
      }
    }
    return 0;
  }
  // 각 줄이 실제로 표시될 재생 시각 (항상 시간순 유지)
  function ensureAdj() {
    if (!S.adjDirty) return;
    let prev = -Infinity;
    S.adj = S.lines.map((l) => {
      let t = l.time - S.offset - corrAt(l.time);
      if (t < prev + 0.05) t = prev + 0.05;
      prev = t;
      return { time: t };
    });
    S.adjDirty = false;
  }
  function anchorLine(i) {
    const v = getVideo();
    if (!v || !S.lines[i]) return;
    const at = S.lines[i].time;
    const d = Math.round((at - songTime() - S.offset) * 100) / 100;
    S.anchors = S.anchors.filter((x) => Math.abs(x.at - at) > 1.5).concat([{ at, d }]).sort((x, y) => x.at - y.at);
    saveAnchors();
  }
  function adjust(delta) {
    if (!S.key) return;
    S.offset = Math.round((S.offset + delta) * 10) / 10;
    S.nudges++;
    saveAnchors();
  }

  // 버튼이 포커스를 가져가면 스페이스바(재생/정지)가 버튼을 누르게 되므로 포커스 차단
  [controls, reopen].forEach((n) => n.addEventListener('mousedown', (e) => e.preventDefault()));

  controls.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    const step = e.shiftKey ? FINE : STEP;
    switch (b.dataset.act) {
      case 'late': adjust(-step); break;
      case 'early': adjust(step); break;
      case 'reset': S.offset = 0; S.anchors = []; S.nudges = 0; saveAnchors(); break;
      case 'pip': togglePip(); break;
      case 'ai': generateAi(); break;
      case 'hide': setVisible(false); break;
    }
  });
  reopen.addEventListener('click', () => setVisible(true));
  aiBtn.addEventListener('mousedown', (e) => e.preventDefault());
  aiBtn.addEventListener('click', () => generateAi());
  infoBtn.addEventListener('mousedown', (e) => e.preventDefault());
  infoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    S.popOpen = !S.popOpen;
    if (!S.popOpen) S.notice = '';
    render();
  });
  root.addEventListener('click', (e) => {
    if (S.popOpen && !pop.contains(e.target) && e.target !== infoBtn) { S.popOpen = false; S.notice = ''; render(); }
  });
  statusLink.addEventListener('mousedown', (e) => e.preventDefault());
  statusLink.addEventListener('click', () => {
    const t = statusLink.dataset.code;
    S.popOpen = false;
    if (t === 'clear') clearAi();
    else if (t === 'options') send({ type: 'openOptions' });
    else if (t === 'retry') generateAi();
  });
  foldRow.addEventListener('mousedown', (e) => e.preventDefault());
  foldBtn.addEventListener('click', () => toggleCtrl());

  // 재생 컨트롤 (버튼이 포커스를 가져가지 않도록 차단 — 스페이스바 재생/정지 유지)
  ctrl.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  ctrl.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    switch (b.dataset.act) {
      case 'prev': prevNext('prev'); break;
      case 'next': prevNext('next'); break;
      case 'play': togglePlay(); break;
      case 'rep-one': setRepeat(S.repeat === 'ONE' ? 'NONE' : 'ONE'); break;
      case 'rep-all': setRepeat(S.repeat === 'ALL' ? 'NONE' : 'ALL'); break;
      case 'mute':
        if (volPopOpen() || volBarHidden()) { toggleVolPop(); break; }
        S.volDragUntil = 0; call('mute').then(applyPlayerState); break;
      case 'list': toggleList(); break;
      case 'settings': openSettings(); break;
    }
  });
  // ---------- 볼륨 팝업 (볼륨 막대가 숨겨졌을 때) ----------
  function volPopOpen() { return volPop.classList.contains('ytm5-open'); }
  function volBarHidden() { return volIn.parentNode === ctrlR && root.ownerDocument.defaultView.getComputedStyle(volIn).display === 'none'; }
  function toggleVolPop(force) {
    const open = force != null ? force : !volPopOpen();
    if (open === volPopOpen()) return;
    if (open) {
      if (S.volume == null) return;
      volWrap.append(volIn); volPop.insertBefore(volVal, popMute);
      volPop.classList.add('ytm5-open');
      placeVolPop();
    } else {
      volPop.classList.remove('ytm5-open');
      ctrlR.insertBefore(volIn, listBtn); ctrlR.insertBefore(volVal, listBtn);
    }
    muteBtn.classList.toggle('ytm5-on-soft', open);
  }
  // 볼륨 버튼 바로 위에 붙임
  function placeVolPop() {
    if (!volPopOpen()) return;
    const b = muteBtn.getBoundingClientRect(), r = root.getBoundingClientRect();
    if (!b.width) { toggleVolPop(false); return; }
    volPop.style.left = (b.left - r.left + b.width / 2) + 'px';
    volPop.style.top = Math.max(b.top - r.top - 6, volPop.offsetHeight + 4) + 'px'; // 창 위로 잘리지 않게
  }
  volPop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && b.dataset.act === 'mute-pop') { S.volDragUntil = 0; call('mute').then(applyPlayerState); }
  });
  volPop.addEventListener('wheel', (e) => {
    if (S.volume == null) return;
    e.preventDefault();
    const v = Math.max(0, Math.min(100, (parseInt(volIn.value, 10) || 0) + (e.deltaY < 0 ? 5 : -5)));
    volIn.value = String(v);
    sendVolume(v);
  }, { passive: false });
  // 팝업 밖을 누르면 닫힘
  function volPopOutside(e) { if (volPopOpen() && !(e.target.closest && e.target.closest('.ytm5-volpop, [data-act="mute"]'))) toggleVolPop(false); }
  document.addEventListener('pointerdown', volPopOutside, true);
  volIn.addEventListener('input', () => sendVolume(parseInt(volIn.value, 10) || 0));
  volIn.addEventListener('change', () => volIn.blur());
  ctrlR.addEventListener('wheel', (e) => {
    if (!e.target.closest('.ytm5-vol, .ytm5-volval, [data-act="mute"]') || S.volume == null) return;
    e.preventDefault();
    const v = Math.max(0, Math.min(100, (parseInt(volIn.value, 10) || 0) + (e.deltaY < 0 ? 5 : -5)));
    volIn.value = String(v);
    sendVolume(v);
  }, { passive: false });
  document.addEventListener('play', renderControls, true);
  document.addEventListener('pause', renderControls, true);

  // 가사 줄 클릭 → 그 줄로 이동
  // 가사 줄 클릭 → 그 줄로 이동 / Shift+클릭 → "지금 이 줄이 불리는 중" (싱크 맞추기)
  slotEls.forEach((d) => {
    bindT(d, 'title', '클릭: 이 줄로 이동 · Shift+클릭: 지금 이 줄이 불리는 중 (싱크 맞추기)');
    d.addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); }); // 글자 선택 방지
    d.addEventListener('click', (e) => {
      const i = d._i;
      if (S.status !== 'synced' || typeof i !== 'number' || i < 0) return;
      if (e.shiftKey) { anchorLine(i); return; }
      ensureAdj();
      seekTo(Math.max(0, S.adj[i].time + 0.02));
    });
  });

  // 드래그 이동 (탭 안에서만. PIP 창은 창 자체를 끌어서 이동)
  header.addEventListener('mousedown', (e) => {
    if (S.pipWin || e.button !== 0 || e.target.closest('button')) return;
    const r = root.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    root.classList.add('ytm5-moved');
    place(r.left, r.top);
    const move = (ev) => place(ev.clientX - dx, ev.clientY - dy);
    const up = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      const rr = root.getBoundingClientRect();
      savedPos = { left: Math.round(rr.left), top: Math.round(rr.top) };
      store.set({ pos: savedPos });
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    e.preventDefault();
  });
  header.addEventListener('dblclick', (e) => {
    if (S.pipWin || e.target.closest('button')) return;
    root.classList.remove('ytm5-moved');
    root.style.left = ''; root.style.top = '';
    savedPos = null;
    store.set({ pos: null });
  });
  window.addEventListener('resize', () => {
    if (!S.pipWin && root.classList.contains('ytm5-moved') && root.style.display !== 'none') {
      place(parseFloat(root.style.left) || 0, parseFloat(root.style.top) || 0);
    }
    if (!S.pipWin) queueFit(true);
  });

  // 단축키 (한글 입력 상태에서도 동작하도록 e.code 사용)
  function onKey(e) {
    if (e.key === 'Escape' && SP.open) { openSettings(false); e.preventDefault(); return; }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const step = e.shiftKey ? FINE : STEP;
    switch (e.code) {
      case 'KeyL': setVisible(!(S.visible || S.pipWin)); break;
      case 'KeyP': togglePip(); break;
      case 'KeyK': karaokeOn(); break;
      case 'BracketLeft': adjust(-step); break;
      case 'BracketRight': adjust(step); break;
      case 'Enter': if (S.status === 'synced') anchorLine(Math.min(S.lines.length - 1, Math.max(0, S.idx + 1))); break; // 다음 줄이 지금 시작
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  window.addEventListener('keydown', onKey, true);

  // 툴바 아이콘 클릭 / AI가 만드는 중인 가사 조각
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === 'toggle') setVisible(!(S.visible || S.pipWin));
      if (msg.type === 'micGranted' && K.on && K.mic !== 'on') micConnect(); // 권한 페이지에서 허용함
      if (msg.type === 'aiPartial' && msg.jobKey === S.key && S.aiBusy && S.aiFor === S.key) {
        const lines = C.parseLRC(msg.synced);
        if (!lines.length) return;
        S.source = 'ai'; S.status = 'synced'; S.lines = lines; S.aiPartialN = lines.filter((l) => l.text).length;
        S.aiPartialTotal = msg.total || 0; S.adjDirty = true; S.idx = -99;
        render();
      }
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      if (ch.geminiKey) S.hasKey = !!String(ch.geminiKey.newValue || '').trim();
      if (ch.aiAuto) S.aiAuto = ch.aiAuto.newValue !== false;
      if (ch.uiLang) S.uiLangPref = ch.uiLang.newValue || 'auto';
      render();
      if (SP.open) renderSettings();
    });
  } catch (e) { /* 무시 */ }


  // ---------- 믹서 (5밴드 이퀄라이저 + 좌우 밸런스) ----------
  // 소리가 끊기지 않도록: 사용자가 페이지를 한 번이라도 누른 뒤, 오디오가 실제로 실행 중일 때만 연결
  const EQ_BANDS = [60, 230, 910, 3600, 14000];
  const EQ_LABELS = ['60Hz', '230Hz', '910Hz', '3.6kHz', '14kHz'];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0],
    bass: [6, 4, 0, 0, 0],
    vocal: [-2, -1, 3, 4, 1],
    treble: [0, 0, 0, 3, 6],
    vshape: [5, 2, -2, 2, 5],
  };
  const PRESET_NAMES = { flat: '기본', bass: '저음 강화', vocal: '보컬', treble: '고음 강화', vshape: 'V자 (이어폰)' };
  const MX = { gains: [0, 0, 0, 0, 0], balance: 0, ctx: null, el: null, nodes: null, state: 'off' };
  const mixerNeeded = () => MX.gains.some((g) => g) || !!MX.balance || K.on;
  function mixerApply() {
    if (!MX.nodes) return;
    const t = MX.ctx.currentTime;
    MX.nodes.f.forEach((f, i) => f.gain.setTargetAtTime(MX.gains[i], t, 0.02));
    const boost = Math.max(0, ...MX.gains); // 올린 만큼 전체 음량을 살짝 낮춰 소리 깨짐 방지
    MX.nodes.pre.gain.setTargetAtTime(Math.pow(10, (-boost * 0.6) / 20), t, 0.02);
    MX.nodes.pan.pan.setTargetAtTime(MX.balance / 100, t, 0.02);
    const cut = K.on && K.cut && !K.mono ? K.cutAmt : 0; // 보컬 줄이기 (노래방 모드에서만)
    MX.nodes.dry.gain.setTargetAtTime(1 - cut, t, 0.03);
    MX.nodes.wet.gain.setTargetAtTime(cut * 1.6, t, 0.03);
    root.dataset.kcut = String(cut);
  }
  async function mixerEnsure() {
    const v = getVideo();
    if (MX.nodes && MX.el === v) {
      if (MX.ctx.state !== 'running') { try { await MX.ctx.resume(); } catch (e) { /* 다음 클릭 때 */ } }
      mixerApply();
      MX.state = MX.ctx.state === 'running' ? 'on' : 'wait';
      return MX.state === 'on';
    }
    if (!mixerNeeded() || !v) { MX.state = mixerNeeded() ? 'wait' : 'off'; return false; }
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) { MX.state = 'wait'; return false; }
    try {
      if (!MX.ctx) MX.ctx = new AudioContext();
      if (MX.ctx.state !== 'running') await MX.ctx.resume();
      if (MX.ctx.state !== 'running') { MX.state = 'wait'; return false; }
      const ac = MX.ctx;
      const src = ac.createMediaElementSource(v);
      // 보컬 줄이기: 원래 소리(dry) + 가운데(보컬 자리)를 뺀 소리(wet). 160Hz 아래(베이스·킥)는 남김
      const mono = (g) => { const n = ac.createGain(); n.gain.value = g; n.channelCount = 1; n.channelCountMode = 'explicit'; return n; };
      const split = ac.createChannelSplitter(2);
      const dry = ac.createGain(), wet = ac.createGain();
      wet.gain.value = 0;
      const mid = mono(1), side = mono(1), gl = mono(0.5), gr = mono(0.5), sl = mono(0.5), sr = mono(-0.5);
      src.connect(dry); src.connect(split);
      split.connect(gl, 0); split.connect(gr, 1); gl.connect(mid); gr.connect(mid);
      split.connect(sl, 0); split.connect(sr, 1); sl.connect(side); sr.connect(side);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
      const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 160;
      mid.connect(lp); side.connect(hp); lp.connect(wet); hp.connect(wet);
      // 원곡 멜로디 분석용 (왼쪽·오른쪽 따로)
      const aL = ac.createAnalyser(), aR = ac.createAnalyser();
      aL.fftSize = aR.fftSize = 8192; aL.smoothingTimeConstant = aR.smoothingTimeConstant = 0;
      split.connect(aL, 0); split.connect(aR, 1);
      const pre = MX.ctx.createGain();
      const f = EQ_BANDS.map((hz, i) => {
        const b = MX.ctx.createBiquadFilter();
        b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
        b.frequency.value = hz;
        b.Q.value = 1.0;
        return b;
      });
      const pan = MX.ctx.createStereoPanner();
      dry.connect(pre); wet.connect(pre);
      let node = pre;
      for (const b of f) { node.connect(b); node = b; }
      node.connect(pan);
      pan.connect(MX.ctx.destination);
      MX.el = v; MX.nodes = { src, pre, f, pan, dry, wet, aL, aR };
      mixerApply();
      MX.state = 'on';
      return true;
    } catch (e) {
      MX.state = 'error'; MX.err = String((e && e.message) || e);
      return false;
    }
  }
  function mixerSave() { store.set({ mixer: { gains: MX.gains, balance: MX.balance } }); }
  // 처음 한 번 페이지를 누르면 (저장된 믹서 설정이 있을 때) 연결
  const mixerKick = () => { if (mixerNeeded() && MX.state !== 'on') mixerEnsure().then(renderMixer); };
  document.addEventListener('pointerdown', mixerKick, true);
  document.addEventListener('keydown', mixerKick, true);
  document.addEventListener('play', mixerKick, true);

  // ---------- 설정 패널 (믹서 · AI · 언어 · 정보) ----------
  const GITHUB = 'https://github.com/gkdl990618/Lyrics-for-YouTube-Music';
  const SCHOLAR = 'https://scholar.google.com/citations?user=shmOD5IAAAAJ&hl=ko';
  const AISTUDIO = 'https://aistudio.google.com/apikey';
  const sp = el('div', 'ytm5-setpanel');
  const spHead = el('div', 'ytm5-sp-head');
  const spTabs = el('div', 'ytm5-sp-tabs');
  const TABS = [['mixer', '믹서'], ['karaoke', '노래방'], ['ai', 'AI · API'], ['lang', '언어'], ['info', '프로그램 정보']];
  const tabBtns = {};
  for (const [id, name] of TABS) {
    const b = bindT(el('button', 'ytm5-sp-tab'), 'textContent', name);
    b.type = 'button'; b.tabIndex = -1; b.dataset.tab = id;
    tabBtns[id] = b; spTabs.append(b);
  }
  const spClose = ibtn('close', '설정 닫기', 'sp-close');
  spHead.append(spTabs, spClose);
  const spBody = el('div', 'ytm5-sp-body');
  sp.append(spHead, spBody);
  const pages = {};
  for (const [id] of TABS) { pages[id] = el('div', 'ytm5-sp-page'); pages[id].dataset.page = id; spBody.append(pages[id]); }
  const row = (cls) => el('div', 'ytm5-sp-row' + (cls ? ' ' + cls : ''));
  const sbtn = (ko, act, primary) => { const b = bindT(el('button', 'ytm5-sp-btn' + (primary ? ' ytm5-primary' : '')), 'textContent', ko); b.type = 'button'; b.tabIndex = -1; b.dataset.sp = act; return b; };
  const note = (cls) => el('div', 'ytm5-sp-note' + (cls ? ' ' + cls : ''));

  // 믹서
  const presetRow = row('ytm5-sp-chips');
  const presetBtns = {};
  for (const k of Object.keys(EQ_PRESETS)) {
    const b = bindT(el('button', 'ytm5-sp-chip'), 'textContent', PRESET_NAMES[k]);
    b.type = 'button'; b.tabIndex = -1; b.dataset.preset = k;
    presetBtns[k] = b; presetRow.append(b);
  }
  const eqGrid = el('div', 'ytm5-sp-eq');
  const eqIns = EQ_LABELS.map((lab, i) => {
    const r = document.createElement('input');
    r.type = 'range'; r.min = '-12'; r.max = '12'; r.step = '1'; r.value = '0'; r.tabIndex = -1; r.dataset.band = String(i);
    const v = el('span', 'ytm5-sp-val', '0 dB');
    eqGrid.append(el('span', 'ytm5-sp-lab', lab), r, v);
    return [r, v];
  });
  const balIn = document.createElement('input');
  balIn.type = 'range'; balIn.min = '-100'; balIn.max = '100'; balIn.step = '5'; balIn.value = '0'; balIn.tabIndex = -1;
  const balVal = el('span', 'ytm5-sp-val', 'C');
  eqGrid.append(bindT(el('span', 'ytm5-sp-lab'), 'textContent', '좌우'), balIn, balVal);
  const mixState = note();
  const mixReset = sbtn('초기화', 'mix-reset');
  pages.mixer.append(presetRow, eqGrid, row().appendChild(mixReset).parentNode, mixState);

  // AI · API
  const keyState = el('div', 'ytm5-sp-big');
  const aiRow = row();
  aiRow.append(sbtn('API 키 입력 · 관리', 'open-options', true), sbtn('API 키 발급 페이지', 'open-aistudio'));
  const testRow = row();
  const testBtn = sbtn('연결 테스트', 'test');
  testRow.append(testBtn);
  const testMsg = note();
  const autoLab = el('label', 'ytm5-sp-check');
  const autoIn = document.createElement('input'); autoIn.type = 'checkbox'; autoIn.tabIndex = -1;
  autoLab.append(autoIn, bindT(el('span'), 'textContent', '싱크 가사가 없으면 AI를 자동으로 실행'));
  const aiNote = bindT(note(), 'textContent', 'API 키는 보안을 위해 확장 프로그램 설정 페이지에서만 입력해요. 키는 이 컴퓨터의 크롬에만 저장돼요.');
  pages.ai.append(keyState, aiRow, testRow, testMsg, autoLab, aiNote);

  // 언어
  const langBox = el('div', 'ytm5-sp-langs');
  const langOpts = [['auto', '자동 (브라우저 언어)']].concat(Object.entries(I18N.LANGS));
  const langBtns = {};
  for (const [code, name] of langOpts) {
    const b = el('button', 'ytm5-sp-lang');
    b.type = 'button'; b.tabIndex = -1; b.dataset.lang = code;
    if (code === 'auto') bindT(b, 'textContent', name); else b.textContent = name;
    langBtns[code] = b; langBox.append(b);
  }
  pages.lang.append(langBox, bindT(note(), 'textContent', '패널과 설정 페이지의 글자가 바뀌어요. 가사는 바뀌지 않아요.'));

  // 프로그램 정보
  const VERSION = chrome.runtime.getManifest().version;
  const infoName = el('div', 'ytm5-sp-big', 'Lyrics for YouTube Music');
  const infoGrid = el('div', 'ytm5-sp-info');
  const verVal = el('span', null, 'v' + VERSION);
  const authorEl = el('span', 'ytm5-sp-author', 'Yoo Donghyeon');
  const siteLink = el('span', 'ytm5-sp-link', 'github.com/gkdl990618/Lyrics-for-YouTube-Music');
  infoGrid.append(bindT(el('span', 'ytm5-sp-lab'), 'textContent', '버전'), verVal,
    bindT(el('span', 'ytm5-sp-lab'), 'textContent', '만든이'), authorEl,
    bindT(el('span', 'ytm5-sp-lab'), 'textContent', '다운로드'), siteLink);
  const updRow = row();
  const updBtn = sbtn('업데이트 확인', 'update', true);
  const dlBtn = sbtn('새 버전 받기', 'download');
  dlBtn.style.display = 'none';
  updRow.append(updBtn, dlBtn, sbtn('다운로드 페이지', 'open-github'));
  const updMsg = note();
  pages.info.append(infoName, infoGrid, updRow, updMsg);

  root.append(sp);
  const setBtn = ibtn('settings', '설정 (믹서 · API · 언어 · 정보)', 'settings');
  ctrlR.append(setBtn);

  const SP = { open: false, tab: 'mixer', upd: null, testing: false };
  function openSettings(open, tab) {
    SP.open = open != null ? open : !SP.open;
    if (tab) SP.tab = tab;
    sp.classList.toggle('ytm5-open', SP.open);
    setBtn.classList.toggle('ytm5-on-soft', SP.open);
    if (SP.open) {
      toggleVolPop(false);
      if (SP.tab === 'info' && !SP.upd) checkUpdate();
    }
    renderSettings();
  }
  function renderMixer() {
    eqIns.forEach(([r, v], i) => { r.value = String(MX.gains[i]); v.textContent = (MX.gains[i] > 0 ? '+' : '') + MX.gains[i] + ' dB'; });
    balIn.value = String(MX.balance);
    balVal.textContent = MX.balance === 0 ? 'C' : (MX.balance < 0 ? 'L ' : 'R ') + Math.abs(MX.balance);
    const cur = Object.keys(EQ_PRESETS).find((k) => EQ_PRESETS[k].every((g, i) => g === MX.gains[i]));
    for (const k in presetBtns) presetBtns[k].classList.toggle('ytm5-on', k === cur);
    mixState.textContent = MX.state === 'on' ? T('적용 중') : MX.state === 'wait' ? T('YouTube Music 화면을 한 번 누르면 적용돼요') : MX.state === 'error' ? T('이 페이지에서는 믹서를 켤 수 없어요') + (MX.err ? ` (${MX.err})` : '') : '';
    root.dataset.mixer = MX.state;
  }
  function renderSettings() {
    for (const id in tabBtns) tabBtns[id].classList.toggle('ytm5-on', id === SP.tab);
    for (const id in pages) pages[id].style.display = id === SP.tab ? '' : 'none';
    renderMixer();
    keyState.textContent = S.hasKey ? T('Gemini API 키: 등록됨 ✓') : T('Gemini API 키: 등록 안 됨');
    keyState.classList.toggle('ytm5-warn', !S.hasKey);
    autoIn.checked = S.aiAuto !== false;
    testBtn.disabled = SP.testing || !S.hasKey;
    for (const c in langBtns) langBtns[c].classList.toggle('ytm5-on', c === (S.uiLangPref || 'auto'));
    renderKaraokeSettings();
  }
  function checkUpdate() {
    updMsg.textContent = T('확인 중…'); updMsg.className = 'ytm5-sp-note';
    dlBtn.style.display = 'none';
    send({ type: 'checkUpdate' }).then((r) => {
      SP.upd = r || { ok: false };
      if (!r || !r.ok) { updMsg.textContent = (r && r.message) || T('업데이트 정보를 가져오지 못했어요'); updMsg.className = 'ytm5-sp-note ytm5-err'; return; }
      if (r.newer) {
        updMsg.textContent = T('새 버전 v{v}이(가) 있어요. 받은 zip을 풀어 기존 폴더에 덮어쓰고 chrome://extensions 에서 ↻를 누르세요.', { v: r.latest });
        updMsg.className = 'ytm5-sp-note ytm5-ok';
        dlBtn.style.display = '';
        dlBtn.dataset.url = r.zip || r.url;
      } else {
        updMsg.textContent = T('최신 버전이에요 (v{v})', { v: r.current });
        updMsg.className = 'ytm5-sp-note ytm5-ok';
      }
    });
  }
  const openUrl = (url) => send({ type: 'openUrl', url });
  // 이스터에그: 만든이 이름을 2초 안에 5번 누르면 Google Scholar 프로필
  let eggTimes = [];
  authorEl.addEventListener('click', () => {
    const now = Date.now();
    eggTimes = eggTimes.filter((t) => now - t < 2000).concat(now);
    if (eggTimes.length >= 5) { eggTimes = []; authorEl.classList.add('ytm5-egg'); setTimeout(() => authorEl.classList.remove('ytm5-egg'), 700); openUrl(SCHOLAR); }
  });
  siteLink.addEventListener('click', () => openUrl(GITHUB));
  sp.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  sp.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tab) { SP.tab = b.dataset.tab; if (SP.tab === 'info' && !SP.upd) checkUpdate(); renderSettings(); return; }
    if (b.dataset.act === 'sp-close') { openSettings(false); return; }
    if (b.dataset.preset) { MX.gains = EQ_PRESETS[b.dataset.preset].slice(); mixerSave(); mixerEnsure().then(renderMixer); renderMixer(); return; }
    if (b.dataset.lang) { S.uiLangPref = b.dataset.lang; store.set({ uiLang: b.dataset.lang }); renderSettings(); return; }
    switch (b.dataset.sp) {
      case 'mix-reset': MX.gains = [0, 0, 0, 0, 0]; MX.balance = 0; mixerSave(); mixerEnsure().then(renderMixer); renderMixer(); break;
      case 'open-options': send({ type: 'openOptions' }); break;
      case 'open-aistudio': openUrl(AISTUDIO); break;
      case 'open-github': openUrl(GITHUB + '/releases/latest'); break;
      case 'download': openUrl(b.dataset.url || GITHUB + '/releases/latest'); break;
      case 'update': checkUpdate(); break;
      case 'test': runTest(); break;
      case 'k-toggle': karaokeOn(); break;
      case 'k-mic': if (K.on) micConnect(); break;
      case 'k-perm': send({ type: 'micPermission' }); break;
      case 'k-logclear': K.log = []; store.set({ karaokeLog: [] }); renderKaraokeSettings(); break;
    }
  });
  eqIns.forEach(([r], i) => r.addEventListener('input', () => {
    MX.gains[i] = parseInt(r.value, 10) || 0;
    mixerSave(); mixerEnsure().then(renderMixer); renderMixer();
  }));
  balIn.addEventListener('input', () => {
    MX.balance = parseInt(balIn.value, 10) || 0;
    mixerSave(); mixerEnsure().then(renderMixer); renderMixer();
  });
  autoIn.addEventListener('change', () => { S.aiAuto = autoIn.checked; store.set({ aiAuto: autoIn.checked }); });
  function runTest() {
    SP.testing = true; renderSettings();
    const t0 = Date.now();
    testMsg.className = 'ytm5-sp-note';
    testMsg.textContent = T('1단계 · API 키 확인') + '…';
    send({ type: 'geminiTest' }).then((r) => {
      SP.testing = false; renderSettings();
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      if (r && r.ok) { testMsg.textContent = T('연결 성공 ({model}, {s}초)', { model: r.model, s: secs }); testMsg.className = 'ytm5-sp-note ytm5-ok'; }
      else { testMsg.textContent = (r && r.message) || T('연결에 실패했어요.'); testMsg.className = 'ytm5-sp-note ytm5-err'; }
    });
  }
  try {
    chrome.runtime.onMessage.addListener((m) => {
      if (m && m.type === 'testProgress' && SP.testing) testMsg.textContent = T(m.step === 2 ? '2단계 · AI 응답 확인' : '1단계 · API 키 확인') + (m.model ? ` (${m.model})` : '') + '…';
    });
  } catch (e) { /* 무시 */ }

  // ---------- 노래방 모드 (시험판) ----------
  // 켜면 패널이 노래방 화면으로 바뀜: 곡 제목·가수 → 음정·박자·종합 점수 → 원곡 기준 음정 그래프 → 가사 3줄
  // 그래프: 네모 = 원곡에서 뽑은 음표, 선 = 마이크로 부른 내 음 (옥타브 무시, 원곡 높이에 맞춰 그림)
  // 처음 부르는 곡은 지나간 음표만 보이고, 한 번 부른 곡은 저장해 둔 음표로 앞으로 나올 음표도 보여줌
  const PZ = window.YTM5Pitch;
  const kBox = el('div', 'ytm5-kbox');
  const kHead = el('div', 'ytm5-khead');
  const kTitle = el('div', 'ytm5-ktitle');
  const kArtist = el('div', 'ytm5-kartist');
  kHead.append(kTitle, kArtist);
  const kCards = el('div', 'ytm5-kcards');
  const card = (label, cls) => {
    const c = el('div', 'ytm5-kcard' + (cls ? ' ' + cls : ''));
    const v = el('span', 'ytm5-kval', '—');
    c.append(bindT(el('span', 'ytm5-klab'), 'textContent', label), v);
    kCards.append(c);
    return v;
  };
  const cPitch = card('음정'), cTiming = card('박자'), cTotal = card('종합', 'ytm5-ktotal');
  const kPanel = el('div', 'ytm5-kpanel');
  const kPHead = el('div', 'ytm5-kphead');
  const kStatus = el('span', 'ytm5-kstatus');
  const kMyNote = el('span', 'ytm5-kmynote', '—');
  const kPRight = el('span', 'ytm5-kpright');
  kPRight.append(kStatus, kMyNote);
  kPHead.append(bindT(el('span', 'ytm5-kptitle'), 'textContent', '원곡 기준 음정'), kPRight);
  const kWrap = el('div', 'ytm5-kwrap');
  const kCanvas = document.createElement('canvas');
  const kMsg = el('div', 'ytm5-kmsg');
  kWrap.append(kCanvas, kMsg);
  const kLegend = el('div', 'ytm5-klegend');
  const lg = (cls, label) => { const s = el('span', 'ytm5-klg'); s.append(el('i', cls), bindT(el('span'), 'textContent', label)); return s; };
  const kHint = el('span', 'ytm5-khint');
  kLegend.append(lg('ytm5-sw-note', '네모 원곡 기준'), lg('ytm5-sw-line', '선 라이브 음정'), kHint);
  kPanel.append(kPHead, kWrap, kLegend);
  kBox.append(kHead, kCards, kPanel);
  main.insertBefore(kBox, body);

  // 설정 패널 '노래방' 탭
  const kToggle = sbtn('노래방 모드 켜기', 'k-toggle', true);
  const kMicState = el('div', 'ytm5-sp-big');
  const kMicRow = row();
  const kMicBtn = sbtn('마이크 다시 연결', 'k-mic');
  const kPermBtn = sbtn('마이크 권한 허용 페이지', 'k-perm');
  kMicRow.append(kMicBtn, kPermBtn);
  const kCutLab = el('label', 'ytm5-sp-check');
  const kCutIn = document.createElement('input'); kCutIn.type = 'checkbox'; kCutIn.tabIndex = -1;
  kCutLab.append(kCutIn, bindT(el('span'), 'textContent', '보컬 줄이기 (노래방 모드에서만)'));
  const kCutGrid = el('div', 'ytm5-sp-eq');
  const kCutRange = document.createElement('input');
  kCutRange.type = 'range'; kCutRange.min = '20'; kCutRange.max = '100'; kCutRange.step = '5'; kCutRange.tabIndex = -1;
  const kCutVal = el('span', 'ytm5-sp-val');
  kCutGrid.append(bindT(el('span', 'ytm5-sp-lab'), 'textContent', '줄이는 정도'), kCutRange, kCutVal);
  const kMono = note('ytm5-err');
  const kInfo = bindT(note(), 'textContent', '시험판: 원곡 멜로디는 보컬과 반주가 섞인 소리에서 대략 뽑은 값이라 틀릴 수 있어요. 이어폰을 쓰면 마이크에 원곡 소리가 덜 들어가 더 정확해요. 단축키 Alt+K');
  const kGrade = bindT(note(), 'textContent', '채점: 음정은 음표 동안 평균 차이(PERFECT ≤0.35반음, GREAT ≤0.7, GOOD ≤1.2), 박자는 음표 높이에 도착한 시각(PERFECT ≤0.1초, GREAT ≤0.2, GOOD ≤0.3). 종합 = 음정 70% + 박자 30%, 100점 만점.');
  const kLogHead = row();
  kLogHead.append(bindT(el('span', 'ytm5-sp-lab'), 'textContent', '곡별 측정 기록 (최근 20곡)'), sbtn('기록 지우기', 'k-logclear'));
  const kLogBox = el('div', 'ytm5-klog');
  pages.karaoke.append(row().appendChild(kToggle).parentNode, kMicState, kMicRow, kCutLab, kCutGrid, kMono, kInfo, kGrade, kLogHead, kLogBox);
  kCutIn.addEventListener('change', () => { K.cut = kCutIn.checked; kSave(); mixerApply(); renderKaraokeSettings(); });
  kCutRange.addEventListener('input', () => { K.cutAmt = (parseInt(kCutRange.value, 10) || 70) / 100; kSave(); mixerApply(); renderKaraokeSettings(); });
  function kSave() { store.set({ karaoke: { cut: K.cut, cutAmt: K.cutAmt } }); }

  // ---------- 곡별 음표 저장 (다음 재생 때 앞으로 나올 음표를 보여주려고) ----------
  const kNotesKey = (key) => 'kn:' + key;
  function kLoadCache(key) {
    K.cache = []; K.cacheKey = key;
    if (!key) return;
    store.get([kNotesKey(key)]).then((v) => {
      const d = v[kNotesKey(key)];
      if (key === K.cacheKey && d && Array.isArray(d.n)) K.cache = d.n.map(([t0, t1, midi]) => ({ t0, t1, midi }));
    });
  }
  function kSaveCache() {
    if (!K.notes || !K.cacheKey || !K.cov.length) return;
    const live = K.notes.notes.slice();
    if (!live.length) return;
    const covered = (n) => K.cov.some(([a, b]) => n.t0 < b && n.t1 > a);
    const merged = K.cache.filter((n) => !covered(n)).concat(live).sort((a, b) => a.t0 - b.t0);
    const r2 = (x) => Math.round(x * 100) / 100;
    const key = K.cacheKey;
    store.get(['knIdx']).then((v) => {
      const idx = v.knIdx || {};
      idx[key] = Date.now();
      const keys = Object.keys(idx).sort((a, b) => idx[b] - idx[a]);
      const drop = keys.slice(150); // 최근 150곡까지만 보관
      drop.forEach((k) => delete idx[k]);
      store.set({ knIdx: idx, [kNotesKey(key)]: { n: merged.map((n) => [r2(n.t0), r2(n.t1), n.midi]), at: Date.now() } });
      if (drop.length) chrome.storage.local.remove(drop.map(kNotesKey));
    });
    if (key === K.cacheKey) K.cache = merged;
  }

  function kReset() {
    K.mel = PZ.makeMelody(); K.stats = PZ.makeStats(); K.notes = PZ.makeNotes(); K.scorer = PZ.makeScorer();
    K.melHist = []; K.micHist = []; K.pending = []; K.judgeQ = []; K.cov = []; K.lastJudge = null;
    K.key = S.key; K.songTitle = (S.track && S.track.title) || ''; K.songArtist = (S.track && S.track.artist) || '';
    K.startT = null;
    kLoadCache(S.key);
    renderKCards();
  }
  function kEndSong() { // 곡을 마치거나 넘길 때: 남은 음표 마무리, 저장, 기록
    if (!K.notes) return;
    K.notes.flush().forEach((n) => K.judgeQ.push(n));
    kJudge(true);
    kSaveCache();
    saveKLog();
  }
  // 지금 시각이 가사가 있는 줄(노래 부분)인지. 싱크 가사가 없으면 항상 '노래 부분'으로 봄
  function inVocalAt(t) {
    if (S.status !== 'synced' || !S.lines.length) return true;
    ensureAdj();
    const i = C.findIndex(S.adj, t);
    if (i < 0 || !S.lines[i].text) return false;
    return t - S.adj[i].time < 10; // 긴 줄(간주 포함)은 10초까지만
  }
  function melAt(t) {
    const h = K.melHist;
    let lo = 0, hi = h.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (h[m].t < t) lo = m + 1; else hi = m; }
    let best = null;
    for (const i of [lo - 1, lo]) if (h[i] && (!best || Math.abs(h[i].t - t) < Math.abs(best.t - t))) best = h[i];
    return best && Math.abs(best.t - t) < 0.07 ? best.midi : 0;
  }
  async function karaokeOn(on) {
    const next = on != null ? on : !K.on;
    if (next === K.on) return;
    K.on = next;
    root.classList.toggle('ytm5-kon', K.on);
    if (K.on) {
      kReset();
      await mixerEnsure();
      mixerApply();
      clearInterval(K.timer);
      K.timer = setInterval(kTick, 40);
      K.saveTimer = setInterval(kSaveCache, 20000);
      kDraw();
      micConnect();
    } else {
      kEndSong();
      clearInterval(K.timer); K.timer = 0;
      clearInterval(K.saveTimer);
      micDisconnect();
      mixerApply();
    }
    renderSettings(); render(); queueFit(true);
  }
  function kTick() {
    if (!K.on) return;
    if (S.key !== K.key) { kEndSong(); kReset(); }
    if (Date.now() - (K.lastDraw || 0) > 400) kDraw(); // PIP를 열고 닫아도 그리기가 멈추지 않게
    const v = getVideo();
    if (!MX.nodes || MX.state !== 'on' || !v || v.paused || !K.mel) return;
    const t = songTime();
    if (Math.abs(t - K.lastT) > 1) { // 다른 위치로 이동: 지금까지 것은 마무리하고 새로 시작
      K.notes.flush().forEach((n) => K.judgeQ.push(n));
      kJudge(true);
      K.mel.reset(); K.notes = PZ.makeNotes(); K.melHist = []; K.micHist = []; K.pending = []; K.startT = null;
    }
    K.lastT = t;
    if (K.startT === null) K.startT = t;
    const aL = MX.nodes.aL, aR = MX.nodes.aR, N = aL.fftSize, sr = MX.ctx.sampleRate;
    if (!K.bufL || K.bufL.length !== N) { K.bufL = new Float32Array(N); K.bufR = new Float32Array(N); }
    aL.getFloatTimeDomainData(K.bufL); aR.getFloatTimeDomainData(K.bufR);
    // 모노 곡(좌우가 같음)이면 보컬 줄이기가 소리를 다 지우므로 끔
    let em = 0, es = 0;
    for (let i = 0; i < N; i += 4) { const a = K.bufL[i], b = K.bufR[i]; em += (a + b) * (a + b); es += (a - b) * (a - b); }
    K.midE = K.midE * 0.9 + em * 0.1; K.sideE = K.sideE * 0.9 + es * 0.1;
    if (K.midE > 0.05) {
      const mono = K.sideE < K.midE * 0.002;
      if (mono !== K.mono) { K.mono = mono; mixerApply(); renderKaraokeSettings(); }
    }
    const tc = t - N / 2 / sr; // 분석 창의 가운데 시각
    const o = K.mel.push(K.bufL, K.bufR, 0, sr, inVocalAt(tc), tc);
    if (o) {
      K.melHist.push({ t: o.t, midi: o.midi });
      K.stats.addMelody(inVocalAt(o.t), o.midi > 0);
      const last = K.cov[K.cov.length - 1];
      if (last && o.t - last[1] < 0.2) last[1] = o.t; else K.cov.push([o.t, o.t]);
      K.notes.push(o.t, o.midi).forEach((n) => K.judgeQ.push(n));
    }
    // 내 음: 원곡 멜로디가 확정된 시각까지 비교 (그래프 색)
    const lastMel = K.melHist.length ? K.melHist[K.melHist.length - 1].t : -1;
    while (K.pending.length && K.pending[0].t <= lastMel) {
      const m = K.pending.shift();
      m.ref = melAt(m.t);
      m.d = K.stats.addMic(m.midi, m.ref);
    }
    kJudge(false);
    const old = t - 12;
    while (K.melHist.length && K.melHist[0].t < old) K.melHist.shift();
    while (K.micHist.length && K.micHist[0].t < old - 1) K.micHist.shift();
  }
  // 끝난 음표 채점 (음표가 끝나고 0.15초 뒤 — 마이크 소리가 도착할 시간)
  function kJudge(force) {
    const now = K.lastT;
    let changed = false;
    while (K.judgeQ.length && (force || K.judgeQ[0].t1 + 0.15 <= now)) {
      const n = K.judgeQ.shift();
      if (K.startT === null || n.t0 < K.startT + 0.3 || K.mic !== 'on') continue; // 노래방을 켜기 전·마이크 없이 지나간 음표는 빼고
      const jd = K.scorer.add(n, K.micHist);
      if (!jd) continue;
      K.lastJudge = jd;
      root.dataset.kjudge = JSON.stringify({ t0: +n.t0.toFixed(2), t1: +n.t1.toFixed(2), midi: n.midi, cov: +K.lastJudge.coverage.toFixed(2), mean: +K.lastJudge.mean.toFixed(2), dt: K.lastJudge.dt == null ? null : +K.lastJudge.dt.toFixed(2), mic: K.micHist.length }); // 테스트 실패 시 원인 확인용
      changed = true;
    }
    if (changed) renderKCards();
  }
  const GRADE_CLS = { PERFECT: 'ytm5-g-perfect', GREAT: 'ytm5-g-great', GOOD: 'ytm5-g-good', MISS: 'ytm5-g-miss' };
  function renderKCards() {
    const j = K.lastJudge;
    for (const [elv, g] of [[cPitch, j && j.pitch], [cTiming, j && j.timing]]) {
      elv.textContent = g || '—';
      elv.className = 'ytm5-kval' + (g ? ' ' + GRADE_CLS[g] : '');
      if (g) { elv.classList.remove('ytm5-pop-in'); void elv.offsetWidth; elv.classList.add('ytm5-pop-in'); }
    }
    cTotal.textContent = K.scorer && K.scorer.st.n ? K.scorer.total().toFixed(2) : '—';
  }
  function onMic(d) {
    if (!K.on) return;
    K.micLevel = d.rms;
    const v = getVideo();
    if (!v || v.paused) return;
    const t = songTime() - (Date.now() - d.at) / 1000;
    const voiced = d.f0 > 0 && d.conf > 0.5 && d.rms > 0.006;
    const m = { t, midi: voiced ? PZ.hzToMidi(d.f0) : 0, d: null, ref: undefined };
    K.micHist.push(m);
    if (voiced) { K.pending.push(m); K.lastVoiced = Date.now(); }
  }
  async function micConnect() {
    K.mic = 'starting'; K.micErr = ''; renderKaraokeSettings();
    const r = await send({ type: 'micStart' });
    if (!K.on) return;
    if (!r || !r.ok) {
      K.mic = r && r.need === 'permission' ? 'need' : 'error';
      K.micErr = r ? r.message || r.error || '' : '';
      renderKaraokeSettings();
      return;
    }
    try { if (K.port) K.port.disconnect(); } catch (e) { /* 무시 */ }
    try {
      K.port = chrome.runtime.connect({ name: 'ytm5-mic' });
      K.port.onMessage.addListener(onMic);
      K.port.onDisconnect.addListener(() => { K.port = null; if (K.on && K.mic === 'on') { K.mic = 'error'; K.micErr = T('마이크 연결이 끊겼어요'); renderKaraokeSettings(); } });
      K.mic = 'on'; K.micLabel = r.label || '';
    } catch (e) { K.mic = 'error'; K.micErr = String((e && e.message) || e); }
    renderKaraokeSettings();
  }
  function micDisconnect() {
    try { if (K.port) K.port.disconnect(); } catch (e) { /* 무시 */ }
    K.port = null; K.mic = 'off';
    send({ type: 'micStop' });
  }
  function saveKLog() {
    if (!K.stats || K.stats.s.vocalFrames < 75) return; // 노래 부분 3초 이상일 때만
    const st = K.stats.s;
    const e = {
      title: K.songTitle, artist: K.songArtist,
      detect: Math.round(100 * K.stats.detectRate()),
      match: st.both >= 30 ? Math.round(100 * K.stats.matchRate()) : null,
      score: K.scorer && K.scorer.st.n >= 3 ? Math.round(K.scorer.total() * 100) / 100 : null,
      sang: Math.round(st.micFrames * 0.032), at: Date.now(),
    };
    K.log = [e].concat(K.log).slice(0, 20);
    store.set({ karaokeLog: K.log });
    renderKaraokeSettings();
  }
  const MIC_TEXT = { off: '마이크: 꺼짐', starting: '마이크: 연결 중…', on: '마이크: 연결됨 ✓', need: '마이크: 권한이 필요해요', error: '마이크: 연결하지 못했어요' };
  function renderKaraokeSettings() {
    if (!pages.karaoke) return;
    kToggle.textContent = T(K.on ? '노래방 모드 끄기' : '노래방 모드 켜기');
    const ms = MIC_TEXT[K.mic] || '';
    kMicState.textContent = T(ms) + (K.mic === 'on' && K.micLabel ? ` (${K.micLabel})` : K.mic === 'error' && K.micErr ? ` (${K.micErr})` : '');
    kMicState.classList.toggle('ytm5-warn', K.mic === 'need' || K.mic === 'error');
    kMicBtn.style.display = K.on && K.mic !== 'on' && K.mic !== 'starting' ? '' : 'none';
    kPermBtn.style.display = K.mic === 'need' ? '' : 'none';
    kCutIn.checked = K.cut;
    kCutRange.value = String(Math.round(K.cutAmt * 100));
    kCutVal.textContent = Math.round(K.cutAmt * 100) + '%';
    kCutGrid.style.opacity = K.cut ? '' : '0.4';
    kMono.textContent = K.on && K.mono ? T('이 곡은 좌우 소리가 같아(모노) 보컬 줄이기를 쓸 수 없어요') : '';
    kLogBox.textContent = '';
    if (!K.log.length) kLogBox.append(bindT(el('div', 'ytm5-sp-note'), 'textContent', '아직 기록이 없어요. 노래방 모드를 켜고 한 곡을 불러 보세요.'));
    for (const e of K.log) {
      const r = el('div', 'ytm5-klog-row');
      const name = el('span', 'ytm5-klog-name', e.title + (e.artist ? ' · ' + e.artist : ''));
      const val = el('span', 'ytm5-klog-val', (e.score != null ? T('종합 {s}', { s: e.score.toFixed(2) }) + ' · ' : '') + T('검출 {a}% · 일치 {b}', { a: e.detect, b: e.match == null ? '—' : e.match + '%' }) + ` · ${Math.floor(e.sang / 60)}:${String(e.sang % 60).padStart(2, '0')}`);
      r.append(name, val);
      kLogBox.append(r);
    }
  }
  // ---------- 그래프 그리기 ----------
  const MATCH = '#41e6d9', NEAR = '#ffd166', OFF = '#ff6b6b';
  function kRefNotes(now, t0, t1) {
    // 이번에 뽑은 음표(지금 만드는 중인 음 포함) + 이번에 아직 안 지나간 구간의 저장된 음표
    const live = K.notes ? K.notes.notes.filter((n) => n.t1 > t0 && n.t0 < t1) : [];
    const open = K.notes && K.notes.current();
    if (open) live.push(open);
    const covered = (n) => K.cov.some(([a, b]) => n.t0 < b + 0.1 && n.t1 > a - 0.1);
    const cached = K.cache.filter((n) => n.t1 > t0 && n.t0 < t1 && !covered(n));
    return { live, cached };
  }
  function kDraw() {
    K.lastDraw = Date.now();
    if (!K.on) return;
    const win = kCanvas.ownerDocument.defaultView || window;
    try { win.requestAnimationFrame(() => { if (K.on) kDraw(); }); } catch (e) { /* 창 닫힘 */ }
    kTitle.textContent = (S.track && S.track.title) || '';
    kArtist.textContent = (S.track && S.track.artist) || '';
    const w = kWrap.clientWidth, h = kWrap.clientHeight;
    if (!w || !h) return;
    const dpr = win.devicePixelRatio || 1;
    if (kCanvas.width !== Math.round(w * dpr) || kCanvas.height !== Math.round(h * dpr)) { kCanvas.width = Math.round(w * dpr); kCanvas.height = Math.round(h * dpr); }
    const g = kCanvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const fg = (win.getComputedStyle(root).getPropertyValue('--ytm5-fg') || '255, 255, 255').trim();
    const now = songTime();
    const gut = 34, past = 5, ahead = 4.5;
    const nowX = gut + (w - gut) * (past / (past + ahead));
    const X = (t) => gut + ((t - (now - past)) / (past + ahead)) * (w - gut);
    const ref = kRefNotes(now, now - past - 0.5, now + ahead + 0.5);
    const allRef = ref.live.concat(ref.cached);
    // 가운데 음 높이: 화면 안 음표(없으면 내 음)의 중앙값을 천천히 따라감
    const pool = allRef.length ? allRef.map((n) => n.midi) : K.micHist.filter((m) => m.midi && m.t > now - 4).map((m) => m.midi);
    if (pool.length) { const s2 = pool.slice().sort((a, b) => a - b); const med = s2[s2.length >> 1]; K.center += (med - K.center) * 0.06; }
    const span = h >= 170 ? 24 : h >= 120 ? 18 : 13;
    const semi = (h - 12) / span;
    const Y = (m) => h / 2 - (m - K.center) * semi;
    // 눈금: 반음마다 옅게, 3반음마다(C·D#·F#·A) 이름
    g.font = '10.5px system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (let m = Math.ceil(K.center - span / 2); m <= Math.floor(K.center + span / 2); m++) {
      const y = Math.round(Y(m)) + 0.5;
      const lab = ((m % 3) + 3) % 3 === 0;
      g.strokeStyle = `rgba(${fg}, ${lab ? 0.13 : 0.05})`;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(gut, y); g.lineTo(w, y); g.stroke();
      if (lab && y > 6 && y < h - 6) { g.fillStyle = `rgba(${fg}, 0.6)`; g.fillText(PZ.noteName(m), 2, y); }
    }
    // 원곡 음표 (네모)
    const rh = Math.max(5, semi * 0.95);
    const rect = (n, a) => {
      const x0 = Math.max(gut, X(n.t0)), x1 = Math.min(w, X(n.t1));
      if (x1 <= x0) return;
      g.fillStyle = `rgba(${fg}, ${a})`;
      g.fillRect(x0, Y(n.midi) - rh / 2, x1 - x0, rh);
    };
    for (const n of ref.cached) rect(n, n.t0 > now ? 0.5 : 0.32);
    for (const n of ref.live) rect(n, 0.55);
    root.dataset.kahead = String(ref.cached.filter((n) => n.t0 > now).length); // 앞으로 나올 음표 수 (테스트용)
    // 내 음 (선): 초록 = ±1반음, 노랑 = ±2.5반음, 빨강 = 그 밖, 흰색 = 아직 비교 전
    g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round';
    let prev = null, last = null;
    for (const m of K.micHist) {
      if (m.t < now - past - 0.1 || !m.midi) { prev = null; continue; }
      const rm = m.ref || melAt(m.t) || (prev && prev.rm) || K.center;
      const y = Y(PZ.foldNear(m.midi, rm));
      const col = m.d == null ? `rgba(${fg}, 0.92)` : Math.abs(m.d) <= 1 ? MATCH : Math.abs(m.d) <= 2.5 ? NEAR : OFF;
      if (prev && m.t - prev.t < 0.1 && Math.abs(y - prev.y) < h / 3) {
        g.strokeStyle = col; g.shadowColor = col; g.shadowBlur = 6;
        g.beginPath(); g.moveTo(X(prev.t), prev.y); g.lineTo(X(m.t), y); g.stroke();
      }
      prev = { t: m.t, y, rm };
      last = m;
    }
    g.shadowBlur = 0;
    // 지금 선 (위쪽 동그라미) + 지금 내 음 점
    g.strokeStyle = `rgba(${fg}, 0.85)`; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(Math.round(nowX) + 0.5, 6); g.lineTo(Math.round(nowX) + 0.5, h); g.stroke();
    g.fillStyle = `rgba(${fg}, 0.95)`;
    g.beginPath(); g.arc(nowX, 5, 4, 0, Math.PI * 2); g.fill();
    if (last && now - last.t < 0.35 && prev) { g.beginPath(); g.arc(nowX, prev.y, 5, 0, Math.PI * 2); g.fill(); }
    // 마이크 크기 (오른쪽 끝 막대)
    if (K.mic === 'on') {
      const lv = Math.min(1, Math.sqrt((K.micLevel || 0) / 0.2));
      g.fillStyle = `rgba(${fg}, 0.12)`; g.fillRect(w - 4, 4, 3, h - 8);
      g.fillStyle = lv > 0.05 ? MATCH : `rgba(${fg}, 0.3)`; g.fillRect(w - 4, h - 4 - (h - 8) * lv, 3, (h - 8) * lv);
    }
    // 글자
    const v = getVideo();
    const singing = K.mic === 'on' && v && !v.paused && Date.now() - (K.lastVoiced || 0) < 1500;
    kStatus.textContent = K.mic !== 'on' ? T('마이크 연결 안 됨') : T(singing ? '측정 중' : '측정 대기');
    kStatus.classList.toggle('ytm5-on', !!singing);
    kMyNote.textContent = last && now - last.t < 0.5 ? PZ.noteName(last.midi) : '—';
    kHint.textContent = K.cache.length ? '' : T('처음 부르는 곡은 앞으로 나올 음표가 다음 재생부터 보여요');
    let msg = '';
    if (MX.state === 'wait') msg = T('YouTube Music 화면을 한 번 누르면 시작돼요');
    else if (MX.state === 'error') msg = T('이 페이지에서는 소리를 분석할 수 없어요');
    else if (K.mic === 'need') msg = T('마이크 권한이 필요해요 · ⚙ → 노래방에서 허용해 주세요');
    else if (K.mic === 'error') msg = T('마이크를 연결하지 못했어요 · ⚙ → 노래방');
    else if (K.mic === 'starting') msg = T('마이크 연결 중…');
    kMsg.textContent = msg;
  }
  window.addEventListener('pagehide', () => { if (K.on) kSaveCache(); });

  // 언어가 바뀌면 고정 글자와 화면을 다시 씀
  I18N.init(() => { applyStaticLang(); renderSettings(); render(); queueFit(true); }).then(() => { applyStaticLang(); render(); });

  document.addEventListener('fullscreenchange', mount);

  // ---------- 시작 ----------
  try {
    fetch(chrome.runtime.getURL('content.css')).then((r) => r.text()).then((t) => { cssText = t; }).catch(() => {});
  } catch (e) { /* 무시 */ }

  store.get(['offsets', 'pos', 'visible', 'listOpen', 'ctrlOpen', 'geminiKey', 'aiAuto', 'mixer', 'uiLang', 'karaoke', 'karaokeLog']).then((v) => {
    if (v.karaoke) { K.cut = v.karaoke.cut !== false; K.cutAmt = v.karaoke.cutAmt || 0.7; }
    if (Array.isArray(v.karaokeLog)) K.log = v.karaokeLog;
    if (v.mixer) { MX.gains = (v.mixer.gains || MX.gains).slice(0, 5); MX.balance = v.mixer.balance || 0; }
    S.uiLangPref = v.uiLang || 'auto';
    if (mixerNeeded()) mixerEnsure().then(renderMixer);
    S.hasKey = !!String(v.geminiKey || '').trim();
    S.aiAuto = v.aiAuto !== false;
    offsets = v.offsets || {};
    savedPos = v.pos || null;
    S.visible = v.visible !== false;
    S.listOpen = v.listOpen !== false;
    S.ctrlOpen = v.ctrlOpen !== false;
    renderControls();
    buildQueue();
    poll();
    setInterval(poll, 400);
    setInterval(tick, 50);
    setInterval(pollPlayer, 500);
    setInterval(syncTime, 300);
    syncTime();
  });
})();
