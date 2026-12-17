/* TV scoreboard — renders whatever the court server streams. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), screenEl = $('screen'), overlayEl = $('overlay'), timerEl = $('timer'), bannerEl = $('banner');
  const params = new URLSearchParams(location.search);
  const BASE = (location.pathname.match(/^\/peer\/\d+/) || [''])[0]; // preview of a linked court through this Pi
  let S = null, offset = 0, prev = {}, lastOverlayKey = '', lastBannerKey = '', lastScreenKey = '';

  // ---------- scale the 1920x1080 stage to the window ----------
  function fit() {
    const s = Math.min(innerWidth / 1920, innerHeight / 1080);
    stage.style.transform = `scale(${s})`;
    stage.style.left = (innerWidth - 1920 * s) / 2 + 'px';
    stage.style.top = (innerHeight - 1080 * s) / 2 + 'px';
  }
  addEventListener('resize', fit); fit();

  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => Date.now() + offset;
  const LOGO = '/assets/logo.png';
  const pad = (n) => String(n).padStart(2, '0');
  function fmtDur(ms) { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`; }
  function fmtClock() { const d = new Date(now()); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function elapsed(m) { const ms = (m.finishedAt || now()) - m.startedAt; const mins = Math.floor(ms / 60000); return mins >= 60 ? `${Math.floor(mins / 60)}H ${pad(mins % 60)}M` : `${mins} MIN`; }

  const ICONS = {
    trophy: '<svg viewBox="0 0 64 64" fill="currentColor"><path d="M18 6h28v6h10v6c0 8-6 14-13 15-2 5-6 8-9 9v7h9v7H21v-7h9v-7c-3-1-7-4-9-9-7-1-13-7-13-15v-6h10V6zm-6 12c0 4 3 8 6 9V18h-6zm40 0h-6v9c3-1 6-5 6-9z"/></svg>',
    trophy2: '<svg viewBox="0 0 64 64" fill="currentColor"><path d="M8 10h20v5h7v4c0 6-4 10-9 11-2 4-4 6-7 7v5h6v5H11v-5h6v-5c-3-1-5-3-7-7-5-1-9-5-9-11v-4h7v-5zm-3 9c0 3 2 5 3 6v-6H5zm25 0h-3v6c1-1 3-3 3-6zM34 22h20v5h7v4c0 6-4 10-9 11-2 4-4 6-7 7v5h6v5H37v-5h6v-5c-3-1-5-3-7-7-1 0-2 0-2-1V22z"/></svg>',
    net: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4"><rect x="6" y="16" width="52" height="18" rx="2"/><path d="M6 25h52M15 16v18M24 16v18M33 16v18M42 16v18M51 16v18" stroke-width="2"/><path d="M10 34v18M54 34v18" stroke-width="5" stroke-linecap="round"/><circle cx="10" cy="12" r="4" fill="currentColor"/><circle cx="54" cy="12" r="4" fill="currentColor"/></svg>',
    ball: '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="currentColor"/><path d="M14 18c10 6 12 22 2 30M50 16c-10 6-12 24 0 32" stroke="#0b1006" stroke-width="4" fill="none"/></svg>',
    infinity: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="6"><path d="M20 22c-6 0-11 4-11 10s5 10 11 10c10 0 14-20 24-20 6 0 11 4 11 10s-5 10-11 10c-10 0-14-20-24-20z"/></svg>',
    hash: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"><path d="M24 8 18 56M46 8 40 56M10 22h46M8 42h46"/></svg>',
    star: '<svg viewBox="0 0 64 64" fill="currentColor"><path d="M32 4l8.2 17.6L59 24l-14 13.2L48.6 57 32 47.6 15.4 57 19 37.2 5 24l18.8-2.4z"/></svg>',
    adv: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 50 26 34l10 8 18-24"/><path d="M40 18h14v14"/></svg>',
    stay: '<svg viewBox="0 0 220 120" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"><rect x="20" y="20" width="180" height="80" rx="10"/><path d="M110 20v80" stroke-dasharray="10 12"/><circle cx="65" cy="60" r="14" fill="currentColor"/><circle cx="155" cy="60" r="14" fill="currentColor"/></svg>',
    swap: '<svg viewBox="0 0 220 120" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"><path d="M30 40h150M150 12l30 28-30 28"/><path d="M190 80H40M70 52 40 80l30 28"/></svg>',
  };
  const PRESET_ICON = { bo3: 'trophy', bo3stb: 'trophy', bo5: 'trophy2', oneset: 'ball', mini: 'ball', tb7: 'net', stb10: 'net', pts24: 'hash', pts32: 'hash', open: 'infinity' };

  // ---------- live connection ----------
  function connect() {
    const es = new EventSource(BASE + '/api/stream');
    es.onmessage = (e) => { const d = JSON.parse(e.data); if (d.version) { if (!window.__ver) window.__ver = d.version; else if (d.version !== window.__ver) { location.reload(); return; } } offset = d.serverTime - Date.now(); S = d; $('conn').classList.add('hidden'); render(); };
    es.onerror = () => { $('conn').classList.remove('hidden'); };
  }

  // ---------- screens ----------
  function teamPoints(v, t) {
    if (v.status === 'finished') return `<div class="points${v.winner === t ? ' won' : ''}" data-k="p${t}">${v.setsWon[t]}</div>`;
    const lbl = v.pointLabels[t];
    return `<div class="points${lbl === 'AD' ? ' small' : ''}" data-k="p${t}">${esc(lbl)}</div>`;
  }
  function chipText(v) {
    if (v.status === 'finished') return 'FINAL';
    if (v.queueN && S.queue) return 'Match ' + v.queueN + ' of ' + S.queue.matches.length;
    if (v.pointsMatch) return v.pointsMatch.mode === 'total' ? 'Last ' + (v.pointsMatch.target - v.pointsMatch.played) + ' points' : v.pointsMatch.mode === 'firstTo' ? 'First to ' + v.pointsMatch.target : 'Timed';
    if (v.tiebreak) return ({ super: 'Super Tie-Break', match: 'Match Tie-Break', set: 'Tie-Break', only: 'Tie-Break · First to ' + v.tiebreak.target })[v.tiebreak.kind] || 'Tie-Break';
    return 'Set ' + v.setNumber + (v.deciding ? ' · Deciding' : '');
  }
  function statusPills(v) {
    if (v.status === 'finished') return v.winner != null ? `<div class="pill ghost">${esc(v.teams[v.winner].name)} win · hold any button for the home screen</div>` : '<div class="pill ghost">Match ended · hold any button for the home screen</div>';
    const out = [];
    const d = v.deuce;
    if (d) {
      if (d.kind === 'adv') out.push(`<div class="pill">${esc(d.label)} · ${esc(v.teams[d.lead].name)}</div>`);
      else out.push(`<div class="pill">${esc(d.label)}${d.note ? `<small>${esc(d.note.toUpperCase())}</small>` : ''}</div>`);
    }
    (v.situation || []).slice(0, 2).forEach((s) => out.push(`<div class="pill ghost">${esc(s.label)}${s.team != null ? ' · ' + esc(v.teams[s.team].name) : ''}</div>`));
    return out.slice(0, 2).join('');
  }
  // which team is shown on the left: follows the change of ends, so each pair's score stays on their side of the court
  function sidesOf(v) {
    const tv = (S.settings && S.settings.tv) || { followEnds: true, end1Side: 'left' };
    if (!tv.followEnds || !v.ends) return [0, 1];
    const L = tv.end1Side === 'right' ? 1 - v.ends.end1 : v.ends.end1;
    return [L, 1 - L];
  }
  function setRow(v) {
    const [L, R] = sidesOf(v);
    const cols = v.sets.map((s, i) => ({ h: s.superTb ? 'STB' : s.tbOnly ? 'TB' : 'SET ' + (i + 1), a: s.superTb || s.tbOnly ? (s.tb || s.games)[0] : s.games[0], b: s.superTb || s.tbOnly ? (s.tb || s.games)[1] : s.games[1], tb: s.superTb || s.tbOnly ? null : s.tb, w: s.winner }));
    if (v.status === 'playing' && !(v.tiebreak && (v.tiebreak.kind === 'super' || v.tiebreak.kind === 'match' || v.tiebreak.kind === 'only'))) cols.push({ h: 'SET ' + (v.sets.length + 1), a: v.games[0], b: v.games[1], now: true });
    if (v.status === 'playing' && v.tiebreak && v.tiebreak.kind !== 'set') cols.push({ h: v.tiebreak.kind === 'only' ? 'TB' : 'STB', a: v.points[0], b: v.points[1], now: true });
    if (!cols.length) return '';
    const shown = cols.slice(-6);
    const minTb = (s, t) => (s.tb ? `<sup>${Math.min(s.tb[0], s.tb[1])}</sup>` : '');
    const cell = (c, t) => `<div class="${c.w === t ? 'w' : ''}">${t === 0 ? c.a : c.b}${c.tb && c.w === 1 - t ? minTb(c) : ''}</div>`;
    return `<div class="setrow"><div class="names"><div>${esc(v.teams[L].name)}</div><div>${esc(v.teams[R].name)}</div></div>` +
      shown.map((c) => `<div class="col${c.now ? ' now' : ''}"><div class="h">${c.h}</div>${cell(c, L)}${cell(c, R)}</div>`).join('') + '</div>';
  }
  function topbar(v) {
    const deuce = v && !v.pointsMatch ? S.deuceModes[v.rules.deuce].label : '';
    return `<div class="topbar">
      <div class="left"><img class="logo" src="${LOGO}"><div><div class="court-name">${esc(S.court)}</div>${v ? `<div class="format">${esc(v.presetName)}${deuce ? ` · <b>${esc(deuce)}</b>` : ''}</div>` : ''}</div></div>
      <div class="mid">${v ? `<div class="chip${v.tiebreak ? ' hot' : ''}">${esc(chipText(v))}</div>` : ''}</div>
      <div class="right"><div class="clock" data-clock>${fmtClock()}</div>${v ? `<div class="elapsed" data-elapsed>${elapsed(v)}</div>` : ''}</div>
    </div>`;
  }

  function pointsCentre(v) {
    const pm = v.pointsMatch;
    const rnd = '<div class="lbl">POINTS MATCH</div>';
    const box = pm.mode === 'total' ? `<div class="lbl">PLAYED</div><div class="games">${pm.played}<em>/</em>${pm.target}</div>`
      : pm.mode === 'firstTo' ? `<div class="lbl">FIRST TO</div><div class="games">${pm.target}</div>` : `<div class="lbl">TIMED</div><div class="games">${pm.played}</div>`;
    return rnd + `<div class="games-box">${box}</div>`;
  }

  function scoreScreen(v) {
    const srv = v.server.team, [L, R] = sidesOf(v);
    const team = (t) => {
      const tm = v.teams[t];
      const pl = tm.players.filter(Boolean);
      const players = pl.length ? tm.players.map((p, i) => p ? `<span class="${srv === t && v.server.player === i ? 'srv' : ''}">${esc(p)}</span>` : '').filter(Boolean).join('<span class="sep">/</span>') : '';
      const serving = v.status === 'playing' && srv === t;
      const srvName = tm.players[v.server.player];
      return `<div class="team${serving ? ' serving' : ''}">
        <div class="team-name">${esc(tm.name)}</div>
        <div class="players">${players}</div>
        ${teamPoints(v, t)}
        ${serving ? `<div class="serve-tag"><i class="ball"></i>Serving${srvName ? ': <span>' + esc(srvName) + '</span>' : ''}</div>` : ''}
      </div>`;
    };
    return topbar(v) + `<div class="score">
        ${team(L)}
        <div class="centre">${v.pointsMatch ? pointsCentre(v) : `
          <div class="lbl">SETS</div>
          <div class="sets"><span data-k="s${L}">${v.setsWon[L]}</span><i></i><span data-k="s${R}">${v.setsWon[R]}</span></div>
          ${(v.tiebreak && v.tiebreak.kind !== 'set') || v.status === 'finished' ? '' : `<div class="games-box"><div class="lbl">GAMES</div><div class="games"><span data-k="g${L}">${v.games[L]}</span><em>–</em><span data-k="g${R}">${v.games[R]}</span></div></div>`}`}
          <div class="vline"></div>
        </div>
        ${team(R)}
      </div>
      <div class="status">${statusPills(v)}</div>
      ${v.pointsMatch ? '' : setRow(v)}
      ${S.display.locked ? '<div class="locked-tag">BUTTONS LOCKED</div>' : ''}
      ${idleLong() ? newMatchHint() : ''}`;
  }
  // nobody has scored for a few minutes: show how to start again (hold a button, or scan)
  const IDLE_HINT_MS = 3 * 60000;
  function idleLong() { return S.match && S.match.status === 'playing' && S.activityAt && now() - S.activityAt > IDLE_HINT_MS; }
  function newMatchHint() {
    const qr = S.play && S.play.enabled && S.play.url ? `<div class="qr">${qrSvg(S.play.url)}</div>` : '';
    return `<div class="newmatch${qr ? '' : ' noqr'}">${qr}<div><div class="h">NEW MATCH?</div><div class="b">Hold any button for 1 second${qr ? '<br>or scan with your phone' : ''}</div></div></div>`;
  }

  // ---------- home screen: one big option in the middle, the previous and next ones greyed out either side ----------
  const DEUCE_INFO = { golden: ['ball', 'One deciding point at 40–40'], star: ['star', 'Two advantages, then a golden point'], advantage: ['adv', 'Win by two clear points'] };
  const ENDS_INFO = { odd: 'After games 1, 3, 5…', set: 'At the end of each set', never: 'Stay on the same side', '0': 'Stay on the same side', '6': 'After every 6 points played', '8': 'After every 8 points played' };
  let lastCar = { step: '', idx: -1 };
  function homeScreen() {
    const h = S.home;
    const step = h.step === 'deuce' || h.step === 'ends' ? h.step : 'mode';
    const steps = ['mode', S.settings.askDeuceOnCourt && 'deuce', S.settings.askEndsOnCourt && 'ends'].filter(Boolean);
    const si = Math.max(0, steps.indexOf(step)), last = si === steps.length - 1;
    const preset = S.presets.find((p) => p.id === h.preset) || S.presets[0];
    let items, cur, title;
    if (step === 'mode') {
      items = S.presets.map((p) => ({ k: p.id, icon: PRESET_ICON[p.id] || 'trophy', n: p.name, s: p.sub })); cur = h.preset; title = 'Choose your game mode';
    } else if (step === 'deuce') {
      items = ['golden', 'star', 'advantage'].map((k) => ({ k, icon: DEUCE_INFO[k][0], n: S.deuceModes[k].label, s: DEUCE_INFO[k][1] })); cur = h.deuce; title = 'What happens at 40–40?';
    } else {
      items = (S.homeEnds || []).map(([k, l]) => ({ k, icon: k === 'never' || k === '0' ? 'stay' : 'swap', n: l, s: ENDS_INFO[k] || '' })); cur = h.ends; title = 'How often do you change ends?';
    }
    const n = items.length, idx = Math.max(0, items.findIndex((x) => x.k === cur));
    let anim = '';
    if (lastCar.step === step && lastCar.idx !== idx && lastCar.idx >= 0) anim = (idx - lastCar.idx + n) % n === 1 ? ' in-fwd' : ' in-back';
    lastCar = { step, idx };
    const fit = (t, cls) => cls === 'main' ? ` style="font-size:${Math.min(128, Math.floor(1480 / Math.max(1, t.length)))}px"` : '';   // long names shrink to fit the big card
    const card = (x, cls) => `<div class="car-card ${cls}${anim}"><div class="ic">${ICONS[x.icon] || ''}</div><div class="n"${fit(x.n, cls)}>${esc(x.n)}</div><div class="s">${esc(x.s)}</div></div>`;
    const prev = items[(idx - 1 + n) % n], next = items[(idx + 1) % n];
    const chosen = [step !== 'mode' && preset.name, step === 'ends' && S.settings.askDeuceOnCourt && S.deuceModes[h.deuce] && S.deuceModes[h.deuce].label].filter(Boolean);
    const carousel = S.draft ? draftCard() : `
      <div class="car">
        ${n > 2 ? card(prev, 'side prev') : ''}${n > 1 ? card(next, 'side next') : ''}
        ${n > 1 ? `<div class="car-arrow l">‹</div><div class="car-arrow r">›</div>` : ''}
        ${card(items[idx], 'main')}
      </div>
      <div class="car-dots">${items.map((x, i) => `<i class="${i === idx ? 'on' : ''}"></i>`).join('')}<span>${idx + 1} of ${n}</span></div>`;
    const qr = S.play && S.play.enabled && S.play.url && !S.draft;
    return `<div class="home step-${step}${qr ? ' has-qr' : ''}">
      <div class="brand"><img class="logo" src="${LOGO}"><div><div class="welcome">WELCOME TO</div><div class="venue">${esc(S.venue)}</div><div class="tag">${esc(S.tagline)}</div></div></div>
      <div class="court-tag"><div class="court-name">${esc(S.court)}</div><div class="clock cond" data-clock style="font-weight:700">${fmtClock()}</div></div>
      <div class="step-head">
        <div class="step-no">${S.draft ? 'SETTING UP ON A PHONE…' : `STEP ${si + 1} OF ${steps.length}`}</div>
        ${S.draft ? '' : `<div class="step-t">${title}</div>`}
        ${chosen.length && !S.draft ? `<div class="chosen">${chosen.map((c) => `<span>✓ ${esc(c)}</span>`).join('')}</div>` : ''}
      </div>
      ${carousel}
      ${S.draft ? '' : `<div class="howto-row">
        <div class="ht"><b>PRESS</b><span>${step === 'mode' ? 'Next mode' : 'Next option'}</span></div>
        <div class="ht go"><b>DOUBLE-PRESS</b><span>${last ? 'Start match' : 'Choose'}</span></div>
        <div class="ht"><b>HOLD</b><span>${step === 'mode' ? 'Home, any time' : 'Back to game mode'}</span></div>
      </div>`}
      ${qr ? qrCard() : ''}
      <div class="footer"><div>${esc(S.footer)}</div></div>
    </div>`;
  }

  // QR code for players to set up a match from their phone (optional, switched on in Settings)
  function qrSvg(text) {
    if (typeof qrcode === 'undefined') return '';
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(); let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return `<svg viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#0b1006"/></svg>`;
  }
  function qrCard() {
    if (!S.play || !S.play.enabled || !S.play.url) return '';
    return `<div class="qr-card"><div class="qr">${qrSvg(S.play.url)}</div><div class="qr-txt"><div class="h">OR SCAN<br>TO SET UP</div><div class="b">with your own<br>team names</div><div class="c">Code <b>${esc(S.play.code)}</b></div></div></div>`;
  }

  // live mirror of what players are choosing on their phone
  function draftCard() {
    const d = S.draft, names = S.settings.teamNames || ['Team 1', 'Team 2'];
    const team = (i) => {
      const t = d.teams[i] || {}, pl = (t.players || []).filter(Boolean);
      return `<div class="dt${d.first === i ? ' srv' : ''}"><div class="dn">${esc(t.name || names[i])}</div>${pl.length ? `<div class="dp">${pl.map(esc).join(' / ')}</div>` : ''}${d.first === i ? '<div class="ds"><i class="ball"></i>Serves first</div>' : ''}</div>`;
    };
    return `<div class="draft-card"><div class="h"><i class="dot"></i>SETTING UP ON A PHONE</div>${team(0)}<div class="vs">V</div>${team(1)}
      <div class="dm">${esc((S.presets.find((p) => p.id === d.preset) || {}).name || '')} · ${esc(S.deuceModes[d.deuce].label)}</div></div>`;
  }

  // ---------- session match list: the next match, ready to start ----------
  function nextScreen() {
    const q = S.queue, ms = q.matches, nx = ms.find((m) => m.status === 'pending');
    const top = `<div class="topbar"><div class="left"><img class="logo" src="${LOGO}"><div><div class="court-name">${esc(S.court)}</div><div class="format">${esc(q.title)} · <b>${esc(q.presetName)}</b></div></div></div>
      <div class="mid"><div class="chip hot">${nx ? 'Match ' + nx.n + ' of ' + ms.length : 'All matches played'}</div></div>
      <div class="right"><div class="clock" data-clock>${fmtClock()}</div></div></div>`;
    if (!nx) {
      const rows = ms.filter((m) => m.status === 'done').slice(-10);
      return top + `<div class="nx-done"><div class="nx-h">Results</div>${rows.map((m) => `<div class="nx-r"><span class="n">${m.n}</span><span class="${m.winner === 0 ? 'w' : ''}">${esc(m.teams[0].name)}</span><b>${m.score ? m.score[0] + '–' + m.score[1] : ''}</b><span class="${m.winner === 1 ? 'w' : ''}">${esc(m.teams[1].name)}</span></div>`).join('')}
        <div class="nx-hint">Hold any button to finish</div></div>`;
    }
    const team = (t) => {
      const tm = nx.teams[t], srv = nx.firstServer === t;
      return `<div class="team${srv ? ' serving' : ''}"><div class="team-name">${esc(tm.name)}</div><div class="players">${tm.players.filter(Boolean).map(esc).join('<span class="sep">/</span>')}</div>
        ${srv ? '<div class="serve-tag nx-srv"><i class="ball"></i>Serves first</div>' : ''}</div>`;
    };
    const later = ms.filter((m) => m.status === 'pending' && m.n !== nx.n).slice(0, 2);
    return top + `<div class="score nx-teams">${team(0)}<div class="centre"><div class="nx-v">v</div></div>${team(1)}</div>
      <div class="nx-go"><div class="pill">Press any button to start</div><div class="nx-sub">Double-press to swap who serves first</div></div>
      ${later.length ? `<div class="nx-later"><span>Up next</span>${later.map((m) => `<b>${m.n}</b> ${esc(m.teams[0].name)} v ${esc(m.teams[1].name)}`).join('<i></i>')}</div>` : ''}`;
  }

  function attract() {
    return `<div class="attract"><img class="logo" src="${LOGO}"><div class="t">${esc(S.tagline)}</div><div class="f">${esc(S.footer)}</div></div>`;
  }

  // ---------- overlays ----------
  function confetti(n = 90) {
    const cols = ['#b4e33d', '#d7ff6b', '#ffffff', '#8fc21f', '#f3ff8a'];
    let h = '<div class="confetti">';
    for (let i = 0; i < n; i++) {
      const d = 3 + Math.random() * 4;
      h += `<i style="left:${Math.random() * 100}%;background:${cols[i % cols.length]};animation-duration:${d}s;animation-delay:${-Math.random() * d}s;--dx:${(Math.random() - .5) * 300}px;--r:${(Math.random() - .5) * 1440}deg;width:${8 + Math.random() * 10}px;height:${12 + Math.random() * 16}px"></i>`;
    }
    return h + '</div>';
  }
  function playersOf(t) { const p = t.players.filter(Boolean).join(' & '); return p === t.name ? '' : p; }
  // shrink long winner names so they always fit the 1920px stage
  function winnerName(n) { const fs = Math.min(250, Math.floor(1700 / (0.5 * Math.max(1, n.length)))); return `<div class="winner" style="font-size:${fs}px">${esc(n)}</div>`; }

  // the TV tells the scoreboard when an advert video has finished
  window.__rpDone = (id) => { if (window.top !== window) return; fetch(BASE + '/api/replay/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => {}); };   // only the real TV ends it
  // tell the coach panel whether the TV could actually show the clip; give up after 6 s of black
  const rpSay = (id, ok, msg) => { if (window.top !== window || BASE) return; fetch('/api/replay/tvstatus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ok, msg }) }).catch(() => {}); };
  window.__rpFail = (id, v) => { const e = v && v.error; rpSay(id, false, e ? `the TV's browser couldn't play the clip (error ${e.code}${e.message ? ': ' + e.message : ''})` : "the TV's browser couldn't play the clip"); window.__rpDone(id); };
  let rpWatch = null;
  function watchReplay() {
    const v = document.querySelector('.ov.replay video'); if (!v || v.__watched) return; v.__watched = true;
    const id = +(v.src.match(/tv\/(\d+)\.mp4/) || [])[1]; let t0 = null;
    clearTimeout(rpWatch);
    rpWatch = setTimeout(() => {
      if (!v.isConnected) return;
      const showing = v.videoWidth > 0 && t0 !== null && v.currentTime > t0 + 0.5;
      if (showing) rpSay(id, true, `playing on the TV (${v.videoWidth}×${v.videoHeight})`);
      else { rpSay(id, false, v.readyState < 1 ? "the clip didn't load on the TV" : v.videoWidth === 0 ? "the TV loaded the clip but can't show the picture — usually because the camera records in H.265" : "the clip stalled on the TV"); window.__rpDone(id); }
    }, 6000);
    v.addEventListener('playing', () => { if (t0 === null) t0 = v.currentTime; });
  }
  window.__adDone = (started) => { fetch(BASE + '/api/ad/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ started }) }).catch(() => {}); };
  function overlayHtml() {
    const d = S.display, v = S.match, f = d.flash;
    if (d.message && d.message.style === 'full') {
      const m = d.message, onlyImg = m.image && !m.title && !m.body;
      return { key: 'msg' + JSON.stringify(m), html: `<div class="msg${onlyImg ? ' only-img' : ''}">${onlyImg ? '' : `<img class="logo" src="${LOGO}"><div class="court">${esc(S.court)}</div>`}${m.title ? `<h1>${esc(m.title)}</h1>` : ''}${m.body ? `<p>${esc(m.body)}</p>` : ''}${m.image ? `<img class="pic" src="${esc(m.image.startsWith('/uploads/') ? BASE + m.image : m.image)}">` : ''}</div>` };
    }
    if (f && f.type === 'coachQr') {
      return { key: 'cqr' + f.until, html: `<div class="ov full solid"><img class="logo" src="${LOGO}"><div class="kicker">COACH LOGIN</div>
        <div class="coach-qr">${qrSvg(f.url)}</div><div class="meta">Scan, then enter the coach password</div><div class="meta small-url">${esc(f.url)}</div>
        <div class="meta" data-until="${f.until}" data-prefix="Closes in "></div></div>` };
    }
    if (d.call) return { key: 'call' + d.call.at, html: `<div class="ov refcall ${esc(d.call.tone)}"><div class="refcall-box"><div class="refcall-k">Referee</div><div class="refcall-t">${esc(d.call.text)}</div></div></div>` };
    if (d.replay && d.replay.loading) return { key: 'rpl' + d.replay.ticket, html: `<div class="rp-coming"><i></i>REPLAY COMING UP…</div>` };
    if (d.replay) {
      const id = d.replay.id, len = d.replay.secs || 20;
      return { key: 'rp' + id, html: `<div class="ov replay"><video src="${BASE}/api/replay/tv/${id}.mp4" autoplay muted playsinline onloadedmetadata="if(this.duration>${len}+1)this.currentTime=this.duration-${len}" onended="__rpDone(${id})" onerror="__rpFail(${id},this)"></video><div class="rp-tag"><i></i>REPLAY</div></div>` };
    }
    const ad = d.ad;
    if (ad) {
      const src = esc(ad.url.startsWith('/uploads/') ? BASE + ad.url : ad.url);
      return { key: 'ad' + ad.started, html: `<div class="ov advert">${ad.type === 'video'
        ? `<video src="${src}" autoplay playsinline ${ad.sound ? '' : 'muted'} onended="__adDone(${ad.started})" onerror="__adDone(${ad.started})"></video>`
        : `<img src="${src}" alt="">`}</div>` };
    }
    if (!f || !v) return { key: '', html: '' };
    if (f.type === 'set' && f.score) {
      const t = v.teams[f.team]; const g = f.score.games; const tb = f.score.tb;
      const dur = f.until ? Math.max(0, f.until - now()) : 0;
      return { key: 'set' + f.until, html: `<div class="ov full">${confetti()}<img class="racket-art" src="/assets/racket.svg"><img class="logo" src="${LOGO}">
        <div class="kicker">SET WON!</div>${winnerName(t.name)}${playersOf(t) ? `<div class="who">${esc(playersOf(t))}</div>` : ''}
        <div class="rule"></div><div class="bigscore">${g[0]} – ${g[1]}${tb ? `<sup> (${tb[0]}–${tb[1]})</sup>` : ''}</div>
        <div class="meta">Sets ${v.setsWon[0]} – ${v.setsWon[1]}</div>${f.changeEnds ? '<div class="ce-note">⇄ Change ends</div>' : ''}
        ${dur ? `<div class="bar"><i style="animation-duration:${dur}ms"></i></div>` : ''}</div>` };
    }
    if (f.type === 'match' && v.status === 'finished') {
      const w = v.winner;
      if (w === null || w === undefined) return { key: 'mend', html: `<div class="ov full"><img class="logo" src="${LOGO}"><div class="kicker">${v.pointsMatch ? 'MATCH DRAWN' : 'MATCH ENDED'}</div>${v.pointsMatch ? `<div class="bigscore">${v.points[0]} – ${v.points[1]}</div>` : ''}<div class="meta">Hold any button for the home screen</div></div>` };
      const t = v.teams[w];
      const sets = v.pointsMatch ? `<div class="w">${v.points[0]}–${v.points[1]}</div>` : v.sets.map((s) => { const sc = s.superTb || s.tbOnly ? (s.tb || s.games) : s.games; return `<div class="${s.winner === w ? 'w' : ''}">${sc[0]}–${sc[1]}${s.tb && !s.superTb ? `<sup>(${Math.min(...s.tb)})</sup>` : ''}</div>`; }).join('');
      return { key: 'match' + v.finishedAt, html: `<div class="ov full">${confetti(140)}<img class="racket-art" src="/assets/racket.svg"><img class="logo" src="${LOGO}">
        <div class="kicker">MATCH WON!</div>${winnerName(t.name)}${playersOf(t) ? `<div class="who">${esc(playersOf(t))}</div>` : ''}
        <div class="rule"></div><div class="setlist">${sets}</div>
        <div class="meta">${esc(v.presetName)} · ${elapsed(v)}</div><div class="cta">Hold any button for the home screen</div><div class="meta" data-until="${f.until}"></div>${newMatchHint()}</div>` };
    }
    if (f.type === 'changeEnds') {
      return { key: 'ce' + f.until, html: `<div class="ov dim"><div class="swapcard">${ICONS.swap}<div class="kicker">CHANGE ENDS</div><div class="meta">${v.tiebreak ? 'Tie-break · swap sides' : 'Please swap sides'}</div></div></div>` };
    }
    return { key: '', html: '' };
  }

  function bannerHtml() {
    const m = S.display.message;
    if (!m || m.style !== 'banner') return { key: '', html: '' };
    const text = [m.title, m.body].filter(Boolean).join(' — ');
    return { key: 'b' + JSON.stringify(m), html: `<div class="ticker"><div class="k">${esc(S.court)}</div><div class="t${text.length > 48 ? ' scroll' : ''}">${esc(text)}</div></div>` };
  }

  function timerTick() {
    const t = S && S.display.timer;
    if (!t) { if (timerEl.innerHTML) timerEl.innerHTML = ''; return; }
    const rem = t.paused !== null && t.paused !== undefined ? t.paused : t.endsAt - now();
    const done = rem <= 0;
    const val = done ? 'TIME!' : fmtDur(rem);
    if (t.mode === 'full') {
      timerEl.innerHTML = `<div class="tmr-full${done ? ' done' : ''}"><img class="logo" src="${LOGO}">${t.label ? `<div class="l">${esc(t.label)}</div>` : ''}<div class="v">${val}</div><div class="barbig"><i style="width:${Math.max(0, Math.min(100, rem / t.total * 100))}%"></i></div></div>`;
    } else {
      timerEl.innerHTML = `<div class="tmr${done ? ' done' : ''}"><div class="l">${esc(t.label || 'Timer')}${t.paused ? ' · paused' : ''}</div><div class="v">${val}</div></div>`;
    }
  }

  // ---------- main render ----------
  let wasIdle = false;
  setInterval(() => { const i = !!(S && idleLong()); if (i !== wasIdle) { wasIdle = i; render(); } }, 10000);
  // check in with the scoreboard every 30 s, and reload when the coach asks (or after an update)
  const LOADED = Date.now();
  const hello = () => { if (!BASE) fetch('/api/display/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: window.__ver || '', plays: canPlay() }) }).catch(() => {}); };
  function canPlay() { try { const v = document.createElement('video'); return { h264: !!v.canPlayType('video/mp4; codecs="avc1.640028"'), h265: !!(v.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') || v.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"')) }; } catch { return null; } }
  setInterval(hello, 30000); setTimeout(hello, 1500);
  // sounds: only the real TV plays them (not a preview in the coach panel)
  let soundId = null;
  const IS_PREVIEW = window.top !== window;   // the small TV preview in the coach panel never makes sound
  function sounds() {
    const q = S.display && S.display.sounds;
    if (BASE || IS_PREVIEW || !q || q.id === soundId || !window.PadelSounds) return;
    const first = soundId === null; soundId = q.id;
    if (first && Date.now() + offset - q.list[0].at > 3000) return;   // don't replay an old one on load
    q.list.forEach((x) => window.PadelSounds.play(x.k, x.v, Math.max(0, (x.at - (Date.now() + offset)) / 1000), q.volume));
  }
  function render() {
    if (!S) return;
    sounds();
    if (!BASE && S.display && S.display.reloadAt && S.display.reloadAt > LOADED + 2000) { location.reload(); return; }
    const d = S.display, v = S.match;
    let mode = d.screen;
    if (mode === 'auto') mode = v ? 'score' : 'home';
    if (mode === 'score' && !v) mode = 'home';
    if (!v && S.queue && (d.screen === 'auto' || d.screen === 'home')) mode = 'next';

    let html;
    if (mode === 'off') html = '<div class="blackout"></div>';
    else if (mode === 'logo') html = attract();
    else if (mode === 'home') html = homeScreen();
    else if (mode === 'next') html = nextScreen();
    else html = scoreScreen(v);

    if (html !== lastScreenKey) {
      lastScreenKey = html;
      screenEl.innerHTML = html;
      // pop numbers that changed
      screenEl.querySelectorAll('[data-k]').forEach((el) => {
        const k = el.dataset.k;
        if (prev[k] !== undefined && prev[k] !== el.textContent) el.classList.add('pop');
        prev[k] = el.textContent;
      });
    }
    const o = mode === 'off' ? { key: '', html: '' } : overlayHtml();
    if (o.key !== lastOverlayKey) { lastOverlayKey = o.key; overlayEl.innerHTML = o.html; }
    const b = mode === 'off' ? { key: '', html: '' } : bannerHtml();
    if (b.key !== lastBannerKey) { lastBannerKey = b.key; bannerEl.innerHTML = b.html; stage.classList.toggle('has-banner', !!b.html); }
    timerTick();
    watchReplay();
  }

  setInterval(() => {
    if (!S) return;
    document.querySelectorAll('[data-clock]').forEach((el) => (el.textContent = fmtClock()));
    if (S.match) document.querySelectorAll('[data-elapsed]').forEach((el) => (el.textContent = elapsed(S.match)));
    document.querySelectorAll('[data-until]').forEach((el) => { const ms = +el.dataset.until - now(); el.textContent = ms > 0 ? (el.dataset.prefix !== undefined ? el.dataset.prefix : 'Home screen in ') + fmtDur(ms) : ''; });
    timerTick();
  }, 1000);

  if (params.get('state')) { // static preview mode (used by admin preview fallback)
    fetch(BASE + '/api/state').then((r) => r.json()).then((d) => { S = d; render(); });
  } else connect();
})();
