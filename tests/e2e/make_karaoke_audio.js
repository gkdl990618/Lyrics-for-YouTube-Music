// 노래방 모드 브라우저 테스트용 소리: 원곡(가운데 보컬 A4 + 양옆 화음 + 베이스 + 드럼)과 가짜 마이크(A3로 부름)
const fs = require('fs');
const path = require('path');
const E = require('../pitch_eval.js');
const PLAN = [[1, 5], [6, 10], [11, 15], [16, 20], [21, 25], [26, 29.5]];
const song = E.makeSong(4242, { dur: 30, voice: 'female', vocalDb: 0, plan: PLAN, fixedMidi: 69 });
fs.writeFileSync(path.join(__dirname, 'karaoke_song.wav'), E.wav([song.L, song.R], E.SR));
// 가짜 마이크: A3(220Hz)를 쉬지 않고 부름 (크롬이 반복 재생)
const mic = E.makeSong(77, { dur: 30, voice: 'male', vocalDb: 60, plan: [[0.05, 29.95]], fixedMidi: 57 });
fs.writeFileSync(path.join(__dirname, 'mic_a3.wav'), E.wav([mic.voc], E.SR));
console.log('karaoke_song.wav, mic_a3.wav');
