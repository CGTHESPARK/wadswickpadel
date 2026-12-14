// Two Pis linked: one event across both courts. Run: node test/twocourts.test.js
'use strict';
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os'); const assert = require('assert');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function court(port, name, pin) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-'));
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port, courtName: name, adminPin: pin, flicd: { enabled: false } }));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PADEL_DATA: DATA }), stdio: 'ignore' });
  const B = 'http://127.0.0.1:' + port; let cookie = '';
  const api = {
    proc, B,
    async login(p) { const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: p }) }); cookie = (r.headers.get('set-cookie') || '').split(';')[0]; return r.json(); },
    async cmd(c) { const r = await fetch(B + '/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(c) }); return r.json(); },
    async state() { return (await fetch(B + '/api/state', { headers: { Cookie: cookie } })).json(); },
    async get(p) { const r = await fetch(B + p, { headers: { Cookie: cookie } }); return { status: r.status, json: await r.json().catch(() => null) }; },
    async post(p, c) { const r = await fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(c) }); return r.json(); },
  };
  return api;
}
(async () => {
  let ok = 0; const t = (n) => { ok++; console.log('  ✓ ' + n); };
  const A = court(8111, 'Court 1', 'alpha-1'), Bc = court(8112, 'Court 2', 'bravo-2');
  try {
    await sleep(900);
    await A.login('alpha-1'); await Bc.login('bravo-2');
    await A.cmd({ type: 'settings', value: { peers: [{ name: 'Court 2', url: Bc.B, password: 'wrong' }] } }); await sleep(800);
    let s = await A.state(); assert.strictEqual(s.peers[0].status.ok, false); assert.strictEqual(s.peers[0].password, undefined); t('wrong password: link reported as failed, password never exposed');
    await A.cmd({ type: 'settings', value: { peers: [{ name: 'Court 2', url: Bc.B, password: 'bravo-2' }] } }); await sleep(800);
    s = await A.state(); assert.strictEqual(s.peers[0].status.ok, true); t('courts linked with Court 2 coach password');
    // control Court 2 through Court 1's panel
    let r = await A.post('/peer/0/api/cmd', { type: 'message', title: 'Hello from Court 1', style: 'banner' });
    assert.ok(r.ok); assert.strictEqual((await Bc.state()).display.message.title, 'Hello from Court 1'); t('Court 1 panel controls Court 2 (proxy)');
    let a;
    const pr = await A.get('/peer/0/api/state'); assert.strictEqual(pr.json.court, 'Court 2'); t('Court 2 live state readable through Court 1');
    // points match on Court 2 started from Court 1's panel, live score readable from Court 1
    r = await A.post('/peer/0/api/cmd', { type: 'newMatch', preset: 'pts24', teams: [{ name: 'Tom & Jess' }, { name: 'Sam & Alex' }] });
    for (let i = 0; i < 24; i++) await A.post('/peer/0/api/cmd', { type: 'point', team: i < 15 ? 0 : 1 });
    const st2 = (await A.get('/peer/0/api/state')).json;
    assert.strictEqual(st2.match.status, 'finished'); assert.deepStrictEqual(st2.match.points, [15, 9]); t('24-point (Americano-style) match on Court 2, final 15–9 visible on Court 1');
    const res = (await A.get('/peer/0/api/results')).json; assert.ok(res[0].sets[0] === '15-9 pts'); t('Court 2 result history readable from Court 1');
    // timed match ends itself
    await A.cmd({ type: 'newMatch', preset: 'custom', presetName: '1-Minute Match', rules: { matchType: 'points', pointsMode: 'timed', timedMinutes: 0.02 } });
    await A.cmd({ type: 'point', team: 1 }); await sleep(2200);
    a = await A.state(); assert.strictEqual(a.match.status, 'finished'); assert.strictEqual(a.match.winner, 1); t('timed match ends at the score when time is up');
    // Americano match list loaded onto both courts from Court 1's panel
    const rules = { matchType: 'points', pointsMode: 'total', pointsTarget: 4, serveEvery: 4, sideChanges: false };
    const mk = (a1, b1, srv) => ({ teams: [{ name: a1, players: a1.split(' & ') }, { name: b1, players: b1.split(' & ') }], firstServer: srv || 0 });
    r = await A.cmd({ type: 'queueLoad', title: 'Friday Americano', presetName: '4 points', rules, matches: [mk('Tom & Jess', 'Sam & Alex'), mk('Tom & Sam', 'Jess & Alex', 1)] }); assert.ok(r.ok);
    r = await A.post('/peer/0/api/cmd', { type: 'queueLoad', title: 'Friday Americano', presetName: '4 points', rules, matches: [mk('Mia & Ben', 'Zoe & Leo')] }); assert.ok(r.ok);
    a = await A.state(); let b = (await A.get('/peer/0/api/state')).json;
    assert.strictEqual(a.queue.matches.length, 2); assert.strictEqual(b.queue.matches[0].teams[0].name, 'Mia & Ben'); t('match lists loaded onto both courts from one panel');
    if (a.match) await A.cmd({ type: 'home' });
    await A.cmd({ type: 'button', slot: 'end1', click: 'click' }); a = await A.state();
    assert.strictEqual(a.match.queueN, 1); assert.strictEqual(a.match.teams[1].name, 'Sam & Alex'); assert.strictEqual(a.match.server.team, 0); t('a press starts the next match with names, server and points');
    for (let i = 0; i < 4; i++) await A.cmd({ type: 'point', team: i < 3 ? 0 : 1 });
    a = await A.state(); assert.deepStrictEqual(a.queue.matches[0].score, [3, 1]); assert.strictEqual(a.queue.matches[0].status, 'done'); t('result recorded against match 1');
    await A.cmd({ type: 'home' }); a = await A.state(); assert.strictEqual(a.match, null);
    await A.cmd({ type: 'button', slot: 'end2', click: 'double' }); a = await A.state(); assert.strictEqual(a.queue.matches[1].firstServer, 0); t('double-press on the ready screen swaps who serves first');
    await A.cmd({ type: 'queueScore', n: 2, score: [2, 2] }); a = await A.state(); assert.strictEqual(a.queue.matches[1].status, 'done'); t('coach can enter a score by hand');
    await A.cmd({ type: 'button', slot: 'end1', click: 'hold' }); a = await A.state(); assert.strictEqual(a.queue, null); t('hold on the finished list closes it');
    console.log(`\n${ok} two-court checks passed`);
  } catch (e) { console.error('  ✗', e.message); process.exitCode = 1; }
  A.proc.kill(); Bc.proc.kill(); process.exit();
})();
