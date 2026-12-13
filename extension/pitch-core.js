/*
 * Lyrics for YouTube Music - 노래방 모드 음 높이 계산 (화면·마이크·테스트에서 함께 사용)
 *  - yin(): 마이크(목소리 하나)의 음 높이
 *  - Melody: 원곡(섞인 소리)에서 가운데(보컬) 소리를 강조해 대략적인 멜로디를 뽑음
 *  - 비교: 옥타브를 무시하고 몇 반음 차이인지
 */
(function (g) {
  'use strict';
  const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
  const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  function noteName(m) {
    const r = Math.round(m);
    return NOTE[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
  }
  // 옥타브를 무시한 차이 (반음, -6 ~ +6)
  function chromaDiff(a, b) {
    let d = (a - b) % 12;
    if (d > 6) d -= 12;
    if (d < -6) d += 12;
    return d;
  }
  // m을 ref에 가장 가까운 옥타브로 옮김 (남자가 여자 노래를 한 옥타브 낮게 불러도 같은 자리에 그림)
  const foldNear = (m, ref) => m - 12 * Math.round((m - ref) / 12);

  // ---------- 목소리 음 높이 (YIN) ----------
  // buf: 소리 조각, sr: 표본 수/초. 결과 { f0(Hz, 0=음 없음), conf(0~1), rms }
  function yin(buf, sr, opts) {
    const o = opts || {};
    const fmin = o.fmin || 70, fmax = o.fmax || 1000, thr = o.threshold || 0.15;
    const N = buf.length;
    let rms = 0;
    for (let i = 0; i < N; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / N);
    const tauMin = Math.max(2, Math.floor(sr / fmax));
    const tauMax = Math.min(Math.floor(sr / fmin), Math.floor(N / 2));
    const W = N - tauMax;
    const d = new Float32Array(tauMax + 2);
    for (let tau = 1; tau <= tauMax + 1 && tau < N - W; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
      d[tau] = s;
    }
    d[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) { run += d[tau]; d[tau] = run > 0 ? (d[tau] * tau) / run : 1; }
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (d[t] < thr) {
        while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) return { f0: 0, conf: 0, rms };
    let best = tau;
    const a = d[tau - 1], b = d[tau], c = d[tau + 1];
    const den = a + c - 2 * b;
    if (den > 0) best = tau + (a - c) / (2 * den);
    return { f0: sr / best, conf: Math.max(0, Math.min(1, 1 - d[tau])), rms };
  }

  // ---------- FFT (브라우저 AnalyserNode와 같은 블랙먼 창) ----------
  function makeFFT(N) {
    const lev = Math.round(Math.log2(N)), rev = new Uint32Array(N);
    for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < lev; b++) r |= ((i >> b) & 1) << (lev - 1 - b); rev[i] = r; }
    const cs = new Float64Array(N / 2), sn = new Float64Array(N / 2), win = new Float64Array(N);
    for (let i = 0; i < N / 2; i++) { cs[i] = Math.cos((2 * Math.PI * i) / N); sn[i] = Math.sin((2 * Math.PI * i) / N); }
    for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N);
    // x[off..off+N) → re, im (길이 N/2, 크기는 1/N로 맞춤)
    return function (x, off, re, im) {
      const R = new Float64Array(N), I = new Float64Array(N);
      for (let i = 0; i < N; i++) R[rev[i]] = (x[off + i] || 0) * win[i];
      for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) for (let j = 0; j < half; j++) {
          const k = j * step, a = i + j, b = a + half;
          const tr = R[b] * cs[k] + I[b] * sn[k], ti = I[b] * cs[k] - R[b] * sn[k];
          R[b] = R[a] - tr; I[b] = I[a] - ti; R[a] += tr; I[a] += ti;
        }
      }
      for (let k = 0; k < N / 2; k++) { re[k] = R[k] / N; im[k] = I[k] / N; }
    };
  }

  // ---------- 원곡 멜로디 (가운데 소리 강조 + 배음 합 + 이어지는 음 찾기) ----------
  // 좌(L)·우(R) 소리 조각을 받아: 양쪽이 같은 소리(가운데 = 보컬 자리)만 남기고, 배음이 가장 잘 맞는 음을 고름.
  // 그 뒤 0.2초 늦게 확정하면서(Viterbi) 갑자기 튀는 음(옥타브 오류 등)을 줄임
  const MEL = {
    fft: 8192,
    lo: 47, hi: 84, step: 0.2,     // 후보 음: B2(123Hz) ~ C6(1047Hz), 0.2반음 간격
    harmonics: 12, decay: 0.65, maxHz: 5000,
    center: 10,                    // 가운데 소리 강조 세기 (클수록 양옆 악기를 더 뺌)
    power: 0.85,                   // 크기 압축
    lowPenalty: 0.8, lowHz: 150,   // 베이스 쪽 불리하게
    peaks: 5, jump: 0.06, octJump: 0.5, lag: 5, // 후보 5개, 음 이동 비용(반음당), 확정까지 5칸(0.2초)
    voiceThr: 0.5,                 // 노래 부분 평균 세기 대비 이 비율 이상이면 '멜로디 있음'
  };
  function makeMelody(opts) {
    const P = Object.assign({}, MEL, opts || {});
    const N = P.fft, K = N / 2;
    const fft = makeFFT(N);
    const nC = Math.round((P.hi - P.lo) / P.step) + 1;
    const cand = new Float32Array(nC), sal = new Float32Array(nC);
    for (let i = 0; i < nC; i++) cand[i] = P.lo + i * P.step;
    const Lr = new Float64Array(K), Li = new Float64Array(K), Rr = new Float64Array(K), Ri = new Float64Array(K);
    const X = new Float32Array(K), Y = new Float32Array(K);
    const st = { level: 0, levelN: 0, trellis: [] };
    // 한 칸: L, R 소리(각 N개, off부터) → 후보 봉우리들 [{midi, s}], 세기, 가운데 비율
    function analyze(xl, xr, off, sr) {
      fft(xl, off, Lr, Li); fft(xr, off, Rr, Ri);
      const binHz = sr / N;
      let eAll = 0, eC = 0;
      const k0 = Math.floor(200 / binHz), k1 = Math.min(K - 1, Math.ceil(4000 / binHz));
      for (let k = 0; k < K; k++) {
        const pl = Lr[k] * Lr[k] + Li[k] * Li[k], pr = Rr[k] * Rr[k] + Ri[k] * Ri[k];
        const cross = Lr[k] * Rr[k] + Li[k] * Ri[k];
        const c = pl + pr > 0 ? Math.max(0, (2 * cross) / (pl + pr)) : 0; // 1 = 완전히 가운데
        const mr = (Lr[k] + Rr[k]) / 2, mi = (Li[k] + Ri[k]) / 2;
        const m = Math.sqrt(mr * mr + mi * mi) * Math.pow(c, P.center);
        Y[k] = m;
        if (k >= k0 && k <= k1) { eAll += (pl + pr) / 2; eC += m * m; }
      }
      // 봉우리만 남기고 압축
      X.fill(0);
      for (let k = 1; k < K - 1; k++) if (Y[k] >= Y[k - 1] && Y[k] >= Y[k + 1] && Y[k] > 0) X[k] = Math.pow(Y[k], P.power);
      for (let i = 0; i < nC; i++) {
        const f0 = midiToHz(cand[i]);
        let s = 0, w = 1;
        for (let h = 1; h <= P.harmonics; h++) {
          const c = (f0 * h) / binHz;
          if (f0 * h > P.maxHz) break;
          const tol = Math.max(1, c * 0.0146);
          const ka = Math.max(0, Math.floor(c - tol)), kb = Math.min(K - 1, Math.ceil(c + tol));
          let m = 0;
          for (let k = ka; k <= kb; k++) if (X[k] > m) m = X[k];
          s += w * m;
          w *= P.decay;
        }
        if (f0 < P.lowHz) s *= P.lowPenalty;
        sal[i] = s;
      }
      // 봉우리 후보 상위 P.peaks개
      const pk = [];
      for (let i = 1; i < nC - 1; i++) {
        if (sal[i] <= 0 || sal[i] < sal[i - 1] || sal[i] < sal[i + 1]) continue;
        let midi = cand[i];
        const a = sal[i - 1], b = sal[i], c = sal[i + 1], den = a + c - 2 * b;
        if (den < 0) midi += (P.step * (a - c)) / (2 * den);
        pk.push({ midi, s: b });
      }
      pk.sort((p, q) => q.s - p.s);
      return { peaks: pk.slice(0, P.peaks), top: pk.length ? pk[0].s : 0, ratio: eAll > 0 ? eC / eAll : 0 };
    }
    // 한 칸을 넣고, lag칸 전의 확정된 결과를 돌려줌 { midi(0=없음), t(넣을 때 준 시각) }
    function push(xl, xr, off, sr, inVocal, t) {
      const a = analyze(xl, xr, off, sr);
      if (inVocal) { st.level = st.levelN < 150 ? (st.level * st.levelN + a.top) / (st.levelN + 1) : st.level * 0.993 + a.top * 0.007; st.levelN++; }
      const voiced = !!inVocal && st.levelN > 5 && a.top > P.voiceThr * st.level && a.peaks.length > 0;
      // Viterbi 한 걸음: 각 후보의 누적 점수 = 세기(정규화) - 이동 비용
      const prev = st.trellis.length ? st.trellis[st.trellis.length - 1] : null;
      const nodes = voiced ? a.peaks.map((p) => ({ midi: p.midi, s: p.s / (a.top || 1), score: 0, back: -1 })) : [];
      for (const nd of nodes) {
        if (!prev || !prev.nodes.length) { nd.score = nd.s; continue; }
        let best = -Infinity, bi = -1;
        prev.nodes.forEach((pn, j) => {
          const d = Math.abs(nd.midi - pn.midi);
          const cost = P.jump * Math.min(d, 12) + (Math.abs(d - 12) < 0.7 || Math.abs(d - 24) < 0.7 ? P.octJump : 0);
          const v = pn.score - cost;
          if (v > best) { best = v; bi = j; }
        });
        nd.score = best + nd.s; nd.back = bi;
      }
      st.trellis.push({ nodes, t, ratio: a.ratio });
      if (st.trellis.length <= P.lag) return null;
      // 지금 가장 좋은 경로를 따라 lag칸 전으로 되돌아가 확정
      let idx = -1, bs = -Infinity;
      const last = st.trellis[st.trellis.length - 1];
      last.nodes.forEach((nd, j) => { if (nd.score > bs) { bs = nd.score; idx = j; } });
      for (let f = st.trellis.length - 1; f > st.trellis.length - 1 - P.lag && idx >= 0; f--) {
        const nd = st.trellis[f].nodes[idx];
        idx = nd ? nd.back : -1;
      }
      const out = st.trellis[st.trellis.length - 1 - P.lag];
      let nd = idx >= 0 ? out.nodes[idx] : null;
      if (!nd && out.nodes.length) nd = out.nodes.reduce((m, n2) => (n2.score > m.score ? n2 : m));
      st.trellis.shift();
      // 확정된 칸은 앞쪽 연결이 필요 없음 (점수 폭주 방지: 기준을 0으로)
      const base = st.trellis[0].nodes.reduce((m, n) => Math.max(m, n.score), 0);
      for (const fr of st.trellis) for (const n2 of fr.nodes) n2.score -= base;
      st.trellis[0].nodes.forEach((n2) => { n2.back = -1; });
      return { midi: nd ? nd.midi : 0, t: out.t, ratio: out.ratio };
    }
    function reset() { st.trellis.length = 0; }
    return { push, analyze, reset, state: st, params: P, fftSize: N };
  }

  // ---------- 멜로디 칸 → 음표(네모) ----------
  // 40ms마다 들어오는 원곡 멜로디(midi 또는 0)를 같은 높이끼리 묶어 { t0, t1, midi(반음 단위) } 음표로 만듦.
  // 비브라토(±0.3반음)는 한 음으로, 0.75반음 넘게 2칸 이상 바뀌면 새 음, 0.12초보다 짧은 음(미끄러지는 소리)은 버림
  function makeNotes(opts) {
    const P = Object.assign({ minDur: 0.12, split: 0.75, gap: 0.09, frame: 0.04 }, opts || {});
    const out = [];
    let cur = null;
    const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    function close() {
      if (cur && cur.t1 + P.frame - cur.t0 >= P.minDur) out.push({ t0: cur.t0, t1: cur.t1 + P.frame, midi: Math.round(med(cur.vals)) });
      cur = null;
    }
    function push(t, midi) {
      const n0 = out.length;
      if (!midi) {
        if (cur && t - cur.t1 > P.gap) close();
      } else if (!cur) {
        cur = { t0: t, t1: t, vals: [midi], pend: [] };
      } else if (Math.abs(midi - med(cur.vals.slice(-12))) > P.split) {
        cur.pend.push([t, midi]);
        if (cur.pend.length >= 2) {
          const pend = cur.pend;
          close();
          cur = { t0: pend[0][0], t1: t, vals: pend.map((p) => p[1]), pend: [] };
        }
      } else {
        cur.pend = []; cur.t1 = t; cur.vals.push(midi);
      }
      return out.slice(n0);
    }
    function flush() { const n0 = out.length; close(); return out.slice(n0); }
    // 아직 끝나지 않은(지금 부르는 중인) 음표 — 화면에 그리기용
    function current() {
      if (!cur || cur.t1 + P.frame - cur.t0 < P.minDur) return null;
      return { t0: cur.t0, t1: cur.t1 + P.frame, midi: Math.round(med(cur.vals.slice(-12))), open: true };
    }
    return { push, flush, current, notes: out };
  }

  // ---------- 채점 (음표 하나) ----------
  // mic: [{ t, midi(0=소리 없음) }] 시간순. 옥타브는 무시하고 비교.
  //  음정: 음표 동안 소리 낸 비율(coverage)과 평균 차이(반음) → PERFECT ≤0.35, GREAT ≤0.7, GOOD ≤1.2, 그 밖 MISS
  //  박자: 음표 높이(±1반음)에 처음 도착한 시각과 음표 시작의 차이 → PERFECT ≤0.1초, GREAT ≤0.2, GOOD ≤0.3, 그 밖 MISS
  const GRADE_PT = { PERFECT: 1, GREAT: 0.85, GOOD: 0.6, MISS: 0 };
  function judgeNote(note, mic) {
    let lo = 0, hi = mic.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (mic[m].t < note.t0 - 0.35) lo = m + 1; else hi = m; }
    let total = 0, voiced = 0, sum = 0, arrival = null, prevMatch = false, early = false;
    for (let i = lo; i < mic.length && mic[i].t <= note.t1; i++) {
      const f = mic[i];
      const hit = f.midi ? Math.abs(chromaDiff(f.midi, note.midi)) <= 1 : false;
      if (f.t < note.t0 - 0.25) { prevMatch = hit; continue; }
      if (arrival === null && hit) { arrival = f.t; early = prevMatch && f.t < note.t0; }
      if (!hit) prevMatch = false;
      if (f.t < note.t0) continue;
      total++;
      if (f.midi) { voiced++; sum += Math.abs(chromaDiff(f.midi, note.midi)); }
    }
    const coverage = total ? voiced / total : 0;
    const mean = voiced ? sum / voiced : 6;
    // 같은 높이를 이어 부르는 중이었다면(앞 음과 같은 음) 제때 도착한 것으로 봄
    const dt = arrival === null ? null : early ? 0 : arrival - note.t0;
    const pitch = coverage < 0.3 ? 'MISS' : mean <= 0.35 ? 'PERFECT' : mean <= 0.7 ? 'GREAT' : mean <= 1.2 ? 'GOOD' : 'MISS';
    const ad = dt === null ? Infinity : Math.abs(dt);
    const timing = ad <= 0.1 ? 'PERFECT' : ad <= 0.2 ? 'GREAT' : ad <= 0.3 ? 'GOOD' : 'MISS';
    const ps = voiced ? Math.max(0, Math.min(1, 1 - (mean - 0.25) / 1.25)) * Math.min(1, coverage / 0.7) : 0;
    const ts = dt === null ? 0 : Math.max(0, Math.min(1, 1 - (ad - 0.06) / 0.34));
    return { pitch, timing, coverage, mean, dt, score: 0.7 * ps + 0.3 * ts };
  }
  // 곡 전체 점수: 음표 길이로 가중한 평균 × 100
  function makeScorer() {
    const st = { n: 0, w: 0, sum: 0, last: null, counts: { PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0 } };
    return {
      st,
      add(note, mic) {
        if (note.t1 - note.t0 < 0.2) return null; // 0.2초보다 짧은 음표는 멜로디 검출 실수일 가능성이 커서 채점하지 않음
        const j = judgeNote(note, mic);
        const w = Math.min(1.5, note.t1 - note.t0);
        st.n++; st.w += w; st.sum += w * j.score; st.last = j; st.counts[j.pitch]++;
        return j;
      },
      total() { return st.w ? (100 * st.sum) / st.w : 0; },
    };
  }

  // ---------- 비교 기록 (곡 하나) ----------
  // 원곡 멜로디 검출률(노래 부분 중 멜로디를 찾은 비율)과 내 음 일치율(둘 다 소리 있을 때 ±1반음, 옥타브 무시)
  function makeStats() {
    const s = { vocalFrames: 0, melFrames: 0, both: 0, match: 0, micFrames: 0 };
    return {
      s,
      addMelody(inVocal, hasMel) { if (inVocal) { s.vocalFrames++; if (hasMel) s.melFrames++; } },
      addMic(myMidi, refMidi) {
        if (!myMidi) return null;
        s.micFrames++;
        if (!refMidi) return null;
        s.both++;
        const d = chromaDiff(myMidi, refMidi);
        if (Math.abs(d) <= 1) s.match++;
        return d;
      },
      detectRate() { return s.vocalFrames ? s.melFrames / s.vocalFrames : 0; },
      matchRate() { return s.both ? s.match / s.both : 0; },
    };
  }

  g.YTM5Pitch = { NOTE, hzToMidi, midiToHz, noteName, chromaDiff, foldNear, yin, makeFFT, makeMelody, makeStats, makeNotes, judgeNote, makeScorer, GRADE_PT, MEL };
})(globalThis);
