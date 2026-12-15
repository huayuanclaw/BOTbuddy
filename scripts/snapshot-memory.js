const fs = require('fs'); const path = require('path');
const src = 'C:/Users/Administrator/Desktop/BOTbuddy/.workbuddy/memory/MEMORY.md';
const dst = 'C:/Users/Administrator/Desktop/BOTbuddy/.workbuddy/memory/MEMORY.md.bak-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
fs.copyFileSync(src, dst);
console.log('备份到', dst, 'bytes=' + fs.statSync(src).size);
