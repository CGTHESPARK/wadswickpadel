// Copies the left/right Flic button layout from the old scoreboard (input_pi.py)
// into this scoreboard's config: left -> End 1, right -> End 2.
// Usage: node scripts/import-old-buttons.js ~/input_pi.py data/config.json
'use strict';
const fs = require('fs');
const [src, dest] = process.argv.slice(2);
const text = fs.readFileSync(src, 'utf8');
const re = /["']([0-9a-f]{2}(?::[0-9a-f]{2}){5})["']\s*:\s*["'](left|right)["']/gi;
const found = [];
let m;
while ((m = re.exec(text))) found.push({ addr: m[1].toLowerCase(), side: m[2].toLowerCase() });
if (!found.length) { console.log('No buttons found in ' + src); process.exit(0); }
let c = {};
try { c = JSON.parse(fs.readFileSync(dest, 'utf8')); } catch (e) {}
c.buttons = Array.isArray(c.buttons) ? c.buttons : [];
for (const b of found) {
  if (c.buttons.some((x) => x.addr === b.addr)) continue;
  const slot = b.side === 'left' ? 'end1' : 'end2';
  c.buttons.push({ addr: b.addr, slot, label: b.side === 'left' ? 'Left (from old system)' : 'Right (from old system)' });
  console.log('Imported ' + b.addr + ' (' + b.side + ') -> ' + (slot === 'end1' ? 'End 1' : 'End 2'));
}
fs.writeFileSync(dest, JSON.stringify(c, null, 2));
