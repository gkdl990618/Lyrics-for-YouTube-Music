// Lyrics for YouTube Music - 설정 페이지
const $ = (id) => document.getElementById(id);
const I = globalThis.YTM5I18n;
const T = I.T;
const msg = (text, cls) => { $('msg').textContent = text; $('msg').className = cls || ''; };

// 화면 글자를 고른 언어로 (data-i18n: 글자, data-i18n-html: 링크·굵은 글씨 포함, data-i18n-ph: 입력칸 안내)
function applyLang() {
  document.documentElement.lang = I.lang === 'zh' ? 'zh-CN' : I.lang;
  document.title = 'Lyrics for YouTube Music - ' + T('설정');
  document.querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = T(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-html]').forEach((e) => { e.innerHTML = T(e.dataset.i18nHtml); }); // 번역 사전(코드에 포함된 글)만 사용
  document.querySelectorAll('[data-i18n-ph]').forEach((e) => { e.placeholder = T(e.dataset.i18nPh); });
  $('show').textContent = T($('key').type === 'password' ? '보기' : '숨기기');
}
I.init(applyLang).then(applyLang);

chrome.storage.local.get(['geminiKey', 'geminiModel', 'aiAuto'], (v) => {
  $('key').value = v.geminiKey || '';
  $('model').value = v.geminiModel || '';
  $('auto').checked = v.aiAuto !== false;
});
$('auto').addEventListener('change', () => chrome.storage.local.set({ aiAuto: $('auto').checked }));

$('show').addEventListener('click', () => {
  const k = $('key');
  k.type = k.type === 'password' ? 'text' : 'password';
  $('show').textContent = T(k.type === 'password' ? '보기' : '숨기기');
});

// 붙여넣을 때 섞인 따옴표·공백·줄바꿈 제거
const cleanKey = (k) => String(k || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, '');
function save() {
  const key = cleanKey($('key').value);
  $('key').value = key;
  const model = $('model').value.trim();
  return chrome.storage.local.set({ geminiKey: key, geminiModel: model, aiAuto: $('auto').checked });
}

$('save').addEventListener('click', async () => {
  await save();
  msg($('key').value ? T('저장했어요. "연결 테스트"로 키가 맞는지 확인해 보세요.') : T('키를 지웠어요.'), 'ok');
});

// 연결 테스트: 단계별 진행 표시 + 걸린 시간
let testStart = 0, tick = null, curStep = 0;
function setStep(n, state, text) {
  const e = $('step' + n);
  e.className = 'step ' + (state || '');
  e.querySelector('.sv').textContent = text || '';
}
function startTick() {
  clearInterval(tick);
  tick = setInterval(() => {
    if (curStep) setStep(curStep, 'run', ((Date.now() - testStart) / 1000).toFixed(1) + T('초'));
  }, 100);
}
chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.type !== 'testProgress' || !testStart) return;
  if (m.step === 2 && curStep === 1) setStep(1, 'done', '✓');
  curStep = m.step;
  if (m.step === 2) $('step2').querySelector('span:nth-child(2)').textContent = T('2단계 · AI 응답 확인') + (m.model ? ` (${m.model})` : '');
});

$('test').addEventListener('click', async () => {
  await save();
  if (!$('key').value) { msg(T('API 키를 입력해 주세요'), 'err'); return; }
  $('test').disabled = true;
  $('steps').hidden = false;
  setStep(1, 'run', ''); setStep(2, '', '');
  $('step2').querySelector('span:nth-child(2)').textContent = T('2단계 · AI 응답 확인');
  msg('');
  testStart = Date.now(); curStep = 1; startTick();
  chrome.runtime.sendMessage({ type: 'geminiTest' }, (r) => {
    clearInterval(tick);
    const secs = ((Date.now() - testStart) / 1000).toFixed(1);
    testStart = 0;
    $('test').disabled = false;
    if (chrome.runtime.lastError || !r) { setStep(curStep || 1, 'fail', '✕'); msg(T('확장 프로그램과 연결하지 못했어요. 다시 시도해 주세요.'), 'err'); return; }
    if (r.ok) {
      setStep(1, 'done', '✓'); setStep(2, 'done', '✓');
      msg(T('연결 성공! ({model}, {s}초) 이제 YouTube Music에서 ✨ AI로 가사 만들기를 쓸 수 있어요.', { model: r.model, s: secs }), 'ok');
    } else {
      if (r.step === 2) setStep(1, 'done', '✓');
      setStep(r.step || curStep || 1, 'fail', '✕');
      msg(r.message || T('연결에 실패했어요.'), 'err');
    }
  });
});
