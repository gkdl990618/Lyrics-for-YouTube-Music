// Lyrics for YouTube Music - 설정 페이지
const $ = (id) => document.getElementById(id);
const msg = (text, cls) => { $('msg').textContent = text; $('msg').className = cls || ''; };

chrome.storage.local.get(['geminiKey', 'geminiModel', 'aiAuto'], (v) => {
  $('key').value = v.geminiKey || '';
  $('model').value = v.geminiModel || '';
  $('auto').checked = v.aiAuto !== false;
});
$('auto').addEventListener('change', () => chrome.storage.local.set({ aiAuto: $('auto').checked }));

$('show').addEventListener('click', () => {
  const k = $('key');
  k.type = k.type === 'password' ? 'text' : 'password';
  $('show').textContent = k.type === 'password' ? '보기' : '숨기기';
});

function save() {
  const key = $('key').value.trim();
  const model = $('model').value.trim();
  return new Promise((res) => chrome.storage.local.set({ geminiKey: key, geminiModel: model, aiAuto: $('auto').checked }, res));
}

$('save').addEventListener('click', async () => {
  await save();
  msg($('key').value.trim() ? '저장했어요. "연결 테스트"로 키가 맞는지 확인해 보세요.' : '키를 지웠어요.', 'ok');
});

$('test').addEventListener('click', async () => {
  await save();
  $('test').disabled = true;
  msg('확인 중…');
  chrome.runtime.sendMessage({ type: 'geminiTest' }, (r) => {
    $('test').disabled = false;
    if (chrome.runtime.lastError || !r) { msg('확장 프로그램과 연결하지 못했어요. 다시 시도해 주세요.', 'err'); return; }
    if (r.ok) msg(`연결 성공! (${r.model}) 이제 YouTube Music에서 ✨ AI로 가사 만들기를 쓸 수 있어요.`, 'ok');
    else msg(r.message || '연결에 실패했어요.', 'err');
  });
});
