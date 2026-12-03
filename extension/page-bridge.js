/*
 * Lyrics for YouTube Music - 페이지 브리지 (YouTube Music 페이지 안에서 실행, world: MAIN)
 * YouTube Music 자체 기능(반복·볼륨·음소거·재생목록)을 호출하고 결과를 content script에 돌려줌.
 * 참고: Pear Desktop(구 th-ch/youtube-music)이 사용하는 방식과 같음
 *   ytmusic-player-bar.getState().queue.repeatMode / onRepeatButtonClick() / updateVolume() / onVolumeClick()
 *   #queue.queue.getItems() / #queue.dispatch({ type: 'SET_INDEX' }) / #movie_player.getVolume() 등
 */
(() => {
  'use strict';
  if (window.__ytm5Bridge) return;
  window.__ytm5Bridge = true;

  const ORDER = ['NONE', 'ALL', 'ONE']; // YouTube Music 반복 버튼이 바뀌는 순서
  const $ = (s) => document.querySelector(s);
  const bar = () => $('ytmusic-player-bar');
  const api = () => $('#movie_player');
  const queueEl = () => $('#queue');

  function text(o) {
    if (!o) return '';
    if (typeof o.simpleText === 'string') return o.simpleText;
    if (Array.isArray(o.runs)) return o.runs.map((r) => r.text || '').join('');
    return '';
  }
  function rendererOf(it) {
    if (!it) return null;
    if (it.playlistPanelVideoRenderer) return it.playlistPanelVideoRenderer;
    const w = it.playlistPanelVideoWrapperRenderer;
    return (w && w.primaryRenderer && w.primaryRenderer.playlistPanelVideoRenderer) || null;
  }
  function pickThumb(t) {
    const list = (t && t.thumbnails) || [];
    if (!list.length) return '';
    const ok = list.find((x) => (x.width || 0) >= 96);
    return (ok || list[list.length - 1]).url || '';
  }
  function getItems() {
    try { const q = queueEl(); if (q && q.queue && q.queue.getItems) return q.queue.getItems() || []; } catch (e) { /* 다음 방법 */ }
    try { return bar().getState().queue.items || []; } catch (e) { return null; }
  }
  function repeatMode() {
    try { return bar().getState().queue.repeatMode || 'NONE'; } catch (e) { return null; }
  }
  function click(sel) {
    const b = $(sel);
    if (b) { b.click(); return true; }
    return false;
  }
  function hash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }
  function volState() {
    const a = api();
    return {
      volume: a && a.getVolume ? a.getVolume() : null,
      muted: a && a.isMuted ? a.isMuted() : null,
    };
  }

  const handlers = {
    // 현재 상태 (반복·볼륨·재생목록). 재생목록은 바뀌었을 때만 전체를 보냄
    state({ sig }) {
      const items = getItems();
      let list = null, selected = -1, qsig = null;
      if (items) {
        const rs = items.map(rendererOf);
        qsig = items.length + ':' + hash(rs.map((r) => (r ? r.videoId : '-')).join(','));
        selected = rs.findIndex((r) => r && r.selected);
        if (selected < 0) { try { selected = bar().getState().queue.selectedItemIndex; } catch (e) { /* 없음 */ } }
        if (qsig !== sig) {
          list = rs.map((r) => (r ? {
            title: text(r.title),
            artist: text(r.shortBylineText) || text(r.longBylineText),
            length: text(r.lengthText),
            thumb: pickThumb(r.thumbnail),
          } : null));
        }
      }
      let vid = null;
      try { const a = api(); const d = a && a.getVideoData && a.getVideoData(); vid = (d && d.video_id) || null; } catch (e) { /* 없음 */ }
      return Object.assign({ repeat: repeatMode(), qsig, selected, list, hasQueue: !!items, vid }, volState());
    },
    // 곡별 재생 시간: YouTube Music은 곡이 이어서 재생될 때 <video>의 시간을 0으로 되돌리지 않는 경우가 있음
    // → 플레이어가 아는 "이 곡 기준" 시간·길이와 <video> 시간을 같은 순간에 같이 돌려줌
    time() {
      const a = api();
      const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
      let vid = null;
      try { const d = a && a.getVideoData && a.getVideoData(); vid = (d && d.video_id) || null; } catch (e) { /* 없음 */ }
      return {
        ct: a && typeof a.getCurrentTime === 'function' ? a.getCurrentTime() : null,
        dur: a && typeof a.getDuration === 'function' ? a.getDuration() : null,
        vt: v ? v.currentTime : null,
        vid,
      };
    },
    seek({ t }) {
      const a = api();
      if (a && typeof a.seekTo === 'function') { a.seekTo(Math.max(0, Number(t) || 0), true); return { ok: true }; }
      return { ok: false };
    },
    prev() { return { ok: click('.previous-button.ytmusic-player-bar, ytmusic-player-bar .previous-button') }; },
    next() { return { ok: click('.next-button.ytmusic-player-bar, ytmusic-player-bar .next-button') }; },
    toggle() {
      const a = api();
      if (a && a.getPlayerState) {
        const s = a.getPlayerState(); // 1 재생, 2 멈춤, 3 버퍼링
        if (s === 1 || s === 3) a.pauseVideo(); else a.playVideo();
        return { ok: true };
      }
      return { ok: click('#play-pause-button') };
    },
    repeat({ mode }) {
      const cur = repeatMode();
      const b = bar();
      if (cur == null || !b || ORDER.indexOf(mode) < 0) return { ok: false };
      const d = (ORDER.indexOf(mode) - ORDER.indexOf(cur) + 3) % 3;
      for (let i = 0; i < d; i++) {
        if (typeof b.onRepeatButtonClick === 'function') b.onRepeatButtonClick();
        else click('ytmusic-player-bar .repeat');
      }
      return { ok: true, repeat: repeatMode() };
    },
    volume({ value }) {
      const b = bar(), a = api();
      const v = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
      if (b && typeof b.updateVolume === 'function') b.updateVolume(v);
      else if (a && a.setVolume) a.setVolume(v);
      if (v > 0 && a && a.isMuted && a.isMuted()) { // 음소거 상태에서 볼륨을 올리면 음소거 해제
        if (b && typeof b.onVolumeClick === 'function') b.onVolumeClick();
        else if (a.unMute) a.unMute();
      }
      return volState();
    },
    mute() {
      const b = bar(), a = api();
      if (b && typeof b.onVolumeClick === 'function') b.onVolumeClick();
      else if (a && a.isMuted) { if (a.isMuted()) a.unMute(); else a.mute(); }
      return volState();
    },
    // YouTube Music 자체 가사 (지금 재생 중인 영상 ID 기준 → 정확히 그 곡의 가사)
    async ytmLyrics({ videoId }) {
      const app = $('ytmusic-app');
      if (!app || !app.networkManager || typeof app.networkManager.fetch !== 'function') return { ok: false };
      const next = await app.networkManager.fetch('/next?prettyPrint=false', { videoId });
      const tabs = next && next.contents && next.contents.singleColumnMusicWatchNextResultsRenderer &&
        next.contents.singleColumnMusicWatchNextResultsRenderer.tabbedRenderer &&
        next.contents.singleColumnMusicWatchNextResultsRenderer.tabbedRenderer.watchNextTabbedResultsRenderer &&
        next.contents.singleColumnMusicWatchNextResultsRenderer.tabbedRenderer.watchNextTabbedResultsRenderer.tabs;
      if (!Array.isArray(tabs)) return { ok: true };
      const tab = tabs.find((t) => {
        const be = t && t.tabRenderer && t.tabRenderer.endpoint && t.tabRenderer.endpoint.browseEndpoint;
        const cfg = be && be.browseEndpointContextSupportedConfigs && be.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig;
        return cfg && cfg.pageType === 'MUSIC_PAGE_TYPE_TRACK_LYRICS';
      });
      const browseId = tab && tab.tabRenderer.endpoint.browseEndpoint.browseId;
      if (!browseId) return { ok: true };
      const br = await app.networkManager.fetch('/browse?prettyPrint=false', { browseId });
      const c = (br && br.contents) || {};
      let timed = null, plain = null, source = '';
      try {
        const lines = c.elementRenderer.newElement.type.componentType.model.timedLyricsModel.lyricsData.timedLyricsData;
        if (Array.isArray(lines) && lines.length && lines[0].cueRange) {
          timed = lines.map((l) => ({ t: parseInt(l.cueRange.startTimeMilliseconds, 10) / 1000, text: String(l.lyricLine || '').trim() }));
        } else if (Array.isArray(lines) && lines.length) {
          plain = lines.map((l) => l.lyricLine).join('\n');
        }
      } catch (e) { /* 다른 형식 */ }
      if (!timed && !plain) {
        try {
          const shelf = c.sectionListRenderer.contents[0].musicDescriptionShelfRenderer;
          plain = text(shelf.description);
          source = text(shelf.footer);
        } catch (e) { /* 가사 없음 */ }
      }
      if (plain && /^lyrics not available|가사를 사용할 수 없/i.test(plain.trim())) plain = null;
      return { ok: true, browseId, timed, plain, source };
    },
    play({ index }) {
      const q = queueEl();
      if (q && typeof q.dispatch === 'function') { q.dispatch({ type: 'SET_INDEX', payload: index }); return { ok: true }; }
      return { ok: false };
    },
  };

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.__ytm5 !== 'req') return;
    const { id, cmd, args } = e.data;
    let result = null, error = null;
    try {
      if (!handlers[cmd]) error = 'unknown command';
      else result = await handlers[cmd](args || {});
    } catch (err) {
      error = String((err && err.message) || err);
    }
    window.postMessage({ __ytm5: 'res', id, result, error }, location.origin);
  });
})();
