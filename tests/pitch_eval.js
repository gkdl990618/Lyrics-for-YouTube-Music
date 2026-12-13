// 노래방 모드 음 높이 계산 검증: 정답 멜로디를 아는 합성 노래로 정확도를 숫자로 측정
// 사용: node tests/pitch_eval.js [extension 폴더] [--quick]
// 원곡 멜로디: 브라우저 AnalyserNode와 같은 방식(블랙먼 창, 8192점 FFT, 40ms마다)으로 스펙트럼을 만들어 넣음
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ARG = require.main === module ? process.argv[2] : null;
const EXT = path.resolve(ARG && !ARG.startsWith('--') ? ARG : path.join(__dirname, '..', 'extension'));
const QUICK = process.argv.includes('--quick');
const ctx = {}; ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(EXT, 'pitch-core.js'), 'utf8'), ctx);
const P = ctx.YTM5Pitch;

const SR = 48000;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- 합성 노래 ----------
const VOWELS = [[800, 1200, 2500], [300, 2300, 3000], [300, 800, 2300], [500, 1800, 2500], [500, 900, 2500]];
const SCALE = [0, 2, 4, 5, 7, 9, 11];
function formantGain(f, fm) { let g = 0.05; for (const F of fm) { const bw = 90 + F * 0.04; g += 1 / (1 + ((f - F) / bw) ** 2); } return g; }

