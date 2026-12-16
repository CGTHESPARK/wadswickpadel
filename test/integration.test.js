// End-to-end: mock flicd (raw press/release timing) + real server. Run: node test/integration.test.js
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
process.env.FLICD_PORT = '5599';
const mock = require('../tools/mock-flicd');
const { GestureDetector } = require('../lib/gestures');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-'));
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: 8097, flicd: { enabled: true, host: '127.0.0.1', port: 5599 } }));
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PADEL_DATA: DATA }), stdio: 'ignore' });
const B = 'http://127.0.0.1:8097';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = '';
async function post(p, body) { const r = await fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); }
const state = async () => (await fetch(B + '/api/state')).json();
const BTN = ['80:e4:da:70:00:01', '80:e4:da:70:00:02', '80:e4:da:70:00:03', '80:e4:da:70:00:04'];
const PRESS = 3, DOUBLE = 4, HOLD = 5;
const WAIT = 800; // > 600 ms double-press window

async function gestureTiming(t) {
  const got = [];
  const d = new GestureDetector((g) => got.push(g), { doubleMs: 600, holdMs: 1000 });
  const tap = async (gapAfter) => { d.press(); await sleep(60); d.release(); await sleep(gapAfter); };
  await tap(540); await tap(700); assert.deepStrictEqual(got, ['double']); t('second press 0.54 s after release = double-press');
  got.length = 0; await tap(650); await tap(700); assert.deepStrictEqual(got, ['click', 'click']); t('second press 0.65 s after release = two single presses');
  got.length = 0; d.press(); await sleep(1100); assert.deepStrictEqual(got, ['hold']); d.release(); await sleep(700); assert.deepStrictEqual(got, ['hold']); t('hold fires after 1 s while still held, release adds nothing');
  const d2 = new GestureDetector((g) => got.push(g), { doubleMs: 600, holdMs: 300, longHoldMs: 1200 });
  got.length = 0; d2.press(); await sleep(1400); d2.release(); assert.deepStrictEqual(got, ['hold', 'longhold']); t('long hold: hold first, then long hold while still held');
  got.length = 0; d2.press(); await sleep(800); d2.release(); await sleep(700); assert.deepStrictEqual(got, ['hold']); t('letting go before the long-hold time gives only a hold');
}

