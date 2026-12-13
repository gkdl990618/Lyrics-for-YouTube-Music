// 코드에서 번역이 필요한 한국어 문장을 모두 뽑음 (단위 테스트와 사전 작성에 사용)
const fs = require('fs');
const path = require('path');
module.exports = function keys(ext) {
  const out = new Set();
  const js = ['content.js', 'background.js', 'options.js', 'mic.js'].map((f) => fs.readFileSync(path.join(ext, f), 'utf8')).join('\n');
  const strRe = /'((?:[^'\\\n]|\\.)*)'/g;
  // T('…'), bindT(x, 'prop', '…'), btn('글', '설명'), ibtn(icon, '설명'), tbtn(icon, '글', '설명')
  const callRe = /\b(T|bindT|btn|ibtn|tbtn|sbtn|card|lg)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  let m;
  while ((m = callRe.exec(js))) {
    let s; strRe.lastIndex = 0;
    while ((s = strRe.exec(m[2]))) if (/[가-힣]/.test(s[1])) out.add(s[1].replace(/\\'/g, "'"));
  }
  // 객체에 모아 둔 문장 (MESSAGES, LINK_TEXT, PRESET_NAMES, TABS, srcLabel 등)
  for (const s of js.matchAll(/\bT\('((?:[^'\\\n]|\\.)*)'/g)) if (/[\uac00-\ud7a3]/.test(s[1])) out.add(s[1].replace(/\\'/g, "'"));
  for (const blk of js.match(/const (MESSAGES|LINK_TEXT|PRESET_NAMES|TABS|MIC_TEXT) = [\s\S]*?;\n/g) || []) {
    let s; strRe.lastIndex = 0;
    while ((s = strRe.exec(blk))) if (/[가-힣]/.test(s[1])) out.add(s[1]);
  }
  for (const s of js.matchAll(/srcLabel: '([^']*[가-힣][^']*)'/g)) out.add(s[1]);
  out.add('자동 (브라우저 언어)'); out.add('등록된 가사');
  const dec = (x) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  for (const f of ['options.html', 'mic.html']) {
    const html = fs.readFileSync(path.join(ext, f), 'utf8');
    for (const a of html.matchAll(/data-i18n(?:-html|-ph)?="([^"]*)"/g)) out.add(dec(a[1]));
  }
  return [...out];
};
if (require.main === module) for (const k of module.exports(process.argv[2] || 'extension')) console.log(k);