function makeSong(seed, opt) {
  const R = rng(seed);
  const dur = opt.dur;
  const n = Math.floor(dur * SR);
  const L = new Float32Array(n), Rch = new Float32Array(n), voc = new Float32Array(n);
  const gtMidi = new Float32Array(n), gtAmp = new Float32Array(n);
  // 멜로디 (악보)
  const base = opt.voice === 'male' ? 48 : 57; // C3 / A3 근처부터
  const notes = []; const phrases = [];
  let t = 0.8;
  if (opt.plan) { // 정해진 구간에 정해진 음만 (브라우저 테스트용)
    for (const [a, b] of opt.plan) {
      let tt = a;
      while (tt < b - 0.2) { const d = Math.min(b - tt, 0.5 + R() * 0.4); notes.push({ t0: tt, t1: tt + d, midi: opt.fixedMidi, vowel: VOWELS[Math.floor(R() * 5)] }); tt += d; }
      phrases.push([a, b]);
    }
    t = dur;
  }
  while (t < dur - 1.5) {
    const len = 4 + Math.floor(R() * 5);
    const ps = t;
    let deg = Math.floor(R() * 7) + 3;
    for (let i = 0; i < len && t < dur - 1; i++) {
      deg = Math.max(0, Math.min(13, deg + Math.round((R() - 0.5) * 4)));
      const midi = base + 12 * Math.floor(deg / 7) + SCALE[deg % 7];
      const d = 0.25 + R() * 0.65;
      notes.push({ t0: t, t1: t + d, midi, vowel: VOWELS[Math.floor(R() * 5)] });
      t += d + (R() < 0.25 ? 0.08 : 0.0);
    }
    phrases.push([ps, t]);
    t += 0.6 + R() * 1.2;
  }
  // 목소리: 음 사이 미끄러짐, 비브라토, 배음 + 모음 모양, 숨소리
  let ph = 0, prevMidi = notes[0].midi;
  for (const nt of notes) {
    const i0 = Math.floor(nt.t0 * SR), i1 = Math.min(n, Math.floor(nt.t1 * SR));
    const glideFrom = prevMidi;
    const vibOn = nt.t1 - nt.t0 > 0.4;
    const amps = [];
    const fn = P.midiToHz(nt.midi);
    for (let h = 1; h <= 40; h++) amps.push(Math.pow(h, -1.1) * formantGain(fn * h, nt.vowel)); // 모음 모양(음마다 한 번 계산)
    for (let i = i0; i < i1; i++) {
      const tt = (i - i0) / SR, rel = (i1 - i) / SR;
      let m = nt.midi;
      if (tt < 0.04) m = glideFrom + (nt.midi - glideFrom) * (tt / 0.04);
      if (vibOn && tt > 0.2) m += 0.3 * Math.sin(2 * Math.PI * 5.5 * tt) * Math.min(1, (tt - 0.2) / 0.15);
      m += (R() - 0.5) * 0.02;
      const f0 = P.midiToHz(m);
      ph += (2 * Math.PI * f0) / SR;
      const env = Math.min(1, tt / 0.03) * Math.min(1, rel / 0.06);
      let s = 0;
      for (let h = 1; h <= 40; h++) { if (f0 * h > 6000) break; s += amps[h - 1] * Math.sin(h * ph); }
      s += (R() - 0.5) * 0.02;
      voc[i] = s * env;
      gtMidi[i] = m; gtAmp[i] = env;
    }
    prevMidi = nt.midi;
  }
  // 반주: 화음(피아노처럼 감쇠), 베이스, 드럼, (어려운 조건) 가운데 아르페지오
  const prog = [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]];
  const acc = { L: new Float32Array(n), R: new Float32Array(n) };
  const addTone = (t0, dd, midi, amp, pan, nh, decay) => {
    const i0 = Math.floor(t0 * SR), i1 = Math.min(n, i0 + Math.floor(dd * SR));
    const f0 = P.midiToHz(midi);
    const gl = Math.cos(((pan + 1) * Math.PI) / 4), gr = Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = i0; i < i1; i++) {
      const tt = (i - i0) / SR;
      const env = Math.exp(-tt / decay) * Math.min(1, tt / 0.005);
      let s = 0;
      for (let h = 1; h <= nh; h++) { if (f0 * h > 8000) break; s += Math.sin(2 * Math.PI * f0 * h * tt) / h; }
      acc.L[i] += s * amp * env * gl; acc.R[i] += s * amp * env * gr;
    }
  };
  const beat = 0.5;
  for (let b = 0; b * beat < dur; b++) {
    const tb = b * beat;
    const ch = prog[Math.floor(b / 4) % 4];
    for (const iv of ch) {
      const pan = opt.centerChords ? (R() - 0.5) * 0.2 : (R() < 0.5 ? -1 : 1) * (0.3 + R() * 0.5);
      addTone(tb, 1.2, 60 + iv - (R() < 0.3 ? 12 : 0), 0.25, pan, 8, 0.5);
    }
    if (b % 2 === 0) addTone(tb, 1.0, 36 + ch[0], 0.5, 0, 4, 0.6); // 베이스
    if (opt.centerArp) addTone(tb + 0.25, 0.4, 64 + ch[(b % 3)], 0.22, 0, 10, 0.3); // 가운데 아르페지오(가장 어려움)
    // 드럼
    const i0 = Math.floor(tb * SR);
    if (b % 2 === 0) for (let i = 0; i < 0.15 * SR && i0 + i < n; i++) { const tt = i / SR; const s = Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 20) * 0.8; acc.L[i0 + i] += s; acc.R[i0 + i] += s; }
    else for (let i = 0; i < 0.12 * SR && i0 + i < n; i++) { const s = (R() - 0.5) * Math.exp(-i / SR * 25) * 0.6; acc.L[i0 + i] += s * 0.9; acc.R[i0 + i] += s; }
    for (let k = 0; k < 2; k++) { const j0 = i0 + Math.floor(k * 0.25 * SR); for (let i = 0; i < 0.04 * SR && j0 + i < n; i++) { const s = (R() - 0.5) * Math.exp(-i / SR * 80) * 0.25; acc.L[j0 + i] += s * 0.6; acc.R[j0 + i] += s; } }
  }
  // 섞기: 보컬 대 반주 세기(dB)
  const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
  const rv = rms(voc), ra = (rms(acc.L) + rms(acc.R)) / 2;
  const ga = (rv / ra) * Math.pow(10, -opt.vocalDb / 20);
  for (let i = 0; i < n; i++) { L[i] = voc[i] * 0.7 + acc.L[i] * ga; Rch[i] = voc[i] * 0.7 + acc.R[i] * ga; }
  return { L, R: Rch, voc, gtMidi, gtAmp, phrases, n, notes };
}

// ---------- 원곡 멜로디 평가 (브라우저처럼 40ms마다 최근 8192개 표본으로 계산) ----------
const HOP = Math.round(0.04 * SR);
function evalMelody(song, params) {
  const mel = P.makeMelody(params);
  const N = mel.fftSize;
  const r = { gtV: 0, estV: 0, hit: 0, chroma: 0, semi1: 0, fa: 0, gtU: 0 };
  const score = (o) => {
    const c = Math.round(o.t * SR);
    const tc = o.t;
    const inVocal = song.phrases.some(([a, b]) => tc >= a - 0.2 && tc <= b + 0.2);
    const gv = song.gtAmp[c] > 0.5;
    if (gv) {
      r.gtV++;
      if (o.midi) {
        r.estV++;
        if (Math.abs(o.midi - song.gtMidi[c]) <= 0.5) r.hit++;
        const cd = Math.abs(P.chromaDiff(o.midi, song.gtMidi[c]));
        if (cd <= 0.5) r.chroma++;
        if (cd <= 1) r.semi1++;
      }
    } else if (inVocal) { r.gtU++; if (o.midi) r.fa++; }
  };
  for (let end = N; end < song.n; end += HOP) {
    const tc = (end - N / 2) / SR; // 창의 가운데 시각
    const inVocal = song.phrases.some(([a, b]) => tc >= a - 0.2 && tc <= b + 0.2);
    const o = mel.push(song.L, song.R, end - N, SR, inVocal, tc);
    if (o) score(o);
  }
  return r;
}

