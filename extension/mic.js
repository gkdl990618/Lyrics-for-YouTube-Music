// Lyrics for YouTube Music - 마이크 권한 받기 (확장 프로그램 주소에서 한 번만 허용하면 계속 유지)
const I = globalThis.YTM5I18n, T = I.T;
const $ = (id) => document.getElementById(id);
function applyLang() {
  document.documentElement.lang = I.lang === 'zh' ? 'zh-CN' : I.lang;
  document.title = 'Lyrics for YouTube Music - ' + T('마이크 허용');
  document.querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = T(e.dataset.i18n); });
}
I.init(applyLang).then(applyLang);
function done() {
  $('msg').textContent = T('허용됐어요. 이 탭은 닫아도 돼요. YouTube Music으로 돌아가면 마이크가 연결돼요.');
  $('msg').className = 'ok';
  $('go').disabled = true;
  chrome.runtime.sendMessage({ type: 'micGranted' }).catch(() => {});
  setTimeout(() => window.close(), 2500);
}
$('go').addEventListener('click', async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    done();
  } catch (e) {
    $('msg').textContent = T('마이크를 쓸 수 없어요: ') + ((e && e.name) || e) + ' — ' + T('주소창 왼쪽 아이콘에서 마이크를 허용으로 바꾼 뒤 다시 눌러 주세요.');
    $('msg').className = 'err';
  }
});
if (navigator.permissions) {
  navigator.permissions.query({ name: 'microphone' }).then((p) => { if (p.state === 'granted') done(); }).catch(() => {});
}
