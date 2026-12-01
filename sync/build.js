// Copies the calculator engine into the Apps Script project so the sheet and dioba.app use the same math.
// Run: node sync/build.js   (then push sync/src with clasp, or paste the files into the Apps Script editor)
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'calculator', 'engine.js');
const out = path.join(__dirname, 'src', 'Engine.js');
let code = fs.readFileSync(src, 'utf8');
// Apps Script has no `module`; make the global explicit so DiobaEngine is always defined
code = code.replace(/\}\)\(this, function \(\) \{/, '})(typeof globalThis !== \'undefined\' ? globalThis : this, function () {');
if (!code.includes('globalThis')) throw new Error('engine.js wrapper changed; update sync/build.js');
fs.writeFileSync(out, '// GENERATED from calculator/engine.js by sync/build.js. Do not edit here.\n' + code);
console.log('Wrote ' + path.relative(process.cwd(), out));
