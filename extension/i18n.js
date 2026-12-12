/*
 * Lyrics for YouTube Music - 화면 언어 (한국어 · English · Español · 日本語 · 中文)
 * 코드에는 한국어 문장을 그대로 쓰고 T('한국어', {값})로 감싸면, 고른 언어의 번역으로 바뀜.
 * 번역 사전은 i18n-dict.js (ENTRIES: [한국어, 영어, 스페인어, 일본어, 중국어])
 */
(function (g) {
  'use strict';
  const LANGS = { ko: '한국어', en: 'English', es: 'Español', ja: '日本語', zh: '中文 (简体)' };
  const ORDER = ['en', 'es', 'ja', 'zh'];
  const MAPS = { en: new Map(), es: new Map(), ja: new Map(), zh: new Map() };
  function load(entries) {
    for (const e of entries || []) ORDER.forEach((l, i) => { if (e[i + 1]) MAPS[l].set(e[0], e[i + 1]); });
  }
  load(g.YTM5I18nEntries);

  // 'auto' = 브라우저 언어 (지원하지 않는 언어면 영어)
  function resolve(pref) {
    if (pref && pref !== 'auto' && LANGS[pref]) return pref;
    const n = String((g.navigator && g.navigator.language) || 'ko').slice(0, 2).toLowerCase();
    return LANGS[n] ? n : 'en';
  }
  let lang = resolve('auto');

  function T(ko, vars) {
    let s = (lang !== 'ko' && MAPS[lang].get(ko)) || ko;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
    return s;
  }
  // 저장된 설정(uiLang)을 읽어 적용하고, 바뀌면 onChange 호출
  function init(onChange) {
    const st = g.chrome && g.chrome.storage && g.chrome.storage.local;
    if (!st) return Promise.resolve(lang);
    const p = st.get('uiLang').then((v) => { lang = resolve(v.uiLang); return lang; });
    g.chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch.uiLang) return;
      lang = resolve(ch.uiLang.newValue);
      if (onChange) onChange(lang);
    });
    return p;
  }
  g.YTM5I18n = {
    LANGS, T, init, resolve, load,
    get lang() { return lang; },
    setLang(l) { lang = resolve(l); return lang; },
    has(l, ko) { return l === 'ko' || MAPS[l].has(ko); },
  };
})(globalThis);