(async () => {
  let ok = 0; const t = (n) => { ok++; console.log('  ✓ ' + n); };
  try {
    await gestureTiming(t);
    assert.strictEqual((await post('/api/cmd', { type: 'undo' })).error, 'login required'); t('commands need login');
    assert.ok((await post('/api/login', { pin: '1234' })).ok); t('PIN login');
    let s = await state();
    assert.ok(s.flic.connected); assert.strictEqual(s.unassigned.length, 4); t('connected to flicd, 4 buttons discovered');
    const slots = ['end1', 'end1', 'end2', 'end2'];
    for (let i = 0; i < 4; i++) await post('/api/cmd', { type: 'assignButton', addr: BTN[i], slot: slots[i], label: `${slots[i]} ${i % 2 ? 'right' : 'left'}` });
    s = await state(); assert.strictEqual(s.buttons.length, 4); assert.strictEqual(s.buttons[0].battery, 87); t('buttons assigned, battery reported');

    await post('/api/cmd', { type: 'homeSelect', preset: 'bo3', deuce: 'golden' });
    mock.click(0, PRESS); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.preset, 'bo3stb'); t('home: press scrolls game modes');
    mock.click(3, DOUBLE); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.step, 'deuce'); assert.strictEqual(s.match, null); t('home: double-press selects mode → 40-40 rule menu');
    mock.click(1, PRESS); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.deuce, 'star'); t('home: press scrolls 40-40 rules');
    mock.click(2, DOUBLE); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.step, 'ends'); assert.strictEqual(s.home.ends, 'odd'); assert.strictEqual(s.match, null); t('home: double-press → change-of-ends menu (club default first)');
    mock.click(1, PRESS); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.ends, 'set'); t('home: press scrolls change-of-ends options');
    mock.click(1, PRESS); await sleep(WAIT); mock.click(1, PRESS); await sleep(WAIT); s = await state(); assert.strictEqual(s.home.ends, 'odd'); t('home: change-of-ends options loop round');
    mock.click(2, DOUBLE); await sleep(WAIT); s = await state(); assert.ok(s.match && s.match.status === 'playing'); assert.strictEqual(s.match.preset, 'bo3stb'); assert.strictEqual(s.match.rules.deuce, 'star'); assert.strictEqual(s.match.rules.sideChanges, 'odd'); t('home: double-press starts the match with the chosen ends');

    mock.click(0, PRESS); await sleep(WAIT); s = await state(); assert.deepStrictEqual(s.match.points, [1, 0]); t('End 1 press = point for team at End 1');
    mock.click(3, PRESS); await sleep(WAIT); s = await state(); assert.deepStrictEqual(s.match.points, [1, 1]); t('End 2 press = point for other team');
    mock.click(1, DOUBLE); await sleep(WAIT); s = await state(); assert.deepStrictEqual(s.match.points, [1, 0]); t('double-press (any button) = undo');
    mock.click(0, DOUBLE, { gapMs: 700 }); await sleep(1600); s = await state(); assert.deepStrictEqual(s.match.points, [3, 0]); t('presses 0.7 s apart = two points, not undo');
    mock.click(1, PRESS); await sleep(WAIT);
    s = await state(); assert.deepStrictEqual(s.match.games, [1, 0]); assert.strictEqual(s.match.ends.end1, 1); assert.strictEqual(s.display.flash.type, 'changeEnds'); t('ends swap after game 1 + notice');
    mock.click(0, PRESS); await sleep(WAIT); s = await state(); assert.deepStrictEqual(s.match.points, [0, 1]); t('after swap, End 1 buttons score for Team B');

    mock.click(2, HOLD); await sleep(1500); s = await state();
    assert.strictEqual(s.match, null); assert.strictEqual(s.home.step, 'mode'); assert.ok(s.parked); t('hold any button = reset to home screen (match kept)');
    await post('/api/cmd', { type: 'resumeParked' }); s = await state(); assert.deepStrictEqual(s.match.games, [1, 0]); assert.deepStrictEqual(s.match.points, [0, 1]); t('coach can resume the reset match');
    mock.click(1, HOLD); await sleep(1500); mock.click(0, HOLD); await sleep(1500); s = await state(); assert.strictEqual(s.match, null); assert.strictEqual(s.home.step, 'mode'); t('hold on home screen stays on home');

    await post('/api/cmd', { type: 'newMatch', preset: 'bo3' });
    await post('/api/cmd', { type: 'lock', value: true }); mock.click(0, PRESS); await sleep(WAIT);
    s = await state(); assert.deepStrictEqual(s.match.points, [0, 0]); await post('/api/cmd', { type: 'lock', value: false }); t('lock ignores presses');

    await post('/api/cmd', { type: 'pair' }); await sleep(2000); s = await state();
    assert.strictEqual(s.flic.pairing.state, 'done'); assert.ok(s.unassigned.includes('80:e4:da:70:00:09')); t('pairing wizard adds new button');
    // players' QR set-up
    mock.click(0, HOLD); await sleep(1500);
    s = await (await fetch(B + '/api/state', { headers: { Cookie: cookie } })).json(); const code = s.play.code; assert.ok(code && s.play.url.includes('/play?c=' + code));
    let pr = await fetch(B + '/api/play/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'XXXX' }) }); assert.strictEqual(pr.status, 403); t('QR: wrong court code refused');
    pr = await (await fetch(B + '/api/play/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, preset: 'tb7', deuce: 'advantage', firstServer: 1, teams: [{ name: 'The Smashers', players: ['Tom', 'Jess'] }, { name: 'Net Gains' }] }) })).json();
    s = await (await fetch(B + '/api/state', { headers: { Cookie: cookie } })).json();
    assert.ok(pr.ok); assert.strictEqual(s.match.teams[0].name, 'The Smashers'); assert.strictEqual(s.match.preset, 'tb7'); assert.strictEqual(s.match.server.team, 1); assert.notStrictEqual(s.play.code, code); t('QR: players start a match with their names; code changes');
    pr = await fetch(B + '/api/play/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.play.code }) }); assert.strictEqual(pr.status, 409); t('QR: cannot replace a match in progress');
    await post('/api/cmd', { type: 'settings', value: { play: { enabled: false } } }); mock.click(0, HOLD); await sleep(1500);
    s = await (await fetch(B + '/api/state', { headers: { Cookie: cookie } })).json();
    pr = await fetch(B + '/api/play/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.play.code }) }); assert.strictEqual(pr.status, 403); t('QR: switched off in Settings → refused');
    await post('/api/cmd', { type: 'button', slot: 'end1', click: 'longhold' }); s = await state();
    assert.strictEqual(s.display.flash.type, 'coachQr'); assert.ok(s.display.flash.url.endsWith('/admin')); t('10 s hold shows coach-login QR on the TV');
    await post('/api/login', { pin: '1234' }); s = await state(); assert.strictEqual(s.display.flash, null); t('coach logging in closes the QR');
    await post('/api/cmd', { type: 'settings', value: { adminPin: 'Wadswick-2027' } }); cookie = '';
    assert.ok((await post('/api/login', { pin: '1234' })).error); assert.ok((await post('/api/login', { pin: 'Wadswick-2027' })).ok); t('password (letters + numbers) can be set and used');
    const cfg = await (await fetch(B + '/api/config', { headers: { Cookie: cookie } })).json();
    const r = await (await fetch(B + `/api/button?slot=end2&click=click&key=${cfg.buttonKey}`)).json(); assert.ok(r.ok); t('HTTP button hook (Flic Hub) with key');
    await post('/api/cmd', { type: 'message', title: 'Water break', style: 'full' }); s = await state(); assert.strictEqual(s.display.message.title, 'Water break'); t('coach message');
    await post('/api/cmd', { type: 'timer', seconds: 300, label: 'Drill' }); s = await state(); assert.ok(s.display.timer.endsAt > Date.now()); t('timer');
    await post('/api/cmd', { type: 'newMatch', preset: 'bo3' });
    srv.kill('SIGTERM'); await sleep(600);
    const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json')));
    assert.ok(saved.match && saved.match.status === 'playing'); t('match state persisted for power cuts');
    console.log(`\n${ok} integration checks passed`);
    process.exit(0);
  } catch (e) { console.error('  ✗', e.message); srv.kill(); process.exit(1); }
})();
