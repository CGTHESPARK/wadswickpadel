#!/usr/bin/env node
/*
 * Wadswick Padel Scoreboard — court server
 * One instance runs on each court's Raspberry Pi. No npm dependencies.
 *
 *   /display   TV scoreboard (Chromium kiosk on the Pi opens this)
 *   /admin     Coach control panel (phone/tablet/laptop, PIN login)
 *   /api/...   JSON API + live Server-Sent-Events stream
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const E = require('./lib/engine');
const { FlicClient } = require('./lib/flic');
const { GestureDetector } = require('./lib/gestures');
const https = require('https');
const { Protect } = require('./lib/protect');

const ROOT = __dirname;
const DATA = process.env.PADEL_DATA || path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });

// ---------------------------------------------------------------- config
const CONFIG_FILE = path.join(DATA, 'config.json');
const DEFAULT_CONFIG = {
  courtName: 'Court 1',
  venueName: 'Wadswick Padel',
  port: 8080,
  adminPin: '1234',
  buttonKey: crypto.randomBytes(8).toString('hex'),
  peers: [],                         // [{ name: 'Court 2', url: 'http://192.168.1.52:8080' }]
  // The courts at the venue: each Pi links to the others by itself, so the coach panel can switch between them.
  // The address is remembered and updated if the router hands out a new one (found by name: court2.local).
  autoLink: true,
  knownCourts: [{ name: 'Court 1', host: 'court1', ip: '192.168.24.198' }, { name: 'Court 2', host: 'court2', ip: '192.168.24.199' }],
  defaults: { preset: 'bo3stb', deuce: 'golden', sideChanges: 'odd', endsEveryPoints: 0 },
  // TV layout: the team nearest each side of the TV follows the change of ends, so your score is always on your side
  tv: { followEnds: true, end1Side: 'left' },
  teamNames: ['Team A', 'Team B'],
  buttons: [],                       // [{ addr, slot: 'end1'|'end2'|'teamA'|'teamB'|'undo', label }]
  timing: { doubleMs: 600, holdMs: 1000, longHoldMs: 10000 },  // long hold shows the coach-login QR code   // double-press window and hold time for the Flic buttons
  // coach instant replay from the court's UniFi Protect camera (off until set up)
  replay: { enabled: false, host: '', username: '', password: '', camera: '', cameraName: '', seconds: 20, quality: 1, lagSeconds: 2, prefetch: true },
  askEndsOnCourt: true,                       // then ask how often to change ends
  askDeuceOnCourt: true,                      // on the mode-select screen, ask for the 40-40 rule after the game mode
  overlays: { setWonSeconds: 5, matchWonSeconds: 300, changeEndsSeconds: 5, idleResetMinutes: 20, callSeconds: 2.5 },   // idle: a match left with no points scored goes back to the home screen   // pop-up screens clear themselves after these
  flicd: { enabled: true, host: '127.0.0.1', port: 5551 },
  footer: '@WADSWICKPADEL  ·  WADSWICK.CO.UK',
  play: { enabled: true, publicUrl: '' },
  // Online updates: new versions are published as GitHub releases; the Pi checks and installs them
  updates: { repo: 'CGTHESPARK/wadswickpadel', auto: false },
  // Sounds through the TV (HDMI): for each moment 0 = off, or one of four sounds. All off by default.
  sounds: { volume: 70, point: 0, game: 0, set: 0, match: 0, changeEnds: 0, call: 0, undo: 0 },
  // Full-screen adverts (photo or video), off by default. Shown at the moments ticked in "when".
  ads: { enabled: false, items: [], when: { game: false, changeEnds: false, set: true, match: true, homeMinutes: 0 }, imageSeconds: 10, maxVideoSeconds: 60, sound: false },     // QR code on the home screen; publicUrl e.g. https://court1.scores.wadswick.co.uk
  tagline: 'Play. Connect. Enjoy.',
};
function deepMerge(a, b) {
  const out = Array.isArray(a) ? a.slice() : Object.assign({}, a);
  for (const k of Object.keys(b || {})) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && typeof a[k] === 'object' && !Array.isArray(a[k])) out[k] = deepMerge(a[k], b[k]);
    else out[k] = b[k];
  }
  return out;
}
let config = DEFAULT_CONFIG;
try { config = deepMerge(DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))); } catch { /* first run */ }
if (process.env.PORT) config.port = +process.env.PORT;
function saveConfig() { atomicWrite(CONFIG_FILE, JSON.stringify(config, null, 2)); }
saveConfig();

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- runtime state
const STATE_FILE = path.join(DATA, 'state.json');
const rt = {
  match: null,          // engine state
  history: [],          // undo stack (engine states)
  future: [],           // redo stack
  home: { preset: config.defaults.preset, deuce: config.defaults.deuce, step: 'mode' },
  parked: null,         // match put aside by a 'hold' — the coach can resume it
  queue: null,          // match list for an Americano / Mexicano session: { title, rules, presetName, matches:[{n, teams, firstServer, status, score}] }
  display: { screen: 'auto', message: null, timer: null, flash: null, locked: false },
  lastResult: null,
};
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  Object.assign(rt, { match: saved.match || null, history: saved.history || [], home: Object.assign(rt.home, saved.home || {}, { step: 'mode' }), lastResult: saved.lastResult || null, parked: saved.parked || null, queue: saved.queue || null });
  if (saved.display) rt.display = Object.assign(rt.display, { screen: saved.display.screen || 'auto', message: saved.display.message || null, timer: saved.display.timer || null, locked: !!saved.display.locked });
  console.log('Restored saved state' + (rt.match ? ` (match in progress: ${rt.match.status})` : ''));
} catch { /* nothing saved */ }

// Power cut (the Pi itself has just booted): start on the home screen. A match that was being
// played is kept "on hold" so the coach can resume it. A plain software restart keeps the match.
const FRESH_BOOT = process.env.PADEL_FRESH_BOOT ? process.env.PADEL_FRESH_BOOT === '1' : os.uptime() < 300;
if (FRESH_BOOT && rt.match) {
  if (rt.match.status === 'playing') rt.parked = { match: rt.match, history: rt.history.slice(-300), at: Date.now() };
  rt.match = null; rt.history = []; rt.future = [];
  rt.display.screen = 'auto'; rt.display.message = null; rt.display.timer = null;
  console.log('Fresh boot (power cut?) - starting on the home screen');
} else if (rt.match && rt.match.status === 'finished') rt.display.flash = { type: 'match', team: rt.match.winner, until: Date.now() + config.overlays.matchWonSeconds * 1000 };

function persistNow() { clearTimeout(saveTimer); const d = Object.assign({}, rt.display, { flash: null }); atomicWrite(STATE_FILE, JSON.stringify({ match: rt.match, history: rt.history.slice(-300), home: rt.home, display: d, lastResult: rt.lastResult, parked: rt.parked, queue: rt.queue })); }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const d = Object.assign({}, rt.display, { flash: null });
    atomicWrite(STATE_FILE, JSON.stringify({ match: rt.match, history: rt.history.slice(-300), home: rt.home, display: d, lastResult: rt.lastResult, parked: rt.parked, queue: rt.queue }));
  }, 300);
}

const log = [];
function addLog(kind, text, extra) {
  log.unshift(Object.assign({ t: Date.now(), kind, text }, extra || {}));
  if (log.length > 80) log.length = 80;
}

// Live info about physical buttons
const buttonInfo = {}; // addr -> { status, battery, lastClick, lastAt }
const flicStatus = { connected: false, error: null, pairing: null, known: [] };

// ---------------------------------------------------------------- match operations
let activityAt = Date.now();   // last point / undo / new match: used to tidy up a match left behind
function commit(next, why) {
  if (!next || next === rt.match) return false;
  activityAt = Date.now();
  if (rt.match) rt.history.push(rt.match);
  if (rt.history.length > 500) rt.history.shift();
  rt.future = [];
  rt.match = next;
  onEvent(next.lastEvent);
  if (why) addLog('score', why);
  if (next.status === 'finished' && next.queueN) queueFinished(next);
  changed();
  return true;
}

// ---------------------------------------------------------------- sounds on the TV
const SOUND_EVENTS = ['point', 'game', 'set', 'match', 'changeEnds', 'call', 'undo'];
function playSounds(list) {
  const snd = config.sounds || {}, now = Date.now();
  const out = list.map(([k, delay]) => ({ k, v: +snd[k] || 0, at: now + (delay || 0) })).filter((x) => x.v >= 1 && x.v <= 4);
  if (!out.length) return;
  rt.display.sounds = { list: out, volume: snd.volume == null ? 70 : snd.volume, id: crypto.randomBytes(4).toString('hex') };
}
function onEvent(ev) {
  if (!ev) return;
  const o = config.overlays;
  const now = Date.now();
  // one sound for what happened (the biggest moment wins), then the change of ends just after it
  const big = ev.type === 'match' ? 'match' : ev.type === 'set' ? 'set' : ev.type === 'game' ? 'game' : 'point';
  const pick = config.sounds && +config.sounds[big] ? big : 'point';
  playSounds([[pick, 0]].concat(ev.changeEnds && ev.type !== 'match' ? [['changeEnds', 1100]] : []));
  if (ev.type === 'set') rt.display.flash = { type: 'set', team: ev.team, score: ev.setScore, until: now + o.setWonSeconds * 1000, changeEnds: ev.changeEnds };
  else if (ev.type === 'match') {
    // a match from the session list: short result card, then the next match is ready
    rt.display.flash = { type: 'match', team: ev.team, until: now + (rt.match && rt.match.queueN ? 15 : (o.matchWonSeconds || 300)) * 1000 };
    saveResult();
  } else if (ev.changeEnds) rt.display.flash = { type: 'changeEnds', until: now + o.changeEndsSeconds * 1000 };
  else if (rt.display.flash && rt.display.flash.type === 'changeEnds') rt.display.flash = null;
  // adverts: after the "set won" / "change ends" card has shown, or a moment after a game / the match
  const w = (config.ads || {}).when || {};
  const f = rt.display.flash;
  if (ev.type === 'set' && w.set) scheduleAd(f ? f.until : now + 1500);
  else if (ev.type === 'match' && w.match && adsOn()) {
    // with an end-of-match advert: winner card for 5 s, then the advert, then the home screen
    if (f && f.type === 'match') f.until = Math.min(f.until, now + 5000);
    scheduleAd(now + 5000);
  }
  else if (ev.changeEnds && w.changeEnds) scheduleAd(f ? f.until : now + 1500);
  else if (ev.type === 'game' && w.game) scheduleAd(f ? f.until : now + 1500);
}