// ---------- 마이크(목소리) 평가: 16kHz로 줄여 1024점 창, 512점마다 ----------
function evalMic(song, noiseDb) {
  const D = 3, sr = SR / D, N = 1024, H = 512;
  const R = rng(7);
  const x = new Float32Array(Math.floor(song.n / D));
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let k = 0; k < D; k++) {
      const j = i * D + k;
      const echo = j > 0.06 * SR ? song.voc[j - Math.floor(0.06 * SR)] * 0.3 : 0; // 방 울림
      s += song.voc[j] + echo + (R() - 0.5) * Math.pow(10, noiseDb / 20);
    }
    x[i] = s / D;
  }
  const r = { gtV: 0, estV: 0, hit: 0, octave: 0, fa: 0, gtU: 0 };
  for (let st = 0; st + N < x.length; st += H) {
    const c = (st + N / 2) * D;
    const y = P.yin(x.subarray(st, st + N), sr);
    const voiced = y.f0 > 0 && y.conf > 0.5 && y.rms > 0.004;
    if (song.gtAmp[c] > 0.5) {
      r.gtV++;
      if (voiced) {
        r.estV++;
        const d = P.hzToMidi(y.f0) - song.gtMidi[c];
        if (Math.abs(d) <= 0.5) r.hit++;
        else if (Math.abs(P.chromaDiff(P.hzToMidi(y.f0), song.gtMidi[c])) <= 0.5) r.octave++;
      }
    } else if (song.gtAmp[c] === 0) { r.gtU++; if (voiced) r.fa++; }
  }
  return r;
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '-') + '%';
const CONDS = [
  { name: '보컬이 반주보다 3dB 큼', vocalDb: 3 },
  { name: '보컬 = 반주', vocalDb: 0 },
  { name: '반주가 3dB 큼', vocalDb: -3 },
  { name: '반주가 6dB 큼', vocalDb: -6 },
  { name: '화음이 가운데(모노에 가까움)', vocalDb: 0, centerChords: true },
  { name: '가운데 아르페지오 추가(가장 어려움)', vocalDb: 0, centerArp: true },
];
// ---------- 음표(네모) 평가: 원곡 멜로디 → 음표로 묶은 결과를 정답 음표와 비교 ----------
// 맞은 음표 = 옥타브 무시 같은 음 + 시작 차이 0.15초 이내 (한 정답 음표에 한 번만)
function evalNotes(song, params) {
  const mel = P.makeMelody(params);
  const nt = P.makeNotes();
  const N = mel.fftSize;
  for (let end = N; end < song.n; end += HOP) {
    const tc = (end - N / 2) / SR;
    const inVocal = song.phrases.some(([a, b]) => tc >= a - 0.2 && tc <= b + 0.2);
    const o = mel.push(song.L, song.R, end - N, SR, inVocal, tc);
    if (o) nt.push(o.t, o.midi);
  }
  nt.flush();
  const est = nt.notes, gt = song.notes.filter((x) => x.t1 - x.t0 >= 0.2);
  const used = new Set();
  let hit = 0, onset = 0;
  for (const e of est) {
    const i = gt.findIndex((g, k) => !used.has(k) && Math.abs(g.t0 - e.t0) <= 0.15 && Math.abs(P.chromaDiff(e.midi, g.midi)) < 0.5);
    if (i >= 0) { used.add(i); hit++; onset += Math.abs(gt[i].t0 - e.t0); }
  }
  return { est: est.length, gt: gt.length, hit, onset, notes: est };
}
// 채점 확인: 정답 음표 기준으로 (1) 원곡대로 부름 (2) 반음 틀림 (3) 0.25초 늦게 (4) 안 부름 → 점수
function evalScoring(song) {
  const gt = song.notes.filter((x) => x.t1 - x.t0 >= 0.2).map((x) => ({ t0: x.t0, t1: x.t1, midi: x.midi }));
  const sing = (shift, late, octave, silent) => {
    const mic = [];
    for (let t = 0; t < song.n / SR; t += 0.032) {
      const c = Math.round((t - late) * SR);
      const on = c >= 0 && song.gtAmp[c] > 0.3;
      mic.push({ t, midi: on && !silent ? song.gtMidi[c] + shift - 12 * octave : 0 });
    }
    const sc = P.makeScorer();
    for (const n of gt) sc.add(n, mic);
    return sc;
  };
  return { good: sing(0, 0, 1), semitone: sing(1.5, 0, 1), late: sing(0, 0.25, 0), silent: sing(0, 0, 0, true) };
}

