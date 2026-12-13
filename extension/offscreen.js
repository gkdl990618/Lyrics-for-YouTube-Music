// Lyrics for YouTube Music - 노래방 모드: 마이크 음 높이 측정
// 마이크 권한은 YouTube Music 페이지가 아니라 확장 프로그램이 가짐 (YouTube Music 페이지는 마이크를 쓸 수 없음).
// 패널(content.js)이 'ytm5-mic' 포트로 연결하면 음 높이를 1초에 약 30번 보냄. 연결이 모두 끊기면 마이크를 끔.
let ctx = null, stream = null, node = null;
const ports = new Set();
let idleTimer = null;

chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (!m || m.target !== 'offscreen') return;
  if (m.type === 'micStart') { start().then(send); return true; }
  if (m.type === 'micStop') { stop(); send({ ok: true }); }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ytm5-mic') return;
  ports.add(port);
  clearTimeout(idleTimer);
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    if (!ports.size) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (ports.size) return;
        stop();
        chrome.runtime.sendMessage({ type: 'micIdle' }).catch(() => {});
      }, 3000);
    }
  });
});

async function start() {
  if (stream && ctx) return { ok: true, label: label() };
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (e) {
    stream = null;
    return { ok: false, error: (e && e.name) || 'Error', message: String((e && e.message) || e) };
  }
  try {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule('pitch-core.js');
    await ctx.audioWorklet.addModule('mic-worklet.js');
    const src = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'ytm5-mic-pitch', { numberOfInputs: 1, numberOfOutputs: 0 });
    src.connect(node);
    node.port.onmessage = (e) => {
      const d = e.data;
      // 소리 조각 가운데 시각을 Date.now 기준으로 (패널이 곡 시간으로 바꿈)
      const lat = Math.max(0, ctx.currentTime - d.t) + d.half;
      const msg = { f0: d.f0, conf: d.conf, rms: d.rms, at: Date.now() - lat * 1000 };
      for (const p of ports) { try { p.postMessage(msg); } catch (err) { /* 끊긴 포트 */ } }
    };
    if (ctx.state !== 'running') await ctx.resume();
    return { ok: true, label: label() };
  } catch (e) {
    stop();
    return { ok: false, error: 'AudioError', message: String((e && e.message) || e) };
  }
}
function label() { const t = stream && stream.getAudioTracks()[0]; return t ? t.label : ''; }
function stop() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (node) { try { node.disconnect(); } catch (e) { /* 무시 */ } }
  node = null;
  if (ctx) ctx.close().catch(() => {});
  ctx = null;
}
