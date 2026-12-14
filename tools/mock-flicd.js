#!/usr/bin/env node
// Development helper: pretends to be Flic's flicd daemon so the scoreboard can be
// tested without Bluetooth. Usage: node tools/mock-flicd.js   then type commands:
//   1 / 2 / 3 / 4  = single press on button 1-4     d1 = double press   h1 = hold
//   pair           = simulate pairing a new button
'use strict';
const net = require('net');
const readline = require('readline');
const { strToAddr } = require('../lib/flic');
const BUTTONS = ['80:e4:da:70:00:01', '80:e4:da:70:00:02', '80:e4:da:70:00:03', '80:e4:da:70:00:04'];
let sock = null; const chans = {}; // addr -> connId
function pkt(op, payload) { const h = Buffer.alloc(3); h.writeUInt16LE(payload.length + 1, 0); h[2] = op; return Buffer.concat([h, payload]); }
function info() {
  const p = Buffer.alloc(15 + BUTTONS.length * 6); p[0] = 2; p.writeUInt16LE(BUTTONS.length, 13);
  BUTTONS.forEach((a, i) => strToAddr(a).copy(p, 15 + i * 6)); return pkt(9, p);
}
// raw down/up events, like a real button (opcode 4: 0 = down, 1 = up)
function raw(i, up) {
  const a = BUTTONS[i]; const id = chans[a]; if (!sock || !id) return console.log('not connected / no channel');
  const p = Buffer.alloc(10); p.writeUInt32LE(id, 0); p[4] = up ? 1 : 0; p[5] = 0; p.writeUInt32LE(0, 6); sock.write(pkt(4, p));
}
// type 3 = single press, 4 = double press (gapMs between the presses), 5 = hold (holdMs)
function click(i, type, { gapMs = 200, holdMs = 1300 } = {}) {
  raw(i, false);
  if (type === 5) return setTimeout(() => raw(i, true), holdMs);
  setTimeout(() => raw(i, true), 80);
  if (type === 4) { setTimeout(() => raw(i, false), 80 + gapMs); setTimeout(() => raw(i, true), 160 + gapMs); }
}
net.createServer((s) => {
  sock = s; console.log('scoreboard connected');
  let buf = Buffer.alloc(0);
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const len = buf.readUInt16LE(0); if (buf.length < 2 + len) break;
      const op = buf[2], p = buf.subarray(3, 2 + len); buf = buf.subarray(2 + len);
      if (op === 0) s.write(info());
      if (op === 3) { const id = p.readUInt32LE(0); const addr = [...p.subarray(4, 10)].reverse().map((x) => x.toString(16).padStart(2, '0')).join(':'); chans[addr] = id; const r = Buffer.alloc(6); r.writeUInt32LE(id, 0); r[4] = 0; r[5] = 2; s.write(pkt(1, r)); const st = Buffer.alloc(6); st.writeUInt32LE(id, 0); st[4] = 2; s.write(pkt(2, st)); }
      if (op === 12) { const id = p.readUInt32LE(0); const r = Buffer.alloc(16); r.writeUInt32LE(id, 0); r.writeInt32LE(87, 4); s.write(pkt(20, r)); }
      if (op === 9) {
        const wid = p.readUInt32LE(0); const na = '80:e4:da:70:00:09';
        setTimeout(() => { const f = Buffer.alloc(27); f.writeUInt32LE(wid, 0); strToAddr(na).copy(f, 4); f[10] = 5; f.write('F2-99', 11); s.write(pkt(16, f)); }, 800);
        setTimeout(() => { const f = Buffer.alloc(5); f.writeUInt32LE(wid, 0); f[4] = 0; s.write(pkt(18, f)); BUTTONS.push(na); s.write(pkt(8, strToAddr(na))); }, 1600);
      }
    }
  });
  s.on('close', () => { sock = null; console.log('disconnected'); });
}).listen(+process.env.FLICD_PORT || 5551, () => console.log('mock flicd on', +process.env.FLICD_PORT || 5551));
if (process.stdin.isTTY || process.env.MOCK_STDIN) readline.createInterface({ input: process.stdin }).on('line', (l) => {
  l = l.trim(); const m = l.match(/^([dh]?)(\d)$/);
  if (m) click(+m[2] - 1, m[1] === 'd' ? 4 : m[1] === 'h' ? 5 : 3);
});
module.exports = { click };
