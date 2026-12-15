const fs = require('fs'); const path = require('path');
const now = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = `C:/Users/Administrator/Desktop/BOTbuddy/scripts/_ai_style_backup/${now}`;
fs.mkdirSync(dir, { recursive: true });
const files = [
  'miniprogram/pages/ai/ai.js',
  'miniprogram/pages/ai/ai.wxml',
  'miniprogram/pages/ai/ai.wxss'
];
for (const f of files) {
  const src = `C:/Users/Administrator/Desktop/BOTbuddy/${f}`;
  const dst = path.join(dir, f.replace(/\//g, '~'));
  fs.copyFileSync(src, dst);
  console.log('backup', f, '->', dst);
}
