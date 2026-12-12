// Playwright 없이 Chrome을 직접 제어: YouTube Music 탭을 숨긴 상태에서 PIP 가사가 계속 진행되는지 확인
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EXT = process.argv[2];
const PORT = 9333;
const chrome = spawn(process.env.CHROME_PATH || '/usr/bin/google-chrome', [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ytm5-'))}`,
  `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check',
  '--host-resolver-rules=MAP music.youtube.com 127.0.0.1, MAP lrclib.net 127.0.0.1, MAP lh3.googleusercontent.com 127.0.0.1, MAP i.ytimg.com 127.0.0.1', '--lang=ko-KR',
  '--ignore-certificate-errors', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0; const pending = new Map();
async function connect() {
  for (let i = 0; i < 50; i++) {
    try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); ws = new WebSocket(v.webSocketDebuggerUrl); break; }
    catch { await sleep(200); }
  }
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
}
function send(method, params = {}, sessionId) {
  return new Promise((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
}
async function evalIn(sid, expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
  return r.result.value;
}
let pass = 0, fail = 0;
const check = (name, cond, detail) => { cond ? pass++ : fail++; console.log((cond ? '  ✓ ' : '  ✗ ') + name + (!cond && detail !== undefined ? '  [' + JSON.stringify(detail) + ']' : '')); };

try {
  await connect();
  const { targetId } = await send('Target.createTarget', { url: 'https://music.youtube.com/watch?v=test' });
  const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sid);
  for (let i = 0; i < 80; i++) {
    const ok = await evalIn(sid, "[...document.querySelectorAll('#ytm5-root .ytm5-line')].some(e => e.textContent.startsWith('A-') || e.textContent === '♪')").catch(() => false);
    if (ok) break; await sleep(200);
  }
  await evalIn(sid, "document.querySelector('video').currentTime = 3");
  await sleep(300);

  // PIP 버튼을 실제 마우스 클릭(사용자 동작)으로 누름
  const r = await evalIn(sid, "(() => { const root = document.querySelector('#ytm5-root'); root.querySelector('.ytm5-controls').style.display = 'flex'; const b = root.querySelector('[data-act=pip]').getBoundingClientRect(); return {x: b.x + b.width/2, y: b.y + b.height/2}; })()");
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 }, sid);
  }
  await sleep(800);
  check('실제 클릭으로 PIP 창 열림', await evalIn(sid, "!!(documentPictureInPicture.window && documentPictureInPicture.window.document.querySelector('#ytm5-root'))"));

  // 같은 창에 새 탭을 열어 YouTube Music 탭을 뒤로 보냄
  const other = await send('Target.createTarget', { url: 'about:blank', newWindow: false, background: false });
  await sleep(1200);
  const vis = await evalIn(sid, 'document.visibilityState');
  check(`YouTube Music 탭이 숨겨짐 (visibilityState = ${vis})`, vis === 'hidden', vis);

  // 숨겨진 탭의 일반 타이머가 얼마나 느려지는지 측정 (소리 없는 오디오 → 백그라운드 제한 적용)
  const mainGap = await evalIn(sid, "new Promise(res => { const ts = []; const h = setInterval(() => { ts.push(performance.now()); if (ts.length === 4) { clearInterval(h); res(Math.round((ts[3] - ts[0]) / 3)); } }, 50); })");
  console.log(`    (참고: 숨겨진 탭의 50ms 타이머 실제 간격 ≈ ${mainGap}ms)`);

  await evalIn(sid, "document.querySelector('video').currentTime = 8.6; document.querySelector('video').play()");
  let tSwitch = null;
  for (let i = 0; i < 80; i++) {
    const s = await evalIn(sid, "({ t: document.querySelector('video').currentTime, cur: documentPictureInPicture.window.document.querySelector('#ytm5-root .ytm5-cur').textContent })");
    if (s.cur.startsWith('A-2')) { tSwitch = s.t; break; }
    await sleep(30);
  }
  await evalIn(sid, "document.querySelector('video').pause()");
  const lag = tSwitch == null ? null : Math.round((tSwitch - 9.5) * 100) / 100;
  check(`탭이 숨겨진 상태에서도 PIP 가사가 제때 넘어감 (9.5초 줄 → ${tSwitch?.toFixed(2)}초에 표시, 지연 ${lag}초)`, lag !== null && lag < 0.25, { tSwitch });
  await send('Target.closeTarget', { targetId: other.targetId });
} catch (e) {
  fail++; console.log('  ✗ 오류:', e.message);
} finally {
  console.log(`\n${pass}/${pass + fail} 통과`);
  try { ws.close(); } catch {}
  chrome.kill('SIGKILL');
  process.exit(fail ? 1 : 0);
}
