// Lyrics for YouTube Music - 마이크 음 높이 (오디오 스레드). pitch-core.js를 먼저 불러온 뒤 사용.
// 16kHz 근처로 줄여 1024개 조각(약 64ms)마다, 512개(약 32ms)씩 옮기며 YIN으로 음 높이 계산
class MicPitch extends AudioWorkletProcessor {
  constructor() {
    super();
    this.D = Math.max(1, Math.round(sampleRate / 16000));
    this.sr = sampleRate / this.D;
    this.N = 1024; this.H = 512;
    this.buf = new Float32Array(this.N);
    this.fill = 0; this.acc = 0; this.accN = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      if (++this.accN < this.D) continue;
      this.buf[this.fill++] = this.acc / this.D;
      this.acc = 0; this.accN = 0;
      if (this.fill === this.N) {
        const r = globalThis.YTM5Pitch.yin(this.buf, this.sr, { fmin: 70, fmax: 1000 });
        this.port.postMessage({ f0: r.f0, conf: r.conf, rms: r.rms, t: currentTime, half: this.N / 2 / this.sr });
        this.buf.copyWithin(0, this.H);
        this.fill = this.N - this.H;
      }
    }
    return true;
  }
}
registerProcessor('ytm5-mic-pitch', MicPitch);