function wav(chans, sr) { // Float32 채널들 → 16bit WAV 버퍼
  const n = chans[0].length, nc = chans.length, b = Buffer.alloc(44 + n * nc * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * nc * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(nc, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * nc * 2, 28); b.writeUInt16LE(nc * 2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * nc * 2, 40);
  let peak = 0;
  for (const c of chans) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(c[i]));
  const k = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) b.writeInt16LE(Math.round(chans[c][i] * k * 32767), 44 + (i * nc + c) * 2);
  return b;
}
module.exports = { makeSong, evalMelody, evalMic, evalNotes, evalScoring, CONDS, pct, wav, SR };

if (require.main === module) {
  const seeds = QUICK ? [1, 2] : [1, 2, 3, 4, 5, 6];
  console.log('[원곡 멜로디 추출] 곡 ' + seeds.length * 2 + '개(여성·남성 음역) × 조건별, 곡당 ' + (QUICK ? 20 : 30) + '초');
  console.log('조건 | 멜로디 검출률 | 음정 정확(±½반음) | 옥타브 무시 정확(±½) | 옥타브 무시 ±1반음 | 노래 사이 잘못 검출');
  const rows = [];
  for (const c of CONDS) {
    const T = { gtV: 0, estV: 0, hit: 0, chroma: 0, semi1: 0, fa: 0, gtU: 0 };
    for (const sd of seeds) for (const voice of ['female', 'male']) {
      const song = makeSong(sd * 17 + (voice === 'male' ? 5 : 0), Object.assign({ dur: QUICK ? 20 : 30, voice }, c));
      const r = evalMelody(song);
      for (const k in T) T[k] += r[k];
    }
    rows.push([c.name, T]);
    console.log(`${c.name} | ${pct(T.estV, T.gtV)} | ${pct(T.hit, T.gtV)} | ${pct(T.chroma, T.gtV)} | ${pct(T.semi1, T.gtV)} | ${pct(T.fa, T.gtU)}`);
  }
  console.log('\n[음표(네모)로 묶기] 맞은 음표 = 옥타브 무시 같은 음 + 시작 0.15초 이내');
  console.log('조건 | 찾은 음표 중 맞은 비율 | 정답 음표 중 찾은 비율 | 시작 시각 평균 차이');
  for (const c of [CONDS[0], CONDS[1], CONDS[2], CONDS[4]]) {
    const T = { est: 0, gt: 0, hit: 0, onset: 0 };
    for (const sd of seeds) for (const voice of ['female', 'male']) {
      const r = evalNotes(makeSong(sd * 17 + (voice === 'male' ? 5 : 0), Object.assign({ dur: QUICK ? 20 : 30, voice }, c)));
      for (const k in T) T[k] += r[k];
    }
    console.log(`${c.name} | ${pct(T.hit, T.est)} | ${pct(T.hit, T.gt)} | ${(1000 * T.onset / Math.max(1, T.hit)).toFixed(0)}ms`);
  }
  const sc = evalScoring(makeSong(11, { dur: 30, voice: 'female', vocalDb: 0 }));
  console.log('\n[채점 확인] 정답 음표 기준 종합 점수: 원곡대로(한 옥타브 낮게) ' + sc.good.total().toFixed(1) + ' / 1.5반음 틀림 ' + sc.semitone.total().toFixed(1) + ' / 0.25초 늦게 ' + sc.late.total().toFixed(1) + ' / 안 부름 ' + sc.silent.total().toFixed(1));
  console.log('\n[마이크 목소리 음 높이 (YIN, 16kHz)] 방 울림 + 잡음');
  for (const nd of [-50, -35]) {
    const T = { gtV: 0, estV: 0, hit: 0, octave: 0, fa: 0, gtU: 0 };
    for (const sd of seeds) for (const voice of ['female', 'male']) {
      const r = evalMic(makeSong(sd * 31 + (voice === 'male' ? 5 : 0), { dur: QUICK ? 20 : 30, voice, vocalDb: 0 }), nd);
      for (const k in T) T[k] += r[k];
    }
    console.log(`잡음 ${nd}dB | 검출 ${pct(T.estV, T.gtV)} | 음정 정확(±½반음) ${pct(T.hit, T.gtV)} | 옥타브 오류 ${pct(T.octave, T.gtV)} | 쉼에서 잘못 검출 ${pct(T.fa, T.gtU)}`);
  }
}