// ---------------------------------------------------------------- software updates
const VERSION = require('./package.json').version;
const upd = { latest: null, url: null, notes: '', checkedAt: 0, error: null, busy: null };
function newer(a, b) { const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
function httpsGet(u, opts = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(u, { headers: Object.assign({ 'User-Agent': 'wadswick-padel-scoreboard' }, opts.headers || {}), timeout: 30000 }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 6) { r.resume(); return resolve(httpsGet(new URL(r.headers.location, u).href, opts, hops + 1)); }
      if (r.statusCode !== 200) { r.resume(); return reject(new Error('HTTP ' + r.statusCode)); }
      const chunks = []; let n = 0;
      r.on('data', (c) => { n += c.length; if (n > 300 * 1024 * 1024) { req.destroy(new Error('too big')); } else chunks.push(c); });
      r.on('end', () => resolve(Buffer.concat(chunks)));
      r.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
async function checkUpdate() {
  const repo = (config.updates.repo || '').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { upd.error = 'No update source set'; changed(); return upd; }
  upd.busy = 'checking'; changed();
  try {
    // the latest version is whatever is on the repository's main branch
    const raw = process.env.PADEL_UPDATE_RAW || 'https://raw.githubusercontent.com';
    const zipBase = process.env.PADEL_UPDATE_ZIP || 'https://codeload.github.com';
    const pkg = JSON.parse((await httpsGet(`${raw}/${repo}/main/package.json?t=${Date.now()}`)).toString());
    let notes = '';
    try { const parts = (await httpsGet(`${raw}/${repo}/main/CHANGES.md?t=${Date.now()}`)).toString().split(/\n## /); notes = parts.length > 1 ? parts[1].replace(/^[^\n]*\n/, '').trim() : ''; } catch { }
    Object.assign(upd, { latest: String(pkg.version), url: `${zipBase}/${repo}/zip/refs/heads/main`, notes: notes.slice(0, 1500), error: null });
  } catch (e) { upd.error = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|timed out/.test(e.message) ? 'No internet connection' : (/HTTP 404/.test(e.message) ? 'Nothing found at ' + repo : /HTTP 403/.test(e.message) ? 'GitHub said no (403). Check the update source, or try again in an hour' : e.message); }
  upd.checkedAt = Date.now(); upd.busy = null; changed();
  return upd;
}
async function installOnlineUpdate(source) {
  if (upd.busy) throw new Error('Already ' + upd.busy);
  await checkUpdate();
  if (upd.error) throw new Error(upd.error);
  if (!newer(upd.latest, VERSION)) throw new Error('Already up to date (version ' + VERSION + ')');
  upd.busy = 'downloading'; changed();
  try {
    const zip = await httpsGet(upd.url);
    upd.busy = 'installing'; changed();
    const v = await applyUpdateZip(zip);
    addLog('admin', `Online update to version ${v} (${source})`);
    restartSoon();
    return v;
  } catch (e) { upd.busy = null; upd.error = 'Update failed: ' + e.message; changed(); throw e; }
}
async function applyUpdateZip(body) {
  if (body.length < 4 || body.readUInt32LE(0) !== 0x04034b50) throw new Error('That is not a zip file');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'padel-update-'));
  const run = (cmd, args) => new Promise((ok, bad) => require('child_process').execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, out, err) => (e ? bad(new Error(String(err || e.message).trim())) : ok(out))));
  try {
    const zip = path.join(tmp, 'update.zip');
    fs.writeFileSync(zip, body);
    await run('unzip', ['-q', '-o', zip, '-d', path.join(tmp, 'x')]);
    const find = (d, depth) => { if (fs.existsSync(path.join(d, 'server.js')) && fs.existsSync(path.join(d, 'lib', 'engine.js'))) return d; if (!depth) return null; for (const n of fs.readdirSync(d)) { const q = path.join(d, n); if (fs.statSync(q).isDirectory()) { const r = find(q, depth - 1); if (r) return r; } } return null; };
    const src = find(path.join(tmp, 'x'), 2);
    if (!src) throw new Error('This zip is not the Wadswick Padel scoreboard');
    const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
    if (pkg.name !== require('./package.json').name) throw new Error('This zip is not the Wadswick Padel scoreboard');
    fs.rmSync(path.join(src, 'data'), { recursive: true, force: true });   // never overwrite settings / results
    await run('cp', ['-a', src + '/.', ROOT + '/']);
    for (const f of fs.readdirSync(path.join(ROOT, 'scripts'))) if (f.endsWith('.sh')) fs.chmodSync(path.join(ROOT, 'scripts', f), 0o755);   // zips can lose this
    addLog('admin', `Software updated to version ${pkg.version} - restarting`);
    return pkg.version;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function restartSoon() { setTimeout(() => { persistNow(); process.exit(0); }, 800); }   // systemd starts the new version
// automatic updates: check every 6 hours; install overnight (1–5 am) when no match is being played
setTimeout(() => { if (config.updates.repo) checkUpdate(); }, 60000);
setInterval(async () => {
  if (!config.updates.repo) return;
  await checkUpdate();
  const h = new Date().getHours();
  if (config.updates.auto && upd.latest && newer(upd.latest, VERSION) && h >= 1 && h < 5 && !(rt.match && rt.match.status === 'playing')) installOnlineUpdate('automatic').catch(() => {});
}, 6 * 3600 * 1000);

// ---------------------------------------------------------------- adverts
let adPending = null;          // { at } — an advert is due once the current card has shown
let adIdx = 0, homeSince = Date.now();
function adsOn() { const a = config.ads; return a && a.enabled && a.items.some((x) => x.on !== false); }
function scheduleAd(at) { if (adsOn()) adPending = { at }; }
function showAd(id) {
  const a = config.ads, list = a.items.filter((x) => x.on !== false);
  const item = id ? a.items.find((x) => x.id === id) : list[adIdx++ % Math.max(1, list.length)];
  if (!item) return false;
  const secs = item.type === 'video' ? a.maxVideoSeconds : (item.seconds || a.imageSeconds);
  rt.display.ad = { id: item.id, url: item.url, type: item.type, sound: !!a.sound, started: Date.now(), until: Date.now() + secs * 1000 };
  adPending = null;
  addLog('display', 'Advert: ' + (item.name || item.type));
  changed();
  return true;
}
function stopAd() { const had = !!(rt.display.ad || adPending); rt.display.ad = null; adPending = null; if (had) changed(); return had; }

function saveResult() {
  const m = rt.match; if (!m) return;
  const r = {
    at: Date.now(), court: config.courtName, preset: m.presetName, matchNo: m.queueN || null, teams: m.teams,
    sets: m.rules.matchType === 'points' ? [m.points.join('-') + ' pts'] : m.sets.map((s) => (s.superTb || s.tbOnly ? 'TB ' + (s.tb || s.games).join('-') : s.games.join('-') + (s.tb ? ` (${Math.min(...s.tb)})` : ''))),
    winner: m.winner, durationMin: Math.round((Date.now() - m.startedAt) / 60000),
  };
  rt.lastResult = r;
  fs.appendFile(path.join(DATA, 'results.jsonl'), JSON.stringify(r) + '\n', () => {});
}

function point(team, source) {
  if (!rt.match || rt.match.status !== 'playing') return false;
  if (rt.display.replay && !rt.display.replay.loading) rt.display.replay = null;   // a new point ends a replay that's playing on the TV
  setTimeout(prepareReplay, 0);
  return commit(E.addPoint(rt.match, team), `Point ${rt.match.teams[team].name}${source ? ' (' + source + ')' : ''}`);
}
function undo(source) {
  if (!rt.history.length) return false;
  rt.future.push(rt.match);
  rt.match = rt.history.pop();
  activityAt = Date.now();
  playSounds([['undo', 0]]);
  rt.display.flash = null;
  addLog('score', 'Undo' + (source ? ' (' + source + ')' : ''));
  changed();
  return true;
}
function resumeParked() {
  if (!rt.parked) return false;
  rt.match = rt.parked.match; rt.history = rt.parked.history || []; rt.future = []; rt.parked = null; activityAt = Date.now();
  rt.display.flash = null; rt.display.screen = 'auto';
  addLog('match', 'Match resumed'); changed();
  return true;
}
function redo() {
  if (!rt.future.length) return false;
  rt.history.push(rt.match);
  rt.match = rt.future.pop();
  addLog('score', 'Redo');
  changed();
  return true;
}
// ---------------------------------------------------------------- player QR set-up
// The TV shows a QR code containing a short court code, so only people who can see the TV can start a match.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const play = { code: null, prev: null, at: 0 };
function newPlayCode() {
  play.prev = play.code;
  play.code = Array.from(crypto.randomBytes(4), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  play.at = Date.now();
}
newPlayCode();
setInterval(() => { if (Date.now() - play.at > 30 * 60000) { newPlayCode(); changed(); } }, 60000);
// What players are choosing on their phone right now, mirrored live on the TV home screen
let draft = null;               // { preset, deuce, first, teams:[{name,players}], at }
const DRAFT_MS = 90 * 1000;     // disappears if the phone goes quiet
setInterval(() => { if (draft && Date.now() - draft.at > DRAFT_MS) { draft = null; changed(); } }, 5000);
// Phones that scanned the TV's QR code become a remote: same as a court button, for 4 hours
const remotes = {};             // token -> expiry
const REMOTE_MS = 4 * 3600 * 1000;
function newRemote() { const t = crypto.randomBytes(16).toString('hex'); remotes[t] = Date.now() + REMOTE_MS; for (const k of Object.keys(remotes)) if (remotes[k] < Date.now()) delete remotes[k]; return t; }
function remoteOk(t) { return !!(t && remotes[t] && remotes[t] > Date.now()); }
function playCodeOk(c) { c = String(c || '').toUpperCase(); return !!c && (c === play.code || c === play.prev); }
function baseUrl() { return (config.play.publicUrl || '').replace(/\/$/, '') || `http://${lanAddresses()[0] || 'localhost'}:${config.port}`; }
function playUrl() { return `${baseUrl()}/play?c=${play.code}`; }
function showCoachQr() {
  rt.display.flash = { type: 'coachQr', url: baseUrl() + '/admin', until: Date.now() + 60000 };
  addLog('admin', 'Coach login QR code shown on the TV');
  changed();
}

function startMatch(opts = {}) {
  const preset = opts.preset || rt.home.preset;
  const rules = Object.assign({ deuce: rt.home.deuce, sideChanges: config.defaults.sideChanges, endsEveryPoints: config.defaults.endsEveryPoints || 0 }, opts.rules || {});
  const teams = opts.teams || [{ name: config.teamNames[0] }, { name: config.teamNames[1] }];
  if (rt.match && rt.match.status === 'playing') rt.history.push(rt.match);
  rt.match = E.newMatch({ preset, rules, teams, firstServer: opts.firstServer, startEnds: opts.startEnds, presetName: opts.presetName });
  // timed points match (e.g. an Americano played to time): countdown on the TV, ends itself
  if (rt.match.rules.matchType === 'points' && rt.match.rules.pointsMode === 'timed') {
    const mins = rt.match.rules.timedMinutes || 12;
    rt.match.endsAt = Date.now() + mins * 60000;
    rt.display.timer = { label: 'Time left', total: mins * 60000, endsAt: rt.match.endsAt, paused: null, mode: 'corner' };
  }
  rt.history = []; rt.future = []; rt.parked = null; rt.home.step = 'mode';
  draft = null; activityAt = Date.now();
  newPlayCode();
  rt.display.flash = null; rt.display.screen = 'auto';
  addLog('match', `New match: ${rt.match.presetName} · ${E.DEUCE_MODES[rt.match.rules.deuce].label}`);
  changed();
}
// ---------------------------------------------------------------- session match list (Americano / Mexicano)
// The coach loads each court's matches at the start; the TV shows the next one ready, a press starts it.
// change-of-ends choices for a game mode, for the button menu on the TV
function endsOpts(presetId) {
  const p = E.PRESETS.find((x) => x.id === presetId) || {}, mt = p.rules && p.rules.matchType;
  if (mt === 'points') return [['0', 'Never'], ['6', 'Every 6 pts'], ['8', 'Every 8 pts']];
  if (mt === 'tiebreak') return [['odd', 'Every 6 pts'], ['never', 'Never']];
  return [['odd', 'Odd games'], ['set', 'Each set'], ['never', 'Never']];
}
function endsDefault(presetId) {
  const o = endsOpts(presetId), d = config.defaults;
  const v = o[0][0] === '0' ? String(d.endsEveryPoints || 0) : (d.sideChanges || 'odd');
  return o.some(([k]) => k === v) ? v : o[0][0];
}
function homeStartRules() {
  const h = rt.home; if (h.step !== 'ends' || h.ends == null) return {};
  return endsOpts(h.preset)[0][0] === '0' ? { endsEveryPoints: +h.ends } : { sideChanges: h.ends };
}
// ---------------------------------------------------------------- CCTV replay (UniFi Protect)
const protect = new Protect({});
function protectSync() { const r = config.replay; protect.set({ host: r.host, username: r.username, password: r.password }); }
setTimeout(protectSync, 0);
// Clips are got ready in the background after every point, so Replay starts straight away.
// One 30 s clip is fetched a few seconds after each point (once Protect has saved it), ending just after the point.
// Replay then plays its last 10/15/20/30 s. If there's no fresh clip, it's fetched there and then.
const READY_SECS = 30;
let ready = null;   // { at, gen, pending: Promise<Buffer>, buf }
let readyGen = 0;
function replayOn() { const r = config.replay; return r.enabled && r.camera && protect.ready(); }
function prepareReplay() {
  if (!replayOn() || config.replay.prefetch === false) return;
  const at = Date.now(), gen = ++readyGen, r = config.replay;
  const end = at + 1000, start = end - READY_SECS * 1000;
  const item = { at, gen, buf: null };
  item.pending = new Promise((ok) => setTimeout(ok, ((r.lagSeconds || 2) + 1.5) * 1000))
    .then(() => fetchClip(start, end))
    .then((buf) => { item.buf = buf; return buf; });
  item.pending.catch(() => { if (ready === item) ready = null; });
  ready = item;
}
async function fetchClip(start, end) {
  const r = config.replay, t0 = Date.now();
  let mp4;
  try { mp4 = await protect.clip(r.camera, start, end, r.quality); }
  catch (e) { await new Promise((ok) => setTimeout(ok, 1500)); mp4 = await protect.clip(r.camera, start, end, r.quality); }   // newest footage can take a moment to be saved
  lastFetch = { ms: Date.now() - t0, mb: +(mp4.length / 1048576).toFixed(1), codec: clipCodec(mp4) };
  return mp4;
}
let lastFetch = null;
function clipCodec(buf) {
  const has = (t) => buf.indexOf(t, 0, 'latin1') !== -1;
  return has('hvc1') || has('hev1') ? 'H.265' : has('avc1') || has('avc3') ? 'H.264' : 'unknown';
}
// → { buf, offset } where offset is where in the clip to start playing
async function replayClip(secs) {
  const r = config.replay;
  if (!r.enabled) throw new Error('CCTV replay is switched off (Settings → CCTV replay)');
  if (!r.camera) throw new Error('No camera chosen for this court yet (Settings → CCTV replay)');
  const len = Math.max(5, Math.min(READY_SECS, +secs || r.seconds || 20));
  const t0 = Date.now();
  if (ready && Date.now() - ready.at < 120000) {
    try {
      const buf = ready.buf || await ready.pending;
      addLog('replay', `Replay: last ${len} s of the last point (ready in ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      return { buf, offset: READY_SECS - len, ready: true };
    } catch { /* fall back to fetching now */ }
  }
  const end = Date.now() - (r.lagSeconds || 2) * 1000;
  const buf = await fetchClip(end - len * 1000, end);
  addLog('replay', `Replay: last ${len} s from ${r.cameraName || 'camera'} (fetched in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${lastFetch.mb} MB)`);
  return { buf, offset: 0, ready: false };
}
let tvClip = null;   // { id, buf } — the clip the TV is playing
function stopTvReplay(id) { if (rt.display.replay && (id === undefined || rt.display.replay.id === id)) { rt.display.replay = null; changed(); } }
async function replayOnTv(secs) {
  const len = Math.max(5, Math.min(READY_SECS, +secs || config.replay.seconds || 20));
  const ticket = Date.now();
  rt.display.replay = { loading: true, ticket, secs: len }; changed();   // "Replay coming up" on the TV straight away
  let got;
  try { got = await replayClip(len); }
  catch (e) { if (rt.display.replay && rt.display.replay.ticket === ticket) { rt.display.replay = null; changed(); } throw e; }
  if (!rt.display.replay || rt.display.replay.ticket !== ticket) return;   // stopped while loading
  const id = Date.now();
  tvClip = { id, buf: got.buf };
  rt.display.replay = { id, secs: len, offset: got.offset };
  setTimeout(() => stopTvReplay(id), (len + 8) * 1000);   // safety: never stays up longer than the clip
  changed();
}
function queueNext() { return rt.queue ? rt.queue.matches.find((x) => x.status === 'pending') : null; }
function startQueued(n) {
  const q = rt.queue; if (!q) return false;
  const m = n ? q.matches.find((x) => x.n === n) : queueNext();
  if (!m) return false;
  startMatch({ preset: 'custom', presetName: q.title + ' · ' + q.presetName, rules: q.rules, teams: m.teams, firstServer: m.firstServer });
  rt.match.queueN = m.n;
  q.matches.forEach((x) => { if (x.status === 'playing') x.status = 'pending'; });
  m.status = 'playing';
  addLog('match', `Match ${m.n}: ${m.teams[0].name} v ${m.teams[1].name}`);
  changed();
  return true;
}
function queueFinished(match) {
  const q = rt.queue; if (!q) return;
  const m = q.matches.find((x) => x.n === match.queueN); if (!m) return;
  const v = E.view(match);
  m.score = v.pointsMatch ? v.points.slice() : (v.sets.length ? v.sets[v.sets.length - 1].games.slice() : v.games.slice());
  m.winner = match.winner; m.status = 'done'; m.at = Date.now();
}

function goHome(source) {
  if (rt.match && rt.match.status === 'playing') {
    rt.parked = { match: rt.match, history: rt.history.slice(-300), at: Date.now() };
    addLog('match', 'Match reset to home screen' + (source ? ' (' + source + ')' : '') + ' — coach can resume it');
    const q = rt.match.queueN && rt.queue && rt.queue.matches.find((x) => x.n === rt.match.queueN);
    if (q && q.status === 'playing') q.status = 'pending';
  }
  rt.home.step = 'mode';
  rt.match = null; rt.history = []; rt.future = []; rt.display.flash = null; rt.display.screen = 'auto';
  changed();
}


// ---------------------------------------------------------------- linked courts (one coach panel controls both Pis)
// Each peer is { name, url, password }. With the other court's coach password stored here, this Pi can
// start matches there, show the event leaderboard there, and the coach panel can switch courts in place.
const peerTok = {};          // url -> session token on that Pi
const peerStatus = {};       // url -> { ok, error, at }
function peerRaw(i, method, pathq, body, headers = {}, timeout = 6000) {
  const peer = config.peers[i];
  if (!peer) return Promise.reject(new Error('no such court'));
  return new Promise((resolve, reject) => {
    const u = new URL(pathq, peer.url + '/');
    const lib = u.protocol === 'https:' ? https : http;
    const h = Object.assign({}, headers);
    if (peerTok[peer.url]) h['x-session'] = peerTok[peer.url];
    let data = null;
    if (body !== undefined && body !== null && !Buffer.isBuffer(body) && typeof body !== 'string') { data = JSON.stringify(body); h['content-type'] = 'application/json'; }
    else if (body !== undefined && body !== null) data = body;
    if (data) h['content-length'] = Buffer.byteLength(data);
    const rq = lib.request(u, { method, headers: h, timeout: timeout || undefined }, (res) => resolve(res));
    if (timeout) rq.on('timeout', () => rq.destroy(new Error('timed out')));
    rq.on('error', reject);
    if (data) rq.write(data);
    rq.end();
  });
}
function readAll(res) { return new Promise((ok) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => ok(Buffer.concat(c).toString())); res.on('error', () => ok('')); }); }
async function peerLogin(i) {
  const peer = config.peers[i];
  if (!peer || !peer.password) throw new Error('not linked (no password saved)');
  delete peerTok[peer.url];
  const res = await peerRaw(i, 'POST', '/api/login', { pin: peer.password });
  const sc = [].concat(res.headers['set-cookie'] || []).join(';');
  await readAll(res);
  const m = sc.match(/padel_session=([0-9a-f]+)/);
  if (res.statusCode !== 200 || !m) throw new Error(res.statusCode === 429 ? 'too many attempts' : 'wrong password');
  peerTok[peer.url] = m[1];
}
async function peerJson(i, method, pathq, body) {
  const peer = config.peers[i];
  let res = await peerRaw(i, method, pathq, body);
  if (res.statusCode === 401 && peer.password) { await readAll(res); await peerLogin(i); res = await peerRaw(i, method, pathq, body); }
  const txt = await readAll(res);
  let j = {}; try { j = JSON.parse(txt); } catch { }
  peerStatus[peer.url] = { ok: res.statusCode < 400, error: res.statusCode < 400 ? null : (j.error || 'HTTP ' + res.statusCode), at: Date.now() };
  if (res.statusCode >= 400) throw new Error(j.error || 'HTTP ' + res.statusCode);
  return j;
}
async function checkPeers() {
  for (let i = 0; i < config.peers.length; i++) {
    const peer = config.peers[i];
    if (!peer.password) { peerStatus[peer.url] = { ok: false, error: 'not linked', at: Date.now() }; continue; }
    try { await peerJson(i, 'GET', '/api/config'); } catch (e) { peerStatus[peer.url] = { ok: false, error: e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.message === 'timed out' ? 'offline' : e.message, at: Date.now() }; }
  }
  changed();
}
setTimeout(checkPeers, 1500); setInterval(checkPeers, 60000);

// ---------------------------------------------------------------- linking the venue's courts automatically
function myIps() { return Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address); }
async function autoLink() {
  if (config.autoLink === false) return;
  const mine = myIps(), me = os.hostname().toLowerCase();
  let dirty = false;
  for (const k of config.knownCourts || []) {
    if (!k || !k.host || k.host === me || mine.includes(k.ip) || String(k.name).toLowerCase() === String(config.courtName).toLowerCase()) continue;
    let ip = k.ip;
    try { const r = await require('dns').promises.lookup(k.host + '.local', { family: 4 }); if (r && r.address && !mine.includes(r.address)) ip = r.address; } catch { }
    if (ip !== k.ip) { k.ip = ip; dirty = true; }                   // remember where it is now
    const url = 'http://' + ip + ':8080';
    let peer = config.peers.find((p) => p.host === k.host) || config.peers.find((p) => p.url === url || p.url.includes('//' + k.host + '.local'));
    if (!peer) { config.peers.push({ name: k.name, url, password: config.adminPin, host: k.host, auto: true }); dirty = true; continue; }
    if (!peer.host) { peer.host = k.host; dirty = true; }
    if (peer.auto && peer.url !== url) { delete peerTok[peer.url]; peer.url = url; dirty = true; }
    if (!peer.password) { peer.password = config.adminPin; dirty = true; }
  }
  if (dirty) { saveConfig(); checkPeers(); }
}
setTimeout(autoLink, 3000); setInterval(autoLink, 5 * 60000);

// ---------------------------------------------------------------- buttons
const SLOT_LABELS = { end1: 'End 1', end2: 'End 2', teamA: 'Team A', teamB: 'Team B', undo: 'Undo' };
const lastPress = {};
function handleButton(slot, click, source) {
  const now = Date.now();
  const key = source + slot + click;
  if (lastPress[key] && now - lastPress[key] < 150) return { ok: false, why: 'debounced' };
  lastPress[key] = now;
  addLog('button', `${SLOT_LABELS[slot] || slot} · ${click}${source ? ' · ' + source : ''}`, { slot, click });
  // LONG HOLD (10 s) = coach-login QR code; works even when the buttons are locked
  if (click === 'longhold') { showCoachQr(); return { ok: true, did: 'coach QR' }; }
  if (rt.display.locked) { changed(); return { ok: false, why: 'buttons locked' }; }
  const m = rt.match;

  // any press while the coach QR is up just closes it
  if (rt.display.flash && rt.display.flash.type === 'coachQr') { rt.display.flash = null; changed(); return { ok: true, did: 'close coach QR' }; }
  if (click !== 'longhold') { stopAd(); homeSince = Date.now(); }

  // HOLD any button = reset to the home (mode-select) screen, from anywhere
  if (click === 'hold') {
    if (!m && rt.queue && !queueNext()) { rt.queue = null; addLog('match', 'Finished match list closed (button hold)'); changed(); return { ok: true, did: 'close list' }; }
    if (rt.display.message && rt.display.message.style === 'full') rt.display.message = null;
    goHome('button hold');
    return { ok: true, did: 'home' };
  }

  // ----- session list: the next match is ready; press starts it, double-press swaps who serves first -----
  if (!m && queueNext()) {
    const nx = queueNext();
    if (click === 'click') { startQueued(); return { ok: true, did: 'start match ' + nx.n }; }
    if (click === 'double') { nx.firstServer = nx.firstServer === 1 ? 0 : 1; changed(); return { ok: true, did: 'swap server' }; }
    return { ok: true, did: 'none' };
  }
  // ----- home screen menu: press scrolls, double-press selects -----
  if (!m) {
    const h = rt.home;
    if (click === 'click') {
      if (h.step === 'deuce') { const k = ['golden', 'star', 'advantage']; h.deuce = k[(k.indexOf(h.deuce) + 1) % k.length]; }
      else if (h.step === 'ends') { const k = endsOpts(h.preset).map(([v]) => v); h.ends = k[(k.indexOf(h.ends) + 1) % k.length]; }
      else { const i = E.PRESETS.findIndex((p) => p.id === h.preset); h.preset = E.PRESETS[(i + 1) % E.PRESETS.length].id; }
      changed(); return { ok: true, did: 'scroll' };
    }
    if (click === 'double') {
      if (h.step === 'mode' && config.askDeuceOnCourt) { h.step = 'deuce'; changed(); return { ok: true, did: 'select mode' }; }
      if (h.step !== 'ends' && config.askEndsOnCourt !== false) { h.step = 'ends'; h.ends = endsDefault(h.preset); changed(); return { ok: true, did: 'next step' }; }
      startMatch({ rules: homeStartRules() }); return { ok: true, did: 'start' };
    }
    return { ok: true, did: 'none' };
  }

  // ----- during / after a match: press = point, double-press = undo -----
  if (click === 'double' || slot === 'undo') { undo('button'); return { ok: true, did: 'undo' }; }
  if (m.status !== 'playing') return { ok: true, did: 'none' };
  let team = null;
  if (slot === 'end1') team = m.ends.end1;
  else if (slot === 'end2') team = 1 - m.ends.end1;
  else if (slot === 'teamA') team = 0;
  else if (slot === 'teamB') team = 1;
  if (team === null) return { ok: true, did: 'none' };
  if (rt.display.flash && rt.display.flash.type === 'set') rt.display.flash = null; // play has resumed
  point(team, SLOT_LABELS[slot]);
  return { ok: true, did: 'point', team };
}

let flic = null;
if (config.flicd.enabled) {
  flic = new FlicClient({ host: config.flicd.host, port: config.flicd.port }).start();
  flic.on('status', (s) => { flicStatus.connected = s.connected; flicStatus.error = s.error || null; flicStatus.known = s.buttons; changed(); });
  flic.on('buttonStatus', ({ addr, status }) => { (buttonInfo[addr] = buttonInfo[addr] || {}).status = status; changed(); });
  flic.on('battery', ({ addr, percent }) => { (buttonInfo[addr] = buttonInfo[addr] || {}).battery = percent; changed(); });
  flic.on('wizard', (w) => {
    flicStatus.pairing = Object.assign({ at: Date.now() }, w);
    if (w.state === 'done') addLog('button', 'New Flic button paired');
    if (w.state === 'failed') addLog('button', 'Pairing failed: ' + w.result);
    changed();
  });
  const detectors = {};
  flic.on('raw', ({ addr, down, queued, ageMs }) => {
    const info = (buttonInfo[addr] = buttonInfo[addr] || {});
    info.status = 'ready';
    if (queued && ageMs > 3000) { if (down) addLog('button', `Ignored old press from ${addr} (${Math.round(ageMs / 1000)}s ago, button was out of range)`); return changed(); }
    let d = detectors[addr];
    if (!d) d = detectors[addr] = new GestureDetector((click) => {
      info.lastClick = click; info.lastAt = Date.now();
      const b = config.buttons.find((x) => x.addr === addr);
      if (!b || !b.slot) { addLog('button', `Unassigned button ${addr} · ${click}`, { addr }); return changed(); }
      handleButton(b.slot, click, b.label || addr.slice(-5));
    }, config.timing);
    d.setTiming(config.timing);
    if (down) d.press(); else d.release();
  });
  flic.on('error', (e) => console.error('flic:', e.message));
}

// ---------------------------------------------------------------- live stream (SSE)
const clients = new Set();
let pushTimer = null;
function changed() {
  persist();
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const pub = 'data: ' + JSON.stringify(publicState(false)) + '\n\n', full = 'data: ' + JSON.stringify(publicState(true)) + '\n\n';
    for (const c of clients) c.write(c.full ? full : pub);
  }, 15);
}
function publicState(full) {
  return {
    play: { enabled: config.play.enabled, url: full ? playUrl() : null, code: full ? play.code : null, publicUrl: full ? config.play.publicUrl : null },
    serverTime: Date.now(), version: VERSION, activityAt,
    update: full ? Object.assign({ repo: config.updates.repo, auto: config.updates.auto, newer: !!(upd.latest && newer(upd.latest, VERSION)) }, upd) : null,
    court: config.courtName, venue: config.venueName, footer: config.footer, tagline: config.tagline,
    peers: config.peers.map((p) => ({ name: p.name, url: p.url, linked: !!p.password, auto: !!p.auto, status: peerStatus[p.url] || null })),
    autoLink: config.autoLink !== false,
    presets: E.PRESETS.map(({ id, name, sub, rules }) => ({ id, name, sub, rules })),
    deuceModes: E.DEUCE_MODES,
    home: rt.home,
    homeEnds: endsOpts(rt.home.preset),
    draft: draft && !(rt.match && rt.match.status === 'playing') ? draft : null,
    match: rt.match ? E.view(rt.match) : null,
    rulesText: rt.match ? E.describeRules(rt.match.rules) : null,
    canUndo: rt.history.length > 0, canRedo: rt.future.length > 0,
    display: rt.display,
    tvScreen: full ? (rt.tvScreen || null) : null,
    replayTvStatus: full ? (rt.replayTvStatus || null) : null,
    lastResult: rt.lastResult,
    buttons: config.buttons.map((b) => Object.assign({}, b, buttonInfo[b.addr] || {})),
    unassigned: Object.keys(buttonInfo).concat(flicStatus.known).filter((a, i, arr) => arr.indexOf(a) === i && !config.buttons.some((b) => b.addr === a)),
    flic: { enabled: config.flicd.enabled, connected: flicStatus.connected, error: flicStatus.error, pairing: flicStatus.pairing },
    ads: full ? config.ads : { enabled: config.ads.enabled },
    sounds: full ? config.sounds : null,
    replay: full ? { enabled: config.replay.enabled, host: config.replay.host, username: config.replay.username, hasPassword: !!config.replay.password, prefetch: config.replay.prefetch !== false, lastFetch, camera: config.replay.camera, cameraName: config.replay.cameraName, seconds: config.replay.seconds, quality: config.replay.quality } : { enabled: config.replay.enabled && !!config.replay.camera },
    settings: { overlays: config.overlays, timing: config.timing, askDeuceOnCourt: config.askDeuceOnCourt, askEndsOnCourt: config.askEndsOnCourt !== false, defaults: config.defaults, teamNames: config.teamNames, tv: config.tv },
    sideModes: E.SIDE_MODES,
    queue: rt.queue,
    parked: rt.parked ? { at: rt.parked.at, teams: rt.parked.match.teams, view: E.view(rt.parked.match) } : null,
    log: log.slice(0, 40),
  };
}
// keep-alive + timer/flash expiry ticks
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 20000);
setInterval(() => {
  const f = rt.display.flash;
  if (f && f.until && f.until < Date.now()) {
    if (f.type === 'match') { addLog('match', 'Match won screen timed out — back to home screen'); goHome(); return; }
    // after the set-won card, still show the change-of-ends notice if one is due
    rt.display.flash = null; // the 'Set won' card already says 'Change ends' when due
    changed();
  }
  const msg = rt.display.message;
  if (msg && msg.until && msg.until < Date.now()) { rt.display.message = null; changed(); }
  if (rt.display.ad && rt.display.ad.until < Date.now()) { rt.display.ad = null; changed(); }
  if (rt.display.call && rt.display.call.until < Date.now()) { rt.display.call = null; changed(); }
  // a match left behind by the last booking (no points for a while) goes back to the home screen
  const idleMin = config.overlays.idleResetMinutes || 0;
  if (idleMin > 0 && rt.match && rt.match.status === 'playing' && !rt.match.endsAt && Date.now() - activityAt > idleMin * 60000) {
    addLog('match', `No points for ${idleMin} minutes - back to the home screen (coach can resume)`);
    goHome('idle'); return;
  }
  if (adPending && Date.now() >= adPending.at && !rt.display.ad) { if (adsOn() && !(rt.display.message && rt.display.message.style === 'full')) showAd(); else adPending = null; }
  // adverts on the home screen every N minutes while the court is free
  const hm = ((config.ads || {}).when || {}).homeMinutes || 0;
  const onHome = !rt.match && !draft && !rt.queue && rt.display.screen === 'auto' && !rt.display.message;
  if (!onHome) homeSince = Date.now();
  else if (hm > 0 && adsOn() && !rt.display.ad && Date.now() - homeSince > hm * 60000) { homeSince = Date.now(); showAd(); }
  const m = rt.match;
  if (m && m.status === 'playing' && m.endsAt && Date.now() > m.endsAt) {
    const [a, b] = m.points;
    commit(E.override(m, { op: 'endMatch', team: a === b ? null : (a > b ? 0 : 1) }), `Time up: ${a}–${b}`);
  }
}, 500);

// ---------------------------------------------------------------- auth
const SESS_FILE = path.join(DATA, 'sessions.json');
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(SESS_FILE, 'utf8')); } catch { }
const fails = {};
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach((c) => { const i = c.indexOf('='); if (i > 0) o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); }); return o; }
function authed(req) {
  const t = cookies(req).padel_session || req.headers['x-session'];
  const s = t && sessions[t];
  return !!(s && s.exp > Date.now());
}
// Requests that come through a tunnel or proxy (e.g. Cloudflare Tunnel) arrive from 127.0.0.1 but are from the internet:
// they are never treated as "on this Pi", and their real address is used for rate limits.
function viaProxy(req) { return !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['cf-ray'] || req.headers['x-real-ip']); }
function socketIp(req) { return (req.socket.remoteAddress || '').replace('::ffff:', ''); }
function clientIp(req) {
  const ip = socketIp(req);
  if ((ip === '127.0.0.1' || ip === '::1') && viaProxy(req)) return String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]).trim() || 'proxy';
  return ip;
}
function isLocal(req) { const ip = socketIp(req); return (ip === '127.0.0.1' || ip === '::1') && !viaProxy(req); }

// ---------------------------------------------------------------- http helpers
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4' };
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, Object.assign({ 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
  res.end(isObj ? JSON.stringify(body) : body);
}
function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const b = await readBody(req); try { return JSON.parse(b.toString() || '{}'); } catch { return {}; } }

// ---------------------------------------------------------------- commands
function command(c) {
  const d = rt.display;
  switch (c.type) {
    case 'point': point(c.team === 1 ? 1 : 0, 'coach'); break;
    case 'undo': undo('coach'); break;
    case 'redo': redo(); break;
    case 'newMatch': startMatch(c); break;
    case 'linkTest': checkPeers(); break;
    case 'home': goHome('coach'); break;
    case 'queueLoad': {
      const clean = (x) => String(x || '').trim().slice(0, 24);
      const list = (c.matches || []).filter((m) => m && m.teams && m.teams.length === 2).slice(0, 60);
      if (!list.length) { rt.queue = null; changed(); break; }
      rt.queue = {
        title: clean(c.title) || 'Americano', presetName: String(c.presetName || 'Points match').slice(0, 40),
        rules: Object.assign({ sideChanges: false }, c.rules || {}), loadedAt: Date.now(),
        matches: list.map((m, i) => ({ n: i + 1, teams: m.teams.map((t) => ({ name: clean(t.name) || 'Team', players: (t.players || []).slice(0, 2).map(clean) })), firstServer: m.firstServer === 1 ? 1 : 0, status: 'pending', score: null, winner: null })),
      };
      addLog('match', `Match list loaded: ${rt.queue.matches.length} matches (${rt.queue.presetName})`);
      if (rt.match && rt.match.status !== 'playing') { rt.match = null; rt.display.flash = null; }
      changed(); break;
    }
    case 'queueStart': if (rt.match && rt.match.status === 'playing' && !c.force) return { error: 'A match is being played on this court' }; if (!startQueued(c.n)) return { error: 'No match to start' }; break;
    case 'queueServe': { const m = rt.queue && rt.queue.matches.find((x) => x.n === c.n); if (m) { m.firstServer = m.firstServer === 1 ? 0 : 1; changed(); } break; }
    case 'queueSkip': { const m = rt.queue && rt.queue.matches.find((x) => x.n === c.n); if (m && m.status === 'pending') { m.status = 'skipped'; changed(); } else if (m && m.status === 'skipped') { m.status = 'pending'; changed(); } break; }
    case 'queueScore': {
      const m = rt.queue && rt.queue.matches.find((x) => x.n === c.n); if (!m) return { error: 'Match not found' };
      const sc = [Math.max(0, +c.score[0] || 0), Math.max(0, +c.score[1] || 0)];
      m.score = sc; m.winner = sc[0] === sc[1] ? null : (sc[0] > sc[1] ? 0 : 1); m.status = 'done'; m.at = Date.now();
      if (rt.match && rt.match.queueN === m.n && rt.match.status === 'playing') { rt.match = null; rt.display.flash = null; }
      changed(); break;
    }
    case 'queueClear': rt.queue = null; addLog('match', 'Match list cleared'); changed(); break;
    case 'resumeParked': if (!resumeParked()) return { error: 'nothing to resume' }; break;
    case 'homeSelect':
      if (c.preset && E.PRESETS.some((p) => p.id === c.preset)) rt.home.preset = c.preset;
      if (c.step === 'mode' || c.step === 'deuce') rt.home.step = c.step;
      if (c.deuce && E.DEUCE_MODES[c.deuce]) rt.home.deuce = c.deuce;
      changed(); break;
    case 'override':
      if (!rt.match) return { error: 'no match' };
      commit(E.override(rt.match, c), 'Coach override: ' + c.op);
      if (c.op === 'swapEnds') { d.flash = { type: 'changeEnds', until: Date.now() + config.overlays.changeEndsSeconds * 1000 }; changed(); }
      break;
    case 'button': return handleButton(c.slot, c.click || 'click', 'admin test');
    case 'coachQr': showCoachQr(); break;
    case 'adShow': if (!showAd(c.id)) return { error: 'No advert to show' }; break;
    case 'adStop': stopAd(); break;
    case 'soundTest': {
      if (!SOUND_EVENTS.includes(c.event)) return { error: 'Unknown sound' };
      const v = Math.max(1, Math.min(4, +c.variant || 1));
      rt.display.sounds = { list: [{ k: c.event, v, at: Date.now() }], volume: config.sounds.volume == null ? 70 : config.sounds.volume, id: crypto.randomBytes(4).toString('hex') };
      changed(); break;
    }
    case 'sounds': {
      const v = c.sounds || {};
      for (const k of SOUND_EVENTS) if (v[k] !== undefined) config.sounds[k] = Math.max(0, Math.min(4, Math.round(+v[k] || 0)));
      if (v.volume !== undefined) config.sounds.volume = Math.max(0, Math.min(200, Math.round(+v.volume || 0)));
      saveConfig(); changed(); break;
    }
    case 'reloadTv': d.reloadAt = Date.now(); addLog('display', 'TV screen reloaded'); changed(); break;
    case 'call': {
      // a referee's call: shown on the TV for a few seconds, changes nothing else
      const text = String(c.text || '').trim().slice(0, 30);
      if (!text) return { error: 'No call' };
      d.call = { text, tone: ['good', 'bad', 'info'].includes(c.tone) ? c.tone : 'info', at: Date.now(), until: Date.now() + (config.overlays.callSeconds || 2.5) * 1000 };
      playSounds([['call', 0]]);
      addLog('display', 'Ref call: ' + text); changed(); break;
    }
    case 'updateCheck': return checkUpdate().then((u) => (u.error ? { error: u.error } : { ok: true, latest: u.latest, current: VERSION, newer: newer(u.latest, VERSION) }));
    case 'updateInstall': return installOnlineUpdate('coach').then((v) => ({ ok: true, version: v })).catch((e) => ({ error: e.message }));
    case 'replaySettings': {
      const r = config.replay, v = c.value || {};
      if (typeof v.enabled === 'boolean') r.enabled = v.enabled;
      if (typeof v.host === 'string') r.host = v.host.trim().slice(0, 120);
      if (typeof v.username === 'string') r.username = v.username.trim().slice(0, 80);
      if (typeof v.password === 'string' && v.password) r.password = v.password.slice(0, 120);
      if (typeof v.camera === 'string') { r.camera = v.camera.slice(0, 60); r.cameraName = String(v.cameraName || '').slice(0, 60); }
      if (v.seconds !== undefined) r.seconds = Math.max(5, Math.min(60, Math.round(+v.seconds || 20)));
      if (v.quality !== undefined && [0, 1, 2].includes(+v.quality)) r.quality = +v.quality;
      if (typeof v.prefetch === 'boolean') r.prefetch = v.prefetch;
      protectSync(); saveConfig(); changed(); break;
    }
    case 'replayTv': return replayOnTv(c.secs).then(() => ({ ok: true })).catch((e) => ({ error: e.message }));
    case 'replayTvStop': stopTvReplay(); break;
    case 'replayCameras': return protect.cameras().then((cams) => ({ ok: true, cameras: cams })).catch((e) => ({ error: e.message }));
    case 'updateSettings':
      if (typeof c.repo === 'string') config.updates.repo = c.repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '').slice(0, 100);
      if (typeof c.auto === 'boolean') config.updates.auto = c.auto;
      saveConfig(); changed(); break;
    case 'adAdd': {
      if (typeof c.url !== 'string' || !c.url.startsWith('/uploads/')) return { error: 'Upload the file first' };
      config.ads.items.push({ id: crypto.randomBytes(4).toString('hex'), url: c.url, type: c.kind === 'video' ? 'video' : 'image', name: String(c.name || '').slice(0, 60), on: true });
      saveConfig(); changed(); break;
    }
    case 'adEdit': {
      const it = config.ads.items.find((x) => x.id === c.id); if (!it) return { error: 'Advert not found' };
      if (typeof c.on === 'boolean') it.on = c.on;
      if (c.seconds !== undefined) it.seconds = Math.max(3, Math.min(300, +c.seconds || 0)) || undefined;
      if (c.move) { const i = config.ads.items.indexOf(it), j = i + (c.move < 0 ? -1 : 1); if (j >= 0 && j < config.ads.items.length) { config.ads.items.splice(i, 1); config.ads.items.splice(j, 0, it); } }
      saveConfig(); changed(); break;
    }
    case 'adDelete': {
      const it = config.ads.items.find((x) => x.id === c.id); if (!it) break;
      config.ads.items = config.ads.items.filter((x) => x !== it);
      if (!config.ads.items.some((x) => x.url === it.url)) fs.rm(path.join(DATA, 'uploads', path.basename(it.url)), () => {});
      if (rt.display.ad && rt.display.ad.id === it.id) rt.display.ad = null;
      saveConfig(); changed(); break;
    }
    case 'adSettings': {
      const a = config.ads, v = c.ads || {};
      if (typeof v.enabled === 'boolean') { a.enabled = v.enabled; if (!v.enabled) stopAd(); }
      if (v.when) for (const k of ['game', 'changeEnds', 'set', 'match']) if (typeof v.when[k] === 'boolean') a.when[k] = v.when[k];
      if (v.when && v.when.homeMinutes !== undefined) a.when.homeMinutes = Math.max(0, Math.min(240, +v.when.homeMinutes || 0));
      if (v.imageSeconds !== undefined) a.imageSeconds = Math.max(3, Math.min(300, +v.imageSeconds || 10));
      if (v.maxVideoSeconds !== undefined) a.maxVideoSeconds = Math.max(5, Math.min(600, +v.maxVideoSeconds || 60));
      if (typeof v.sound === 'boolean') a.sound = v.sound;
      saveConfig(); changed(); break;
    }
    case 'message':
      d.message = { title: String(c.title || '').slice(0, 80), body: String(c.body || '').slice(0, 400), style: c.style === 'banner' ? 'banner' : 'full', image: c.image || null, until: c.seconds ? Date.now() + c.seconds * 1000 : 0, dismissible: !!c.dismissible };
      addLog('display', 'Message: ' + (d.message.title || d.message.body || 'image')); changed(); break;
    case 'clearMessage': d.message = null; changed(); break;
    case 'timer': {
      const secs = Math.max(1, Math.min(6 * 3600, +c.seconds || 60));
      d.timer = { label: String(c.label || '').slice(0, 40), total: secs * 1000, endsAt: Date.now() + secs * 1000, paused: null, mode: c.mode === 'full' ? 'full' : 'corner' };
      addLog('display', `Timer ${Math.round(secs / 60)} min`); changed(); break;
    }
    case 'timerPause': if (d.timer && !d.timer.paused) { d.timer.paused = Math.max(0, d.timer.endsAt - Date.now()); changed(); } break;
    case 'timerResume': if (d.timer && d.timer.paused !== null) { d.timer.endsAt = Date.now() + d.timer.paused; d.timer.paused = null; changed(); } break;
    case 'timerMode': if (d.timer) { d.timer.mode = d.timer.mode === 'full' ? 'corner' : 'full'; changed(); } break;
    case 'timerClear': d.timer = null; changed(); break;
    case 'screen': d.screen = ['auto', 'score', 'home', 'logo', 'off'].includes(c.value) ? c.value : 'auto'; changed(); break;
    case 'lock': d.locked = !!c.value; addLog('display', d.locked ? 'Buttons locked' : 'Buttons unlocked'); changed(); break;
    case 'dismiss': d.flash = null; changed(); break;
    case 'flash': d.flash = { type: c.kind || 'changeEnds', team: c.team, score: c.score, until: Date.now() + 8000 }; changed(); break;
    case 'assignButton': {
      const addr = String(c.addr || '').toLowerCase();
      if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(addr)) return { error: 'bad address' };
      const ex = config.buttons.find((b) => b.addr === addr);
      if (ex) Object.assign(ex, { slot: c.slot, label: c.label || ex.label });
      else config.buttons.push({ addr, slot: c.slot, label: c.label || '' });
      saveConfig(); changed(); break;
    }
    case 'removeButton': config.buttons = config.buttons.filter((b) => b.addr !== c.addr); if (c.forget && flic) flic.forget(c.addr); saveConfig(); changed(); break;
    case 'pair': if (!flic || !flicStatus.connected) return { error: 'flicd is not running' }; flicStatus.pairing = { state: 'scanning', at: Date.now() }; flic.pair(); changed(); break;
    case 'cancelPair': if (flic) flic.cancelPair(); flicStatus.pairing = null; changed(); break;
    case 'settings': {
      const v = c.value || {};
      if (v.courtName) config.courtName = String(v.courtName).slice(0, 30);
      if (v.venueName) config.venueName = String(v.venueName).slice(0, 40);
      if (typeof v.footer === 'string') config.footer = v.footer.slice(0, 80);
      if (typeof v.tagline === 'string') config.tagline = v.tagline.slice(0, 40);
      if (v.play) {
        if (typeof v.play.enabled === 'boolean') config.play.enabled = v.play.enabled;
        if (typeof v.play.publicUrl === 'string') config.play.publicUrl = v.play.publicUrl.trim().slice(0, 200);
      }
      if (typeof v.adminPin === 'string' && v.adminPin.length >= 4 && v.adminPin.length <= 64) {
        for (const pe of config.peers) if (pe.auto && pe.password === config.adminPin) pe.password = v.adminPin;   // courts that share the password keep it in step
        config.adminPin = v.adminPin; sessions = {};
      }
      if (typeof v.autoLink === 'boolean') { config.autoLink = v.autoLink; if (v.autoLink) setTimeout(autoLink, 50); }
      if (Array.isArray(v.peers)) {
        config.peers = v.peers.filter((p) => p && p.url).map((p) => {
          const url = String(p.url).trim().replace(/\/$/, '');
          const old = config.peers.find((x) => x.url === url) || {};
          return { name: String(p.name || 'Court').slice(0, 30), url, password: typeof p.password === 'string' && p.password ? p.password.slice(0, 64) : old.password || '', host: old.host, auto: old.auto && url === old.url };
        });
        setTimeout(checkPeers, 50);
      }
      if (v.overlays) for (const k of ['setWonSeconds', 'matchWonSeconds', 'changeEndsSeconds']) { const n = +v.overlays[k]; if (n >= 2 && n <= (k === 'matchWonSeconds' ? 7200 : 60)) config.overlays[k] = n; }
      if (v.overlays && v.overlays.idleResetMinutes !== undefined) { const n = +v.overlays.idleResetMinutes; if (n >= 0 && n <= 240) config.overlays.idleResetMinutes = n; }
      if (v.timing) {
        const dm = +v.timing.doubleMs, hm = +v.timing.holdMs;
        if (dm >= 200 && dm <= 1500) config.timing.doubleMs = dm;
        if (hm >= 500 && hm <= 5000) config.timing.holdMs = hm;
        const lm = +v.timing.longHoldMs; if (lm >= 3000 && lm <= 30000) config.timing.longHoldMs = lm;
      }
      if (typeof v.askDeuceOnCourt === 'boolean') config.askDeuceOnCourt = v.askDeuceOnCourt;
      if (typeof v.askEndsOnCourt === 'boolean') config.askEndsOnCourt = v.askEndsOnCourt;
      if (v.defaults) config.defaults = Object.assign(config.defaults, v.defaults);
      if (v.defaults && !['odd', 'set', 'never'].includes(config.defaults.sideChanges)) config.defaults.sideChanges = config.defaults.sideChanges === false ? 'never' : 'odd';
      if (v.defaults) config.defaults.endsEveryPoints = Math.max(0, Math.min(100, +config.defaults.endsEveryPoints || 0));
      if (v.tv) { if (typeof v.tv.followEnds === 'boolean') config.tv.followEnds = v.tv.followEnds; if (v.tv.end1Side === 'left' || v.tv.end1Side === 'right') config.tv.end1Side = v.tv.end1Side; }
      if (Array.isArray(v.teamNames)) config.teamNames = v.teamNames.slice(0, 2).map((x) => String(x).slice(0, 24));
      saveConfig(); changed(); break;
    }
    default: return { error: 'unknown command' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- routes
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/') { res.writeHead(302, { Location: isLocal(req) ? '/display' : '/admin' }); return res.end(); }
    if (p === '/display' || p === '/display/') return serveFile(res, path.join(PUBLIC, 'display.html'));

    // ---- linked court proxy: /peer/<n>/... is forwarded to the other Pi with its stored login ----
    const pm = p.match(/^\/peer\/(\d+)(\/.*)$/);
    if (pm) {
      if (!authed(req)) return send(res, 401, { error: 'login required' });
      const i = +pm[1], rest = pm[2], peer = config.peers[i];
      if (!peer) return send(res, 404, { error: 'no such court' });
      if (rest === '/display' || rest === '/display/') return serveFile(res, path.join(PUBLIC, 'display.html'));
      if (!rest.startsWith('/api/') && !rest.startsWith('/uploads/')) { res.writeHead(302, { Location: rest }); return res.end(); }
      if (rest.startsWith('/api/login') || rest.startsWith('/api/logout')) return send(res, 403, { error: 'not allowed' });
      const isStream = rest === '/api/stream';
      const big = /^\/api\/(upload|update|replay)/.test(rest);   // videos and software updates are large
      const body = req.method === 'GET' ? null : await readBody(req, big ? 600 * 1024 * 1024 : 12 * 1024 * 1024);
      const hdr = req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {};
      try {
        let r = await peerRaw(i, req.method, rest + url.search, body, hdr, isStream || big ? 0 : rest === "/api/cmd" ? 70000 : 8000);
        if (r.statusCode === 401 && peer.password) { await readAll(r); await peerLogin(i); r = await peerRaw(i, req.method, rest + url.search, body, hdr, isStream || big ? 0 : rest === "/api/cmd" ? 70000 : 8000); }
        res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        r.pipe(res);
        req.on('close', () => r.destroy());
      } catch (e) { send(res, 502, { error: `${peer.name} is not reachable (${e.message})` }); }
      return;
    }
    if (p === '/admin' || p === '/admin/') return serveFile(res, path.join(PUBLIC, 'admin.html'));
    if (p === '/engine.js') return serveFile(res, path.join(ROOT, 'lib', 'engine.js'));
    if (p.startsWith('/uploads/')) {
      const f = path.join(DATA, 'uploads', path.basename(p));
      let st; try { st = fs.statSync(f); } catch { return send(res, 404, 'Not found'); }
      const type = MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        const start = m[1] ? +m[1] : Math.max(0, st.size - +m[2]); const end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
        if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'max-age=86400' });
        return fs.createReadStream(f, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'max-age=86400' });
      return fs.createReadStream(f).pipe(res);
    }

    if (p === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*', 'X-Accel-Buffering': 'no' });
      res.full = isLocal(req) || authed(req);
      res.write('retry: 2000\n\ndata: ' + JSON.stringify(publicState(res.full)) + '\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (p === '/api/state') return send(res, 200, publicState(isLocal(req) || authed(req)), { 'Access-Control-Allow-Origin': '*' });

    // ---- players' QR set-up page ----
    if (p === '/play' || p === '/play/') return serveFile(res, path.join(PUBLIC, 'play.html'));
    if (p === '/api/play/info') {
      return send(res, 200, {
        enabled: config.play.enabled, codeOk: playCodeOk(url.searchParams.get('c')),
        court: config.courtName, venue: config.venueName,
        busy: !!(rt.match && rt.match.status === 'playing'),
        presets: E.PRESETS.map(({ id, name, sub }) => ({ id, name, sub })), deuceModes: E.DEUCE_MODES,
        defaults: { preset: rt.home.preset, deuce: rt.home.deuce, teamNames: config.teamNames },
      });
    }
    if (p === '/api/play/draft' && req.method === 'POST') {
      const b = await readJson(req);
      if (!config.play.enabled || !(playCodeOk(b.code) || remoteOk(b.token)) || rt.display.locked || (rt.match && rt.match.status === 'playing')) return send(res, 200, { ok: false });
      if (b.clear) { draft = null; changed(); return send(res, 200, { ok: true }); }
      const clean = (x, n) => String(x || '').trim().slice(0, n);
      const preset = E.PRESETS.some((x) => x.id === b.preset) ? b.preset : rt.home.preset;
      const deuce = E.DEUCE_MODES[b.deuce] ? b.deuce : rt.home.deuce;
      draft = { preset, deuce, first: b.first === 1 ? 1 : 0, at: Date.now(),
        teams: [0, 1].map((i) => { const t = (b.teams || [])[i] || {}; return { name: clean(t.name, 20), players: [clean((t.players || [])[0], 20), clean((t.players || [])[1], 20)] }; }) };
      rt.home.preset = preset; rt.home.deuce = deuce; rt.home.step = 'mode';
      if (rt.match && rt.match.status !== 'playing') { rt.match = null; rt.display.flash = null; } // clear a finished match off the TV
      changed();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/play/remote' && req.method === 'POST') {
      const ip = clientIp(req); const f = fails['play' + ip] || { n: 0, t: 0 };
      if (f.n >= 10 && Date.now() - f.t < 10 * 60000) return send(res, 429, { error: 'Too many attempts — try again in 10 minutes' });
      const b = await readJson(req);
      if (!config.play.enabled) return send(res, 403, { error: 'Phones are switched off on this court' });
      if (remoteOk(b.token)) return send(res, 200, { ok: true, token: b.token });
      if (!playCodeOk(b.code)) { fails['play' + ip] = { n: f.n + 1, t: Date.now() }; return send(res, 403, { error: 'This QR code has expired — scan the code on the TV again' }); }
      return send(res, 200, { ok: true, token: newRemote() });
    }
    // Phone remote: exactly the same as pressing a court button (End 1 / End 2)
    if (p === '/api/play/button' && req.method === 'POST') {
      const b = await readJson(req);
      if (!config.play.enabled || !remoteOk(b.token)) return send(res, 403, { error: 'Scan the QR code on the TV again to use this phone as a remote' });
      const slot = b.slot === 'end2' ? 'end2' : 'end1';
      const click = ({ click: 'click', double: 'double', hold: 'hold' })[b.click] || 'click';
      const r = handleButton(slot, click, 'phone');
      return send(res, 200, Object.assign({ ok: true }, r || {}));
    }
    if (p === '/api/play/start' && req.method === 'POST') {
      const ip = clientIp(req); const f = fails['play' + ip] || { n: 0, t: 0 };
      if (f.n >= 10 && Date.now() - f.t < 10 * 60000) return send(res, 429, { error: 'Too many attempts — try again in 10 minutes' });
      const b = await readJson(req);
      if (!config.play.enabled) return send(res, 403, { error: 'Match set-up from phones is switched off on this court' });
      if (!playCodeOk(b.code) && !remoteOk(b.token)) { fails['play' + ip] = { n: f.n + 1, t: Date.now() }; return send(res, 403, { error: 'This QR code has expired — scan the code on the TV again' }); }
      if (rt.display.locked) return send(res, 409, { error: 'The coach has locked this court' });
      if (rt.match && rt.match.status === 'playing') return send(res, 409, { error: 'A match is already being played on this court. Hold any court button to finish it first.' });
      const clean = (x, n) => String(x || '').trim().slice(0, n);
      const teams = [0, 1].map((i) => { const t = (b.teams || [])[i] || {}; return { name: clean(t.name, 20) || config.teamNames[i], players: [clean((t.players || [])[0], 20), clean((t.players || [])[1], 20)] }; });
      const preset = E.PRESETS.some((x) => x.id === b.preset) ? b.preset : rt.home.preset;
      const deuce = E.DEUCE_MODES[b.deuce] ? b.deuce : rt.home.deuce;
      rt.home.preset = preset; rt.home.deuce = deuce;
      const sideRules = {};
      if (['odd', 'set', 'never'].includes(b.sides)) sideRules.sideChanges = b.sides;
      if (b.endsPts !== undefined) sideRules.endsEveryPoints = Math.max(0, Math.min(100, +b.endsPts || 0));
      startMatch({ preset, rules: Object.assign({ deuce }, sideRules), teams, firstServer: b.firstServer === 1 ? 1 : 0 });
      addLog('match', `Match set up by players via QR (${teams[0].name} v ${teams[1].name})`);
      return send(res, 200, { ok: true, token: remoteOk(b.token) ? b.token : newRemote() });
    }
    // the TV screen checks in, so the coach panel can tell whether it's connected and up to date
    if (p === '/api/display/hello' && req.method === 'POST') {
      const b = await readJson(req);
      if (isLocal(req)) { const was = rt.tvScreen && rt.tvScreen.version; rt.tvScreen = { version: String(b.version || '').slice(0, 20), at: Date.now(), plays: b.plays && typeof b.plays === 'object' ? { h264: !!b.plays.h264, h265: !!b.plays.h265 } : null }; if (was !== rt.tvScreen.version) changed(); }
      return send(res, 200, { ok: true });
    }
    // the TV's replay clip: for the TV itself or a logged-in coach
    const rpm = p.match(/^\/api\/replay\/tv\/(\d+)\.mp4$/);
    if (rpm) {
      if (!isLocal(req) && !authed(req)) return send(res, 401, { error: 'login required' });
      if (!tvClip || String(tvClip.id) !== rpm[1]) return send(res, 404, { error: 'replay gone' });
      const buf = tvClip.buf, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        const a = m[1] ? +m[1] : buf.length - +m[2], b = m[1] && m[2] ? Math.min(+m[2], buf.length - 1) : buf.length - 1;
        res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${a}-${b}/${buf.length}`, 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes' });
        return res.end(buf.subarray(a, b + 1));
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': buf.length, 'Accept-Ranges': 'bytes' }); return res.end(buf);
    }
    if (p === '/api/replay/tvstatus' && req.method === 'POST') {
      const b = await readJson(req);
      if (isLocal(req)) { rt.replayTvStatus = { id: +b.id || 0, ok: !!b.ok, msg: String(b.msg || '').slice(0, 160), at: Date.now() }; changed(); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/replay/done' && req.method === 'POST') {
      const b = await readJson(req);
      if (isLocal(req) || authed(req)) stopTvReplay(+b.id);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/ad/done' && req.method === 'POST') {
      const b = await readJson(req);
      if (rt.display.ad && rt.display.ad.started === b.started) { rt.display.ad = null; changed(); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/session') return send(res, 200, { authed: authed(req), local: isLocal(req) });

    if (p === '/api/login' && req.method === 'POST') {
      const ip = clientIp(req); const f = fails[ip] || { n: 0, t: 0 };
      if (f.n >= 5 && Date.now() - f.t < 5 * 60000) return send(res, 429, { error: 'Too many attempts — wait 5 minutes' });
      const { pin } = await readJson(req);
      const h = (x) => crypto.createHash('sha256').update(String(x)).digest();
      const ok = typeof pin === 'string' && crypto.timingSafeEqual(h(pin), h(config.adminPin));
      if (!ok) { fails[ip] = { n: (f.n || 0) + 1, t: Date.now() }; return send(res, 401, { error: 'Wrong password' }); }
      delete fails[ip];
      const tok = crypto.randomBytes(24).toString('hex');
      sessions[tok] = { exp: Date.now() + 30 * 86400000, ip };
      for (const k of Object.keys(sessions)) if (sessions[k].exp < Date.now()) delete sessions[k];
      atomicWrite(SESS_FILE, JSON.stringify(sessions));
      addLog('admin', 'Coach logged in from ' + ip);
      if (rt.display.flash && rt.display.flash.type === 'coachQr') { rt.display.flash = null; changed(); }
      return send(res, 200, { ok: true }, { 'Set-Cookie': `padel_session=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}` });
    }
    if (p === '/api/logout') {
      const t = cookies(req).padel_session; if (t) { delete sessions[t]; atomicWrite(SESS_FILE, JSON.stringify(sessions)); }
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'padel_session=; Path=/; Max-Age=0' });
    }

    // Button hook for Flic Hub / Flic app "Internet Request" / anything else:
    //   GET /api/button?slot=end1&click=click&key=XXXX     (click | double | hold)
    if (p === '/api/button') {
      const key = url.searchParams.get('key');
      if (!isLocal(req) && key !== config.buttonKey && !authed(req)) return send(res, 403, { error: 'bad key' });
      const slot = url.searchParams.get('slot') || url.searchParams.get('btn');
      const click = ({ single: 'click', click: 'click', double: 'double', hold: 'hold', longhold: 'longhold' })[url.searchParams.get('click') || 'click'] || 'click';
      if (!SLOT_LABELS[slot]) return send(res, 400, { error: 'slot must be end1, end2, teamA, teamB or undo' });
      return send(res, 200, handleButton(slot, click, url.searchParams.get('src') || 'http'));
    }

    // ---- everything below needs a coach login ----
    if (p.startsWith('/api/') && !authed(req)) return send(res, 401, { error: 'login required' });

    if (p === '/api/cmd' && req.method === 'POST') {
      try { return send(res, 200, (await command(await readJson(req))) || { ok: true }); }
      catch (e) { return send(res, 200, { error: e.message }); }
    }
    if (p === '/api/replay') {
      try { const c = await replayClip(url.searchParams.get('secs')); return send(res, 200, c.buf, { 'Content-Type': 'video/mp4', 'Content-Length': c.buf.length, 'X-Replay-Offset': String(c.offset) }); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }
    if (p === '/api/config') return send(res, 200, { buttonKey: config.buttonKey, addresses: lanAddresses(), port: config.port });
    if (p === '/api/results') {
      let lines = [];
      try { lines = fs.readFileSync(path.join(DATA, 'results.jsonl'), 'utf8').trim().split('\n').filter(Boolean).slice(-30).reverse().map((l) => JSON.parse(l)); } catch { }
      return send(res, 200, lines);
    }
    // Software update: the coach uploads a new scoreboard zip in Settings. Settings, results and
    // button set-up (data/) are kept. The service restarts itself afterwards.
    if (p === '/api/update' && req.method === 'POST') {
      const body = await readBody(req, 200 * 1024 * 1024);
      try { const v = await applyUpdateZip(body); send(res, 200, { ok: true, version: v }); restartSoon(); }
      catch (e) { send(res, 400, { error: 'Update failed: ' + e.message }); }
      return;
    }
    if (p === '/api/upload' && req.method === 'POST') {
      const type = (req.headers['content-type'] || '').split(';')[0];
      const ext = ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-m4v': '.m4v' })[type];
      if (!ext) return send(res, 400, { error: 'Photos (PNG, JPG, WEBP, GIF) or videos (MP4, WEBM, MOV) only' });
      const limit = type.startsWith('video/') ? 500 * 1024 * 1024 : 15 * 1024 * 1024;
      const name = Date.now().toString(36) + crypto.randomBytes(2).toString('hex') + ext;
      const dest = path.join(DATA, 'uploads', name);
      // stream straight to the SD card so big videos don't fill the Pi's memory
      const ok = await new Promise((resolve) => {
        const out = fs.createWriteStream(dest); let n = 0, failed = false;
        req.on('data', (c) => { n += c.length; if (n > limit && !failed) { failed = true; req.unpipe(out); out.destroy(); fs.rm(dest, () => {}); resolve(false); } });
        req.pipe(out); out.on('finish', () => { if (!failed) resolve(true); }); out.on('error', () => { failed = true; resolve(false); });
      });
      if (!ok) return send(res, 413, { error: type.startsWith('video/') ? 'Video too big (500 MB max)' : 'Picture too big (15 MB max)' });
      return send(res, 200, { url: '/uploads/' + name, kind: type.startsWith('video/') ? 'video' : 'image' });
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });

    // static files
    const f = path.normalize(path.join(PUBLIC, p));
    if (!f.startsWith(PUBLIC)) return send(res, 403, 'no');
    return serveFile(res, f);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
});

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}

server.listen(config.port, () => {
  console.log(`\n  ${config.venueName} · ${config.courtName}`);
  console.log(`  TV display : http://localhost:${config.port}/display`);
  for (const a of lanAddresses()) console.log(`  Coach panel: http://${a}:${config.port}/admin`);
  console.log(`  Coach password: ${config.adminPin === '1234' ? '1234  (default — change it in Settings!)' : '(set)'}\n`);
});

process.on('SIGTERM', () => { clearTimeout(saveTimer); const d = Object.assign({}, rt.display, { flash: null }); atomicWrite(STATE_FILE, JSON.stringify({ match: rt.match, history: rt.history.slice(-300), home: rt.home, display: d, lastResult: rt.lastResult, parked: rt.parked, queue: rt.queue })); process.exit(0); });
