/* Coach control panel */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let BASE = '', LOCAL = null; // BASE = '/peer/<n>' while controlling a linked court through this Pi
  let S = null, offset = 0, es = null, filled = false, built = false, lastMatchId = null, sel = { preset: null, deuce: null, first: 0, end: 0, mStyle: 'full', mDur: 0, tMode: 'corner', mImage: null };
  const SLOTS = { end1: 'End 1 — point for team at this end', end2: 'End 2 — point for team at this end', teamA: 'Always Team A', teamB: 'Always Team B', undo: 'Undo button' };
  const SLOT_SHORT = { end1: 'End 1', end2: 'End 2', teamA: 'Team A', teamB: 'Team B', undo: 'Undo' };
  const DEUCE_HINT = {
    golden: 'Golden Point (FIP option 3): at 40–40 one deciding point. The receiving pair chooses which side receives.',
    star: 'Star Point (FIP option 2, used on tour from 2026): Advantage 1, Advantage 2, then a single deciding Star Point at the third deuce.',
    advantage: 'Advantage (FIP option 1): traditional — win two points in a row from deuce.',
  };

  function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 1800); }
  async function api(body) {
    const r = await fetch(BASE + '/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
    if (r.status === 401) { showLogin(); return {}; }
    const j = await r.json().catch(() => ({}));
    if (j.error) toast(j.error);
    if (navigator.vibrate) navigator.vibrate(12);
    return j;
  }
  async function getJson(u) { const r = await fetch(BASE + u, { credentials: 'same-origin' }); if (r.status === 401) { showLogin(); throw new Error('auth'); } return r.json(); }

  $('autoLink').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'settings', value: { autoLink: d.dataset.v === '1' } }); });

  // ---------------- sounds ----------------
  const SND = [['point', 'Each point'], ['game', 'Game won'], ['set', 'Set won'], ['match', 'Match won'], ['changeEnds', 'Change ends'], ['call', 'Referee call'], ['undo', 'Undo']];
  $('sndRows').innerHTML = SND.map(([k, l]) => `<div class="snd-row"><span>${l}</span><div class="seg" id="snd-${k}" data-snd="${k}">${['Off', '1', '2', '3', '4'].map((x, i) => `<div data-v="${i}">${x}</div>`).join('')}</div></div>`).join('');
  $('sndRows').addEventListener('click', (e) => {
    const d = e.target.closest('[data-v]'), row = e.target.closest('[data-snd]'); if (!d || !row) return;
    const k = row.dataset.snd, v = +d.dataset.v;
    setSeg('snd-' + k, String(v));
    api({ type: 'sounds', sounds: { [k]: v } }).then(() => { if (v) api({ type: 'soundTest', event: k, variant: v }); });
  });
  $('sndVol').oninput = () => { $('sndVolTxt').textContent = $('sndVol').value + '%' + (+$('sndVol').value > 100 ? ' (boost)' : ''); };
  $('sndVol').onchange = () => api({ type: 'sounds', sounds: { volume: +$('sndVol').value } }).then(() => { const k = SND.find(([x]) => S.sounds && +S.sounds[x]); if (k) api({ type: 'soundTest', event: k[0], variant: +S.sounds[k[0]] }); });
  let sndFilled = false;
  function renderSounds() {
    if (!S.sounds) return;
    SND.forEach(([k]) => setSeg('snd-' + k, String(+S.sounds[k] || 0)));
    if (!sndFilled) { sndFilled = true; $('sndVol').value = S.sounds.volume == null ? 70 : S.sounds.volume; $('sndVol').oninput(); }
  }

  // ---------------- referee ----------------
  const CALLS = [['In', 'good'], ['Out', 'bad'], ['Let', 'info'], ['Fault', 'bad'], ['Second serve', 'info'], ['Double fault', 'bad'],
    ['Net', 'bad'], ['Not up', 'bad'], ['Over the net', 'bad'], ['Foot fault', 'bad'], ['Replay point', 'info'], ['Time', 'info']];
  $('refCalls').innerHTML = CALLS.map(([t, tone]) => `<button class="ghost ${tone}" data-call="${t}" data-tone="${tone}">${t}</button>`).join('');
  $('refCalls').addEventListener('click', (e) => { const b = e.target.closest('[data-call]'); if (b) { api({ type: 'call', text: b.dataset.call, tone: b.dataset.tone }); if (navigator.vibrate) navigator.vibrate(15); } });
  $('refTeams').addEventListener('click', (e) => { const b = e.target.closest('[data-team]'); if (b) { api({ type: 'point', team: +b.dataset.team }); if (navigator.vibrate) navigator.vibrate(15); } });
  $('refUndo').onclick = () => api({ type: 'undo' });
  $('refServe').addEventListener('click', (e) => { const b = e.target.closest('[data-rs]'); if (!b) return; const [t, p] = b.dataset.rs.split(':').map(Number); api({ type: 'override', op: 'setServer', team: t, player: p }); if (navigator.vibrate) navigator.vibrate(15); });
  let refKey = '';
  // ---------------- CCTV replay ----------------
  let rpLen = +(localStorage.getItem('rpLen') || 0), rpUrl = null, rpBusy = false, rpFilled = false, rpOff = 0;
  $('rpLen').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (!d) return; rpLen = +d.dataset.v; try { localStorage.setItem('rpLen', rpLen); } catch { } renderReplay(); });
  function rbShow(on) { $('replayBox').classList.toggle('hidden', !on); if (!on) { const v = $('rbVideo'); v.pause(); v.removeAttribute('src'); v.load(); if (rpUrl) URL.revokeObjectURL(rpUrl); rpUrl = null; } }
  $('rpGo').onclick = async () => {
    if (rpBusy) return; rpBusy = true;
    const secs = rpLen || (S.replay && S.replay.seconds) || 20;
    $('rbTitle').textContent = `Last ${secs} seconds`; $('rbWait').classList.remove('hidden'); $('rbWait').innerHTML = 'Getting the footage from the camera…<br><small>usually a few seconds</small>';
    $('rbSlow').classList.remove('on'); rbShow(true);
    try {
      const r = await fetch(BASE + '/api/replay?secs=' + secs, { credentials: 'same-origin' });
      if (r.status === 401) { rbShow(false); showLogin(); return; }
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'The replay failed (' + r.status + ')'); }
      rpOff = 0;
      const blob = await r.blob();
      if ($('replayBox').classList.contains('hidden')) return;     // closed while loading
      rpUrl = URL.createObjectURL(blob);
      const v = $('rbVideo'); v.onloadedmetadata = () => { rpOff = v.duration > secs + 1 ? v.duration - secs : 0; v.currentTime = rpOff; }; v.src = rpUrl; v.playbackRate = 1; $('rbWait').classList.add('hidden');
      v.play().catch(() => { });
    } catch (e) { $('rbWait').innerHTML = '<span style="color:#ff8a7a">' + esc(e.message) + '</span>'; }
    finally { rpBusy = false; }
  };
  $('rbClose').onclick = () => rbShow(false);
  let rpTvBusy = false;
  $('rpTv').onclick = async () => {
    if (S.display && S.display.replay) { api({ type: 'replayTvStop' }); return; }
    if (rpTvBusy) return; rpTvBusy = true; renderReplay();
    $('rpTvMsg').textContent = 'Sending the replay to the TV…';
    const j = await api({ type: 'replayTv', secs: rpLen || (S.replay && S.replay.seconds) || 20 });
    rpTvBusy = false; $('rpTvMsg').innerHTML = j && j.error ? '<span style="color:#ff8a7a">' + esc(j.error) + '</span>' : ''; renderReplay();
  };
  $('rbAgain').onclick = () => { const v = $('rbVideo'); if (!v.src) return; v.currentTime = rpOff; v.play().catch(() => { }); };
  $('rbSlow').onclick = () => { const v = $('rbVideo'); const slow = !$('rbSlow').classList.contains('on'); $('rbSlow').classList.toggle('on', slow); v.playbackRate = slow ? 0.4 : 1; if (v.src) { v.currentTime = rpOff; v.play().catch(() => { }); } };
  $('rpOn').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'replaySettings', value: { enabled: d.dataset.v === '1' } }); });
  $('rpFind').onclick = async () => {
    $('rpMsg').textContent = 'Connecting to the UniFi console…';
    await api({ type: 'replaySettings', value: { host: $('rpHost').value, username: $('rpUser').value, password: $('rpPass').value } });
    $('rpPass').value = '';
    const j = await api({ type: 'replayCameras' });
    if (j.error) { $('rpMsg').innerHTML = '<span style="color:#ff8a7a">' + esc(j.error) + '</span>'; return; }
    const cur = S.replay && S.replay.camera;
    $('rpCam').innerHTML = '<option value="">— choose the camera over this court —</option>' + j.cameras.map((c) => `<option value="${esc(c.id)}"${c.id === cur ? ' selected' : ''}>${esc(c.name)}${c.connected ? '' : ' (offline)'}</option>`).join('');
    $('rpMsg').textContent = `Connected — ${j.cameras.length} camera${j.cameras.length === 1 ? '' : 's'} found. Pick the one over this court.`;
  };
  $('rpCam').onchange = () => { const o = $('rpCam').selectedOptions[0]; api({ type: 'replaySettings', value: { camera: $('rpCam').value, cameraName: o && o.value ? o.textContent.replace(/ \(offline\)$/, '') : '' } }).then(() => toast('Camera saved')); };
  $('rpPre').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'replaySettings', value: { prefetch: d.dataset.v === '1' } }); });
  $('rpSecs').onchange = () => api({ type: 'replaySettings', value: { seconds: +$('rpSecs').value } });
  $('rpQ').onchange = () => api({ type: 'replaySettings', value: { quality: +$('rpQ').value } });
  function renderReplay() {
    const r = S.replay || {};
    $('refReplayCard').classList.toggle('hidden', !(r.enabled && (r.camera !== undefined ? r.camera : true)));
    const secs = rpLen || r.seconds || 20;
    setSeg('rpLen', String(secs));
    const onTv = !!(S.display && S.display.replay);
    $('rpTv').textContent = onTv ? '■ Stop TV replay' : rpTvBusy ? 'Sending…' : '📺 On TV'; $('rpTv').classList.toggle('stop', onTv);
    if (r.lastFetch !== undefined) $('rpSpeed').textContent = r.lastFetch ? `Last clip from UniFi: ${r.lastFetch.mb} MB in ${(r.lastFetch.ms / 1000).toFixed(1)} s, ${r.lastFetch.codec}.` : '';
    // what the TV made of the last replay, and a plain fix if the camera's format is the problem
    const st = S.replayTvStatus, tvp = S.tvScreen && S.tvScreen.plays, h265 = r.lastFetch && r.lastFetch.codec === 'H.265';
    const fix = h265 && tvp && !tvp.h265 ? "This camera records in H.265, which phones play but the TV's browser can't. In UniFi Protect, open this court's camera → Settings → turn off Enhanced Encoding. New footage will then play on the TV." : '';
    if (!rpTvBusy && !onTv && st && Date.now() - st.at < 10 * 60000) $('rpTvMsg').innerHTML = st.ok ? '✓ ' + esc(st.msg) : fix ? '<span style="color:#ff8a7a">The TV couldn\'t play this replay.</span><br>' + esc(fix) : '<span style="color:#ff8a7a">TV replay failed: ' + esc(st.msg) + '.</span>';
    else if (!rpTvBusy && !onTv && fix) $('rpTvMsg').textContent = fix;
    if (r.prefetch !== undefined) setSeg('rpPre', r.prefetch ? '1' : '0');
    if (r.host === undefined) return;            // settings are only sent to a logged-in coach
    setSeg('rpOn', r.enabled ? '1' : '0');
    if (!rpFilled) {
      rpFilled = true; $('rpHost').value = r.host || ''; $('rpUser').value = r.username || '';
      if (r.camera && !$('rpCam').querySelector(`option[value="${CSS.escape(r.camera)}"]`)) $('rpCam').insertAdjacentHTML('beforeend', `<option value="${esc(r.camera)}">${esc(r.cameraName || 'Saved camera')}</option>`);
      $('rpCam').value = r.camera || '';
    }
    $('rpPass').placeholder = r.hasPassword ? 'saved — type only to change it' : '';
    $('rpSecs').value = String(r.seconds || 20); $('rpQ').value = String(r.quality == null ? 1 : r.quality);
  }
  function renderRef() {
    const v = S.match, live = v && v.status === 'playing';
    const tvs = S.tvScreen, now = Date.now() + offset;
    $('tvStatus').innerHTML = !tvs || now - tvs.at > 75000
      ? '<span style="color:#ff8a7a">The TV screen hasn\'t checked in.</span> It may be running an older version: unplug the Pi and plug it back in once.'
      : tvs.version !== S.version ? '<span style="color:#ff8a7a">The TV screen is on an older version (' + esc(tvs.version || '?') + ').</span> Tap Reload below.'
      : 'Connected and up to date (version ' + esc(tvs.version) + ').';
    $('refNone').classList.toggle('hidden', !!live); $('refUndo').disabled = !live; $('refServeCard').classList.toggle('hidden', !live);
    // same order as the TV: each pair on their own side
    let order = [0, 1];
    const tv = (S.settings && S.settings.tv) || { followEnds: true, end1Side: 'left' };
    if (live && tv.followEnds && v.ends) { const L = tv.end1Side === 'right' ? 1 - v.ends.end1 : v.ends.end1; order = [L, 1 - L]; }
    const key = live ? JSON.stringify([order, v.teams, v.server]) : '';
    if (key === refKey) return; refKey = key;
    $('refServe').innerHTML = live ? order.map((t) => `<div class="col"><div class="tn">${esc(v.teams[t].name)}</div>` + [0, 1].map((p) =>
      `<button class="${v.server.team === t && v.server.player === p ? 'on' : 'ghost'}" data-rs="${t}:${p}">${esc(v.teams[t].players[p] || 'Player ' + (p + 1))}</button>`).join('') + '</div>').join('') : '';
    $('refTeams').innerHTML = live ? order.map((t) => `<button class="ref-team" data-team="${t}"><small>+1 point</small><span>${esc(v.teams[t].name)}</span></button>`).join('') : '';
  }

  // ---------------- adverts ----------------
  $('adOn').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'adSettings', ads: { enabled: d.dataset.v === '1' } }); });
  $('adFile').onchange = () => {
    const f = $('adFile').files[0]; if (!f) return;
    const kind = f.type.startsWith('video/') ? 'video' : 'image';
    const x = new XMLHttpRequest();
    x.open('POST', BASE + '/api/upload'); x.setRequestHeader('Content-Type', f.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'));
    x.upload.onprogress = (e) => { if (e.lengthComputable) $('adUp').textContent = 'Uploading… ' + Math.round(e.loaded / e.total * 100) + '%'; };
    x.onload = async () => {
      let r = {}; try { r = JSON.parse(x.responseText); } catch { }
      $('adFile').value = '';
      if (!r.url) { $('adUp').textContent = r.error || 'Upload failed'; return; }
      $('adUp').textContent = '';
      await api({ type: 'adAdd', url: r.url, kind: r.kind, name: f.name.replace(/\.[^.]+$/, '') });
      toast('Advert added');
    };
    x.onerror = () => { $('adUp').textContent = 'Upload failed'; };
    x.send(f);
  };
  $('adList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ad]'); if (!b) return;
    const id = b.closest('.ad-item').dataset.id, a = b.dataset.ad;
    if (a === 'show') api({ type: 'adShow', id });
    else if (a === 'up' || a === 'down') api({ type: 'adEdit', id, move: a === 'up' ? -1 : 1 });
    else if (a === 'toggle') api({ type: 'adEdit', id, on: b.dataset.on !== '1' });
    else if (a === 'del' && confirm('Delete this advert?')) api({ type: 'adDelete', id });
  });
  $('adSave').onclick = async () => {
    await api({ type: 'adSettings', ads: { when: { game: $('adWgame').checked, changeEnds: $('adWce').checked, set: $('adWset').checked, match: $('adWmatch').checked, homeMinutes: +$('adHome').value },
      imageSeconds: +$('adImgSec').value, maxVideoSeconds: +$('adVidSec').value, sound: $('adSound').value === '1' } });
    toast('Advert settings saved');
  };
  let adKey = '', adFilled = false;
  function renderAds() {
    const a = S.ads; if (!a || !a.items) return;
    setSeg('adOn', a.enabled ? '1' : '0');
    if (!adFilled) {
      adFilled = true;
      $('adWgame').checked = !!a.when.game; $('adWce').checked = !!a.when.changeEnds; $('adWset').checked = !!a.when.set; $('adWmatch').checked = !!a.when.match;
      $('adHome').value = String(a.when.homeMinutes || 0); $('adImgSec').value = a.imageSeconds; $('adVidSec').value = a.maxVideoSeconds; $('adSound').value = a.sound ? '1' : '0';
    }
    const playing = S.display.ad && S.display.ad.id;
    const key = JSON.stringify([a.items, playing]);
    if (key === adKey) return; adKey = key;
    $('adList').innerHTML = a.items.length ? a.items.map((it, i) => `<div class="ad-item${it.on === false ? ' off' : ''}" data-id="${esc(it.id)}">
      <div class="th">${it.type === 'video' ? `<video src="${esc(BASE + it.url)}#t=1" muted preload="metadata"></video>` : `<img src="${esc(BASE + it.url)}" alt="">`}</div>
      <div><div class="nm">${esc(it.name || (it.type === 'video' ? 'Video' : 'Photo'))}</div><div class="sub">${it.type === 'video' ? 'Video' : 'Photo'}${it.on === false ? ' · paused' : ''}${playing === it.id ? ' · <b style="color:var(--lime)">on the TV now</b>' : ''}</div></div>
      <div class="acts"><button class="ghost" data-ad="show">Show now</button><button class="ghost" data-ad="toggle" data-on="${it.on === false ? 0 : 1}">${it.on === false ? 'Resume' : 'Pause'}</button>${i ? '<button class="ghost" data-ad="up">↑</button>' : ''}${i < a.items.length - 1 ? '<button class="ghost" data-ad="down">↓</button>' : ''}<button class="ghost" data-ad="del">✕</button></div></div>`).join('')
      : '<p class="muted">No adverts yet. Add a photo or video above.</p>';
  }

  // ---------------- software update ----------------
  $('swGo').onclick = async () => {
    const f = $('swFile').files[0];
    if (!f) return toast('Choose the zip file first');
    $('swGo').disabled = true; $('swMsg').textContent = 'Uploading…';
    try {
      const r = await fetch(BASE + '/api/update', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: f, credentials: 'same-origin' });
      const res = await r.json().catch(() => ({}));
      if (!res.ok) { $('swMsg').textContent = res.error || 'Update failed'; $('swGo').disabled = false; return; }
      $('swMsg').textContent = 'Updated to version ' + res.version + '. Restarting… this page reloads by itself.';
      setTimeout(() => location.reload(), 12000);
    } catch (e) { $('swMsg').textContent = 'Upload failed: ' + e.message; $('swGo').disabled = false; }
  };

  // ---------------- online updates ----------------
  $('olCheck').onclick = async () => { $('olStatus').textContent = 'Checking…'; const r = await api({ type: 'updateCheck' }); if (r.ok) toast(r.newer ? 'Version ' + r.latest + ' is available' : 'Up to date'); };
  $('olGo').onclick = async () => {
    if (S.match && S.match.status === 'playing' && !confirm('A match is being played. The TV goes blank for about 10 seconds while it updates. Carry on?')) return;
    $('olGo').disabled = true;
    const r = await api({ type: 'updateInstall' });
    $('olGo').disabled = false;
    if (r.ok) { $('olStatus').textContent = 'Updated to version ' + r.version + '. Restarting… this page reloads by itself.'; setTimeout(() => location.reload(), 15000); }
  };
  $('olSave').onclick = async () => { await api({ type: 'updateSettings', repo: $('olRepo').value }); toast('Saved'); api({ type: 'updateCheck' }); };
  $('olAuto').addEventListener('click', (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'updateSettings', auto: d.dataset.v === '1' }); });
  let olFilled = false;
  function renderUpdate() {
    const u = S.update; if (!u) return;
    if (!olFilled) { olFilled = true; $('olRepo').value = u.repo || ''; }
    setSeg('olAuto', u.auto ? '1' : '0');
    const when = u.checkedAt ? ' (checked ' + new Date(u.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ')' : '';
    $('olStatus').innerHTML = u.busy ? esc(u.busy[0].toUpperCase() + u.busy.slice(1)) + '…'
      : !u.repo ? 'Set the update source below to get updates over the internet.'
      : u.error ? '<span style="color:#ff8a7a">' + esc(u.error) + '</span>' + when
      : u.newer ? '<b style="color:var(--lime)">Version ' + esc(u.latest) + ' is available.</b>' + (u.notes ? '<br>' + esc(u.notes).replace(/\n/g, '<br>') : '')
      : u.latest ? 'Up to date' + when : '';
    $('olGo').classList.toggle('hidden', !u.newer || !!u.busy);
  }

  // ---------------- login ----------------
  function showLogin() {
    $('app').classList.add('hidden'); $('login').classList.remove('hidden');
    fetch('/api/state').then((r) => r.json()).then((d) => { $('loginCourt').textContent = d.court; }).catch(() => {});
    setTimeout(() => $('pw').focus(), 50);
  }
  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: $('pw').value }) });
    const j = await r.json().catch(() => ({}));
    if (j.ok) { $('loginErr').textContent = ''; $('pw').value = ''; start(); } else $('loginErr').textContent = j.error || 'Wrong password';
  };
  $('logout').onclick = async () => { await fetch('/api/logout'); location.reload(); };

  // ---------------- tabs ----------------
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === b.dataset.tab));
    if (b.dataset.tab === 'screen') loadResults();
    if (b.dataset.tab === 'buttons' || b.dataset.tab === 'settings') loadConfig();
    scrollTo(0, 0); fitPreview();
  });

  // generic data-cmd buttons
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]'); if (!b) return;
    const c = JSON.parse(b.dataset.cmd);
    if (c.op === 'endMatch' && !confirm('End the match now?')) return;
    if (c.type === 'home' && S && S.match && S.match.status === 'playing' && !confirm('Abandon the match in progress and show the mode-select screen?')) return;
    api(c);
  });
  document.querySelectorAll('[data-point]').forEach((b) => (b.onclick = () => api({ type: 'point', team: +b.dataset.point })));
  $('lockBtn').onclick = () => api({ type: 'lock', value: !(S && S.display.locked) });

  // segmented controls
  function seg(id, key, onChange) {
    $(id).addEventListener('click', (e) => {
      const d = e.target.closest('[data-v]'); if (!d) return;
      $(id).querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === d));
      if (key) sel[key] = d.dataset.v;
      if (onChange) onChange(d.dataset.v);
    });
  }
  const setSeg = (id, v) => $(id).querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x.dataset.v === String(v)));
  seg('firstServe', 'first'); seg('startEnd', 'end'); seg('mStyle', 'mStyle'); seg('mDur', 'mDur'); seg('tMode', 'tMode');
  seg('screenPick', null, (v) => api({ type: 'screen', value: v }));

  // ---------------- preview ----------------
  function fitPreview() { const box = $('previewBox'); const w = box.clientWidth; if (w) $('preview').style.transform = `scale(${w / 1920})`; }
  addEventListener('resize', fitPreview);

  // ---------------- live tab ----------------
  function renderScore() {
    const v = S.match;
    $('ptA').textContent = v ? v.teams[0].name : 'Team A';
    $('ptB').textContent = v ? v.teams[1].name : 'Team B';
    document.querySelectorAll('[data-point]').forEach((b) => (b.disabled = !v || v.status !== 'playing'));
    $('undoBtn').disabled = !S.canUndo; $('redoBtn').disabled = !S.canRedo;
    $('lockBtn').textContent = S.display.locked ? '🔒 Unlock buttons' : 'Lock buttons';
    $('lockBtn').classList.toggle('on', S.display.locked);
    if (!v) {
      $('scoreCard').innerHTML = `<h3>No match running</h3><p class="muted">The TV is showing ${S.display.screen === 'auto' ? 'the mode-select screen' : S.display.screen}. Players can hold a button to start <b>${esc((S.presets.find((p) => p.id === S.home.preset) || {}).name)}</b> · ${esc(S.deuceModes[S.home.deuce].label)}, or set up a match on the Match tab.</p>` +
        (S.parked ? `<p>A match was reset to the home screen (${esc(S.parked.teams[0].name)} v ${esc(S.parked.teams[1].name)}, ${S.parked.view.setsWon.join('–')} sets, ${S.parked.view.games.join('–')} games).</p><button class="primary wide" data-cmd='{"type":"resumeParked"}'>Resume that match</button>` : '') +
        (S.lastResult ? `<p class="small muted">Last: ${esc(S.lastResult.teams[S.lastResult.winner] ? S.lastResult.teams[S.lastResult.winner].name : '—')} won ${esc(S.lastResult.sets.join(', '))}</p>` : '');
      return;
    }
    const cols = v.pointsMatch ? [] : v.sets.map((s) => (s.superTb || s.tbOnly ? (s.tb || s.games) : s.games));
    const cur = !v.pointsMatch && v.status === 'playing' && !(v.tiebreak && v.tiebreak.kind !== 'set');
    const n = cols.length + (cur ? 1 : 0);
    const row = (t) => {
      const tm = v.teams[t];
      const g = cols.map((c, i) => `<div class="g${v.sets[i].winner === t ? ' w' : ''}">${c[t]}</div>`).join('') + (cur ? `<div class="g cur">${v.games[t]}</div>` : '');
      return `<div class="sc-row" style="--n:${n}"><div class="nm">${esc(tm.name)}${v.status === 'playing' && v.server.team === t ? '<i class="srvdot" title="serving"></i>' : ''}<small>${esc(tm.players.filter(Boolean).join(' & '))}</small></div>${g}<div class="p">${v.status === 'playing' || v.pointsMatch ? esc(v.pointLabels[t]) : (v.winner === t ? '🏆' : '')}</div></div>`;
    };
    const tags = [];
    if (v.status === 'finished') tags.push(`<span class="tag">Match finished</span>`);
    if (v.tiebreak) tags.push(`<span class="tag">${v.tiebreak.kind === 'super' ? 'Super tie-break' : 'Tie-break'} to ${v.tiebreak.target}</span>`);
    if (v.deuce) tags.push(`<span class="tag">${esc(v.deuce.label)}${v.deuce.lead != null ? ' · ' + esc(v.teams[v.deuce.lead].name) : ''}</span>`);
    (v.situation || []).forEach((s) => tags.push(`<span class="tag g">${esc(s.label)}${s.team != null ? ' · ' + esc(v.teams[s.team].name) : ''}</span>`));
    const srvName = v.teams[v.server.team].players[v.server.player];
    tags.push(`<span class="tag g">${esc(v.teams[v.ends.end1].name)} at End 1</span>`);
    if (v.status === 'playing') tags.push(`<span class="tag g">Serving: ${esc(v.teams[v.server.team].name)}${srvName ? ' · ' + esc(srvName) : ''} · from ${v.serveSide}</span>`);
    const headR = v.status !== 'playing' ? 'Final' : v.pointsMatch ? (v.pointsMatch.mode === 'total' ? v.pointsMatch.played + ' / ' + v.pointsMatch.target + ' played' : v.pointsMatch.mode === 'firstTo' ? 'First to ' + v.pointsMatch.target : 'Timed') : 'Set ' + v.setNumber;
    $('scoreCard').innerHTML = `<div class="sc-head"><span>${esc(v.presetName)}${v.pointsMatch ? '' : ` · <b>${esc(S.deuceModes[v.rules.deuce].label)}</b>`}</span><span>${headR}</span></div>${row(0)}${row(1)}<div class="sc-status">${tags.join('')}</div><p class="hint">${esc(S.rulesText || '')}</p>`;
  }
  function renderLog() {
    $('log').innerHTML = S.log.map((l) => { const d = new Date(l.t); return `<li class="k-${l.kind}"><time>${d.toTimeString().slice(0, 8)}</time><span>${esc(l.text)}</span></li>`; }).join('') || '<li class="muted">Nothing yet</li>';
  }

  // other courts (always through THIS Pi, so it also works over HTTPS / Cloudflare Tunnel)
  const peerData = {};
  async function pollPeers() {
    const L = LOCAL;
    if (!L || !L.peers.length) { $('peersCard').classList.add('hidden'); return; }
    $('peersCard').classList.remove('hidden');
    await Promise.all(L.peers.map(async (p, i) => {
      try { const c = new AbortController(); setTimeout(() => c.abort(), 2500); const r = await fetch('/peer/' + i + '/api/state', { signal: c.signal }); peerData[p.url] = r.ok ? await r.json() : null; } catch { peerData[p.url] = null; }
    }));
    $('peers').innerHTML = L.peers.map((p, i) => {
      const d = peerData[p.url]; let s = '<span class="muted">offline</span>';
      if (d) {
        const m = d.match;
        if (!m) s = '<span class="muted">No match</span>';
        else {
          const gs = m.pointsMatch ? '' : m.sets.map((x) => x.games.join('-')).concat(m.status === 'playing' ? [m.games.join('-')] : []).join('  ');
          const pts = m.pointsMatch ? m.points.join('–') : (m.status === 'playing' ? m.pointLabels.join('–') : '');
          s = `<span class="s">${esc(m.teams[0].name)} v ${esc(m.teams[1].name)} · <b>${m.status === 'playing' ? '' : 'FINAL '}${esc(pts)}</b> <span class="muted">${esc(gs)}</span></span>`;
        }
      }
      return `<div class="peer2"><div class="pt2"><b>${esc(p.name)}</b>${p.linked ? `<a href="#" data-switch="${i}">Control ›</a>` : `<a href="${esc(p.url)}/admin">Open ›</a>`}</div><div class="ps2">${s}</div></div>`;
    }).join('');
  }
  $('peers').addEventListener('click', (e) => { const a = e.target.closest('[data-switch]'); if (!a) return; e.preventDefault(); switchCourt(a.dataset.switch); });
  setInterval(pollPeers, 3000);

  // ---------------- match tab ----------------
  function buildPresetPick() {
    $('presetPick').innerHTML = S.presets.map((p) => `<div data-v="${p.id}"><b>${esc(p.name)}</b><span>${esc(p.sub)}</span></div>`).join('');
    $('deucePick').innerHTML = Object.keys(S.deuceModes).sort((a, b) => ['golden', 'star', 'advantage'].indexOf(a) - ['golden', 'star', 'advantage'].indexOf(b)).map((k) => `<div data-v="${k}">${esc(S.deuceModes[k].label)}</div>`).join('');
    seg('presetPick', 'preset', (v) => api({ type: 'homeSelect', preset: v, step: 'mode' }));
    seg('deucePick', 'deuce', (v) => { $('deuceHint').textContent = DEUCE_HINT[v]; api({ type: 'homeSelect', deuce: v }); });
  }
  sel.rType = '';
  const PTS_HINT = { '': "Uses the game mode's own rules.", sets: 'Normal padel scoring (15-30-40, games and sets) with the options below.', total: 'Every rally is a point; the match ends when this many points have been played in total (e.g. 24 can end 15–9 or 12–12).', firstTo: 'Every rally is a point; first team to the target wins.', timed: 'Every rally is a point; a countdown shows on the TV and the match ends at the score when time is up.' };
  seg('rType', 'rType', (v) => {
    const pts = ['total', 'firstTo', 'timed'].includes(v);
    $('ptsOpts').classList.toggle('hidden', !pts); $('setOpts').classList.toggle('hidden', pts);
    $('rPtsL').firstChild.textContent = v === 'timed' ? 'Minutes' : v === 'firstTo' ? 'First to (points)' : 'Points in total';
    $('rPts').value = v === 'timed' ? 12 : v === 'firstTo' ? 21 : 24;
    $('rDecL').classList.toggle('hidden', v !== 'total');
    $('rTypeHint').textContent = PTS_HINT[v];
    $('rSidesL').classList.toggle('hidden', pts); $('rEndsPtsL').classList.toggle('hidden', !pts);
  });
  $('startBtn').onclick = async () => {
    if (S.match && S.match.status === 'playing' && !confirm('A match is in progress. Start a new one?')) return;
    const rules = { deuce: sel.deuce || S.home.deuce, sideChanges: $('rSides').value, endsEveryPoints: +$('rEndsPts').value };
    let preset = sel.preset || S.home.preset;
    if (['total', 'firstTo', 'timed'].includes(sel.rType)) {
      Object.assign(rules, { matchType: 'points', pointsMode: sel.rType, serveEvery: +$('rServe').value, sideChanges: 'never' });
      if (sel.rType === 'timed') rules.timedMinutes = Math.max(1, +$('rPts').value || 12); else rules.pointsTarget = Math.max(1, +$('rPts').value || 24);
      if (sel.rType === 'total') rules.decidingPoint = $('rDec').value === '1';
      preset = 'custom';
    } else if (sel.rType === 'sets') { rules.matchType = 'sets'; }
    if ($('rGames').value) rules.gamesPerSet = +$('rGames').value;
    if ($('rTb').value) rules.tiebreak = $('rTb').value === '1';
    if ($('rTbPts').value) rules.tiebreakPoints = +$('rTbPts').value;
    if ($('rFinal').value) rules.finalSet = $('rFinal').value;
    const teams = [
      { name: $('nA').value.trim() || S.settings.teamNames[0], players: [$('pA1').value.trim(), $('pA2').value.trim()] },
      { name: $('nB').value.trim() || S.settings.teamNames[1], players: [$('pB1').value.trim(), $('pB2').value.trim()] },
    ];
    const presetName = preset === 'custom' ? (sel.rType === 'total' ? rules.pointsTarget + ' Points' : sel.rType === 'firstTo' ? 'First to ' + rules.pointsTarget : rules.timedMinutes + '-Minute Match') : undefined;
    await api({ type: 'newMatch', preset, presetName, rules, teams, firstServer: +sel.first, startEnds: { end1: +sel.end } });
    toast('Match started'); document.querySelector('[data-tab="live"]').click();
  };
  $('saveNames').onclick = () => {
    api({ type: 'override', op: 'setTeams', value: [{ name: $('eA').value, players: [$('eA1').value, $('eA2').value] }, { name: $('eB').value, players: [$('eB1').value, $('eB2').value] }] });
    toast('Names updated');
  };

  function stepper(act, label) { return `<div class="step"><button data-ov="${act}:-1">−</button><span>${esc(label)}</span><button data-ov="${act}:1">+</button></div>`; }
  function renderOverride() {
    const v = S.match;
    $('namesCard').classList.toggle('hidden', !v);
    document.querySelector('[data-pane="match"]').classList.toggle('running', !!v);
    if (!v) { $('override').innerHTML = '<p class="muted">No match running. Start one on the left.</p>'; return; }
    if (v.seq !== undefined && lastMatchId !== v.startedAt) {
      lastMatchId = v.startedAt;
      $('eA').value = v.teams[0].name; $('eA1').value = v.teams[0].players[0]; $('eA2').value = v.teams[0].players[1];
      $('eB').value = v.teams[1].name; $('eB1').value = v.teams[1].players[0]; $('eB2').value = v.teams[1].players[1];
    }
    const name = (t) => esc(v.teams[t].name);
    const srvBtns = (v.serveOrder || []).map(([t, p], i) => {
      const pn = v.teams[t].players[p] || `Player ${t * 2 + p + 1}`;
      const on = v.server.team === t && v.server.player === p;
      return `<button class="${on ? 'on' : 'ghost'}" data-srv="${t}:${p}">${name(t)} · ${esc(pn)}</button>`;
    }).join('');
    const sets = v.sets.map((s, i) => `<div class="setline"><span class="n">Set ${i + 1}</span>${stepper('set' + i + 'a', s.games[0])}${stepper('set' + i + 'b', s.games[1])}</div>`).join('');
    $('override').innerHTML = `
      <div class="ov-grid">
        <span class="h">${v.tiebreak ? 'Tie-break points' : 'Points'}</span><span class="h">${name(0)}</span><span class="h">${name(1)}</span>
        <span>${v.tiebreak ? 'Points' : 'Points'}</span>${stepper('pa', v.pointLabels[0])}${stepper('pb', v.pointLabels[1])}
        <span>Games</span>${stepper('ga', v.games[0])}${stepper('gb', v.games[1])}
      </div>
      <div class="ov-sec"><span class="lbl">Completed sets</span>${sets || '<p class="hint">None yet</p>'}
        <div class="btnrow mt"><button class="ghost" data-ovx="addSet">+ Add finished set</button><button class="ghost" data-ovx="popSet" ${v.sets.length ? '' : 'disabled'}>Remove last set</button></div></div>
      <div class="ov-sec"><span class="lbl">Serving now</span><div class="btnrow">${srvBtns}</div>
        <div class="btnrow mt"><button class="ghost" data-ovx="partnerA">Swap ${name(0)} serve order</button><button class="ghost" data-ovx="partnerB">Swap ${name(1)} serve order</button></div></div>
      <div class="ov-sec"><span class="lbl">Ends</span><div class="btnrow"><button class="ghost" data-cmd='{"type":"override","op":"swapEnds"}'>⇄ Swap ends (now: ${name(v.ends.end1)} at End 1)</button></div></div>
      <div class="ov-sec"><span class="lbl">Rules (live)</span>
        <div class="seg" id="liveDeuce">${['golden', 'star', 'advantage'].map((k) => `<div data-v="${k}" class="${v.rules.deuce === k ? 'on' : ''}">${esc(S.deuceModes[k].label)}</div>`).join('')}</div>
        <div class="btnrow mt"><button class="ghost" data-ovx="tbToggle">${v.tiebreak ? 'Cancel tie-break' : 'Start tie-break now'}</button><button class="ghost" data-ovx="sidesToggle">Change ends: ${v.pointsMatch ? (+v.rules.endsEveryPoints ? 'every ' + v.rules.endsEveryPoints + ' points' : 'never') : esc(S.sideModes[v.rules.sideChanges === true ? 'odd' : v.rules.sideChanges === false ? 'never' : v.rules.sideChanges] || 'After odd games')} ▸</button></div></div>
      <div class="ov-sec"><span class="lbl">Match</span><div class="btnrow">
        ${v.status === 'playing' ? `<button class="ghost" data-ovx="winA">End · ${name(0)} win</button><button class="ghost" data-ovx="winB">End · ${name(1)} win</button><button class="ghost" data-ovx="winNone">End · no result</button>` : `<button class="ghost" data-ovx="resume">Resume match</button>`}
        <button class="danger" data-cmd='{"type":"home"}'>Back to mode select</button></div></div>`;
    $('liveDeuce').onclick = (e) => { const d = e.target.closest('[data-v]'); if (d) api({ type: 'override', op: 'setRules', value: { deuce: d.dataset.v } }); };
  }
  $('override').addEventListener('click', (e) => {
    const v = S.match; if (!v) return;
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.srv) { const [t, p] = b.dataset.srv.split(':').map(Number); return api({ type: 'override', op: 'setServer', team: t, player: p }); }
    if (b.dataset.ov) {
      const [k, d] = b.dataset.ov.split(':'); const dv = +d;
      if (k === 'pa' || k === 'pb') { const p = v.points.slice(); p[k === 'pa' ? 0 : 1] = Math.max(0, p[k === 'pa' ? 0 : 1] + dv); return api({ type: 'override', op: 'setPoints', value: p }); }
      if (k === 'ga' || k === 'gb') { const g = v.games.slice(); g[k === 'ga' ? 0 : 1] = Math.max(0, g[k === 'ga' ? 0 : 1] + dv); return api({ type: 'override', op: 'setGames', value: g }); }
      const m = k.match(/^set(\d+)([ab])$/);
      if (m) { const sets = v.sets.map((s) => s.games.slice()); const i = +m[1]; sets[i][m[2] === 'a' ? 0 : 1] = Math.max(0, sets[i][m[2] === 'a' ? 0 : 1] + dv); return api({ type: 'override', op: 'setSets', value: sets }); }
    }
    const x = b.dataset.ovx; if (!x) return;
    const sets = v.sets.map((s) => s.games.slice());
    if (x === 'addSet') { sets.push([6, 0]); api({ type: 'override', op: 'setSets', value: sets }); }
    if (x === 'popSet') { sets.pop(); api({ type: 'override', op: 'setSets', value: sets }); }
    if (x === 'partnerA') api({ type: 'override', op: 'swapPartnerOrder', team: 0 });
    if (x === 'partnerB') api({ type: 'override', op: 'swapPartnerOrder', team: 1 });
    if (x === 'tbToggle') api({ type: 'override', op: 'setTiebreak', value: !v.tiebreak, target: v.rules.tiebreakPoints });
    if (x === 'sidesToggle') {
      if (v.pointsMatch) { const opts = [0, 4, 6, 8, 12], i = opts.indexOf(+v.rules.endsEveryPoints || 0); api({ type: 'override', op: 'setRules', value: { endsEveryPoints: opts[(i + 1) % opts.length] } }); }
      else { const cur = v.rules.sideChanges === true ? 'odd' : v.rules.sideChanges === false ? 'never' : v.rules.sideChanges, opts = ['odd', 'set', 'never']; api({ type: 'override', op: 'setRules', value: { sideChanges: opts[(opts.indexOf(cur) + 1) % 3] } }); }
    }
    if (x === 'winA' && confirm('End match — ' + v.teams[0].name + ' win?')) api({ type: 'override', op: 'endMatch', team: 0 });
    if (x === 'winB' && confirm('End match — ' + v.teams[1].name + ' win?')) api({ type: 'override', op: 'endMatch', team: 1 });
    if (x === 'winNone' && confirm('End match with no result?')) api({ type: 'override', op: 'endMatch', team: null });
    if (x === 'resume') api({ type: 'override', op: 'resume' });
  });

  // ---------------- display tab ----------------
  const TEMPLATES = [
    ['Water break', '', 'full'], ['5 minutes left', 'Court time ends in 5 minutes', 'banner'], ['Time up', 'Please clear the court for the next booking. Thank you!', 'full'],
    ['Great rally!', '', 'banner'], ['Warm-up', 'Match starts shortly', 'full'], ['Drills', 'Volley to volley — 2 minutes each', 'full'],
  ];
  $('msgTemplates').innerHTML = TEMPLATES.map((t, i) => `<button class="ghost" data-tpl="${i}">${esc(t[0])}</button>`).join('');
  $('msgTemplates').onclick = (e) => { const b = e.target.closest('[data-tpl]'); if (!b) return; const t = TEMPLATES[+b.dataset.tpl]; $('mTitle').value = t[0]; $('mBody').value = t[1]; sel.mStyle = t[2]; setSeg('mStyle', t[2]); };
  $('mFile').onchange = async () => {
    const f = $('mFile').files[0]; if (!f) return;
    if (f.size > 10 * 1024 * 1024) return toast('Picture too big (max 10 MB)');
    toast('Uploading…');
    const r = await fetch(BASE + '/api/upload', { method: 'POST', headers: { 'Content-Type': f.type }, body: f });
    const j = await r.json(); if (j.error) return toast(j.error);
    sel.mImage = j.url; $('mImgPrev').src = BASE + j.url; $('mImgPrev').classList.remove('hidden'); $('mImgClear').classList.remove('hidden'); toast('Picture ready');
  };
  $('mImgClear').onclick = () => { sel.mImage = null; $('mImgPrev').classList.add('hidden'); $('mImgClear').classList.add('hidden'); $('mFile').value = ''; };
  $('mSend').onclick = () => {
    if (!$('mTitle').value && !$('mBody').value && !sel.mImage) return toast('Type a message or add a picture');
    api({ type: 'message', title: $('mTitle').value, body: $('mBody').value, style: sel.mStyle, seconds: +sel.mDur, image: sel.mImage });
    toast('Showing on TV');
  };
  const TPRE = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90];
  $('tPresets').innerHTML = TPRE.map((m) => `<button class="ghost" data-min="${m}">${m < 60 ? m + ' min' : m / 60 + ' h'.replace(' h', m === 60 ? ' hour' : ' h')}</button>`).join('');
  $('tPresets').onclick = (e) => { const b = e.target.closest('[data-min]'); if (b) startTimer(+b.dataset.min); };
  $('tCustomGo').onclick = () => { const m = parseFloat($('tCustom').value); if (m > 0) startTimer(m); };
  function startTimer(min) { api({ type: 'timer', seconds: Math.round(min * 60), label: $('tLabel').value, mode: sel.tMode }); }
  function renderTimer() {
    const t = S && S.display.timer;
    if (!t) { $('timerNow').innerHTML = '<p class="hint">No timer running.</p>'; return; }
    const rem = t.paused != null ? t.paused : t.endsAt - (Date.now() + offset);
    const s = Math.max(0, Math.ceil(rem / 1000));
    const txt = rem <= 0 ? 'TIME!' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('timerNow').innerHTML = `<div class="big">${txt}</div><div class="hint" style="text-align:center">${esc(t.label || 'Timer')} · ${t.mode === 'full' ? 'full screen' : 'corner'}${t.paused != null ? ' · paused' : ''}</div>
      <div class="btnrow mt">${t.paused != null ? '<button class="ghost" data-cmd=\'{"type":"timerResume"}\'>▶ Resume</button>' : '<button class="ghost" data-cmd=\'{"type":"timerPause"}\'>❚❚ Pause</button>'}<button class="ghost" data-cmd='{"type":"timerMode"}'>Toggle size</button><button class="danger" data-cmd='{"type":"timerClear"}'>Stop</button></div>`;
  }
  setInterval(() => { if (S) renderTimer(); }, 1000);
  function renderDisplayTab() {
    setSeg('screenPick', S.display.screen);
    const m = S.display.message;
    $('msgNow').innerHTML = m ? `On screen now: <b>${esc(m.title || m.body || 'picture')}</b> (${m.style === 'full' ? 'full screen' : 'banner'}${m.until ? ', ' + Math.max(0, Math.round((m.until - Date.now() - offset) / 1000)) + 's left' : ''})` : '';
    renderTimer();
  }
  async function loadResults() {
    try {
      const r = await getJson('/api/results');
      $('results').innerHTML = r.length ? r.map((x) => `<div class="r"><span class="muted">${new Date(x.at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${esc(x.preset)} · ${x.durationMin} min</span><br>${x.winner != null ? `<b>${esc(x.teams[x.winner].name)}</b> beat ${esc(x.teams[1 - x.winner].name)}` : esc(x.teams[0].name + ' v ' + x.teams[1].name) + ' (no result)'} &nbsp;${esc(x.sets.join('  '))}</div>`).join('') : '<p class="muted">No finished matches yet.</p>';
    } catch { }
  }

  // ---------------- buttons tab ----------------
  let cfg = null;
  async function loadConfig() {
    try { cfg = await getJson('/api/config'); } catch { return; }
    const host = location.hostname;
    const base = `${location.protocol}//${cfg.addresses[0] || host}:${cfg.port}`;
    $('hookUrls').innerHTML = ['end1', 'end2', 'teamA', 'teamB', 'undo'].map((s) => `${SLOT_SHORT[s]}:<br>${esc(base)}/api/button?slot=${s}&amp;click=click&amp;key=${esc(cfg.buttonKey)}`).join('<br><br>');
    $('addrs').innerHTML = `Coach panel on Wi-Fi:<br>${cfg.addresses.map((a) => `http://${a}:${cfg.port}/admin`).join('<br>') || '—'}<br><br>TV display (on the Pi): http://localhost:${cfg.port}/display`;
  }
  const slotSelect = (v) => `<select data-f="slot">${Object.keys(SLOTS).map((k) => `<option value="${k}" ${k === v ? 'selected' : ''}>${SLOTS[k]}</option>`).join('')}</select>`;
  let lastBtnKey = '';
  function renderButtons() {
    const f = S.flic;
    $('flicStatus').innerHTML = !f.enabled ? '<div class="status-line"><i class="dot"></i>Bluetooth (flicd) disabled in config</div>'
      : `<div class="status-line"><i class="dot ${f.connected ? 'ok' : 'bad'}"></i>${f.connected ? 'Bluetooth link (flicd) running' : 'flicd not running' + (f.error ? ' (' + esc(f.error) + ')' : '') + ' — see README step 4'}</div>`;
    const key = JSON.stringify([S.buttons.map((b) => [b.addr, b.slot, b.label, b.status, b.battery]), S.unassigned]);
    if (key !== lastBtnKey) {
      lastBtnKey = key;
      $('btnList').innerHTML = S.buttons.map((b) => `<div class="fbtn" data-addr="${b.addr}">
        <div class="top"><b>${esc(b.label || SLOT_SHORT[b.slot])}</b><span class="meta">${b.status ? esc(b.status) : 'not seen yet'}${b.battery != null && b.battery >= 0 ? ' · 🔋' + b.battery + '%' : ''}</span></div>
        <div class="addr">${b.addr}</div><div class="meta" data-last></div>
        ${slotSelect(b.slot)}<div class="row gap"><input data-f="label" value="${esc(b.label || '')}" placeholder="Label e.g. End 1 left"><button class="ghost sm" data-act="save">Save</button><button class="danger sm" data-act="remove">Remove</button></div></div>`).join('') || '<p class="hint">No buttons assigned yet.</p>';
      $('unassigned').innerHTML = S.unassigned.length ? '<span class="lbl">Paired but not assigned — press one to see which</span>' + S.unassigned.map((a) => `<div class="fbtn" data-addr="${a}"><div class="addr">${a}</div><div class="meta" data-last></div>${slotSelect('end1')}<div class="row gap"><input data-f="label" placeholder="Label e.g. End 1 left"><button class="primary sm" data-act="save">Assign</button></div></div>`).join('') : '';
    }
    // last-press info + flash
    const recent = {};
    S.log.forEach((l) => { if (l.kind === 'button' && l.addr && !recent[l.addr]) recent[l.addr] = l; });
    document.querySelectorAll('.fbtn').forEach((el) => {
      const b = S.buttons.find((x) => x.addr === el.dataset.addr);
      const at = b ? b.lastAt : recent[el.dataset.addr] && recent[el.dataset.addr].t;
      const click = b ? b.lastClick : recent[el.dataset.addr] && recent[el.dataset.addr].text.split('· ').pop();
      const m = el.querySelector('[data-last]');
      if (at) m.innerHTML = `Last press: <b>${esc(click || '')}</b> ${Math.round((Date.now() + offset - at) / 1000)}s ago`;
      if (at && el.dataset.seen && +el.dataset.seen !== at) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      if (at) el.dataset.seen = at;
    });
    const p = f.pairing;
    $('pairBtn').textContent = p && (p.state === 'scanning' || p.state === 'found' || p.state === 'connected' || p.state === 'private') ? 'Cancel pairing' : '+ Pair a new button';
    $('pairState').innerHTML = !p ? 'Press and hold the new Flic button for 7 seconds until it flashes, after tapping Pair.' : ({
      scanning: '🔎 Searching… press and <b>hold</b> the new button for 7 seconds.',
      private: 'Found a button that is locked to a phone — hold it for 7 seconds to make it public.',
      found: `Found <b>${esc(p.addr || '')}</b> — connecting…`, connected: 'Connected — verifying…',
      done: '✅ Paired! It now appears above — choose what it does and Save.', failed: '⚠️ Pairing failed: ' + esc(p.result || ''),
    })[p.state] || esc(p.state);
  }
  $('pairBtn').onclick = () => { const p = S.flic.pairing; if (p && ['scanning', 'found', 'connected', 'private'].includes(p.state)) api({ type: 'cancelPair' }); else api({ type: 'pair' }); };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.fbtn [data-act]'); if (!b) return;
    const el = b.closest('.fbtn'); const addr = el.dataset.addr;
    if (b.dataset.act === 'remove') { if (confirm('Remove this button? (It will also be unpaired from the Pi.)')) api({ type: 'removeButton', addr, forget: true }); return; }
    api({ type: 'assignButton', addr, slot: el.querySelector('[data-f="slot"]').value, label: el.querySelector('[data-f="label"]').value }); lastBtnKey = ''; toast('Saved');
  });
  $('sim').innerHTML = Object.keys(SLOT_SHORT).map((s) => `<div class="sim-row"><span>${SLOT_SHORT[s]}</span><button class="ghost" data-sim="${s}:click">Press</button><button class="ghost" data-sim="${s}:double">Double</button><button class="ghost" data-sim="${s}:hold">Hold</button><button class="ghost" data-sim="${s}:longhold">10 s</button></div>`).join('');
  $('sim').onclick = (e) => { const b = e.target.closest('[data-sim]'); if (!b) return; const [slot, click] = b.dataset.sim.split(':'); api({ type: 'button', slot, click }).then((r) => r && r.did && toast(r.did)); };
  $('saveGestures').onclick = () => { api({ type: 'settings', value: { timing: { doubleMs: +$('tDouble').value, holdMs: +$('tHold').value, longHoldMs: +$('tLong').value }, askDeuceOnCourt: $('askDeuce').value === '1', askEndsOnCourt: $('askEnds').value === '1' } }); toast('Saved'); };

  // ---------------- settings ----------------
  function fillOnce() {
    if (filled) return; filled = true;
    if (!built) { buildPresetPick(); built = true; }
    sel.preset = S.home.preset; sel.deuce = S.home.deuce;
    $('sPreset').innerHTML = S.presets.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    $('sCourt').value = S.court; $('sVenue').value = S.venue; $('sFooter').value = S.footer; $('sTag').value = S.tagline;
    $('sTA').value = S.settings.teamNames[0]; $('sTB').value = S.settings.teamNames[1];
    $('sPreset').value = S.settings.defaults.preset; $('sDeuce').value = S.settings.defaults.deuce;
    $('sSetSec').value = S.settings.overlays.setWonSeconds; $('sCeSec').value = S.settings.overlays.changeEndsSeconds; $('sMwSec').value = S.settings.overlays.matchWonSeconds / 60; $('sIdle').value = S.settings.overlays.idleResetMinutes == null ? 20 : S.settings.overlays.idleResetMinutes;
    $('tDouble').value = S.settings.timing.doubleMs; $('tHold').value = S.settings.timing.holdMs; $('tLong').value = S.settings.timing.longHoldMs || 10000; $('askDeuce').value = S.settings.askDeuceOnCourt ? '1' : '0'; $('askEnds').value = S.settings.askEndsOnCourt ? '1' : '0';
    const sm = S.settings.defaults.sideChanges; $('rSides').value = sm === false || sm === 'never' ? 'never' : sm === 'set' ? 'set' : 'odd'; $('sSides').value = $('rSides').value;
    $('rEndsPts').value = $('sEndsPts').value = String(S.settings.defaults.endsEveryPoints || 0);
    const tv = S.settings.tv || { followEnds: true, end1Side: 'left' }; $('sTvSides').value = tv.followEnds ? tv.end1Side : 'fixed';
  }
  $('saveSettings').onclick = () => {
    api({ type: 'settings', value: {
      courtName: $('sCourt').value, venueName: $('sVenue').value, footer: $('sFooter').value, tagline: $('sTag').value,
      teamNames: [$('sTA').value || 'Team A', $('sTB').value || 'Team B'],
      defaults: { preset: $('sPreset').value, deuce: $('sDeuce').value, sideChanges: $('sSides').value, endsEveryPoints: +$('sEndsPts').value },
      tv: $('sTvSides').value === 'fixed' ? { followEnds: false } : { followEnds: true, end1Side: $('sTvSides').value },
      overlays: { setWonSeconds: +$('sSetSec').value || 5, changeEndsSeconds: +$('sCeSec').value || 5, matchWonSeconds: Math.round((+$('sMwSec').value || 5) * 60), idleResetMinutes: Math.max(0, +$('sIdle').value || 0) },
    } });
    toast('Settings saved');
  };
  $('savePin').onclick = async () => { const p = $('sPin').value; if (p.length < 4) return toast('Use at least 4 characters'); if (!confirm('Change the coach password? Everyone will need to log in again.')) return; await api({ type: 'settings', value: { adminPin: p } }); location.reload(); };
  seg('qrOn', null, (v) => api({ type: 'settings', value: { play: { enabled: v === '1' } } }).then(() => toast(v === '1' ? 'QR code on' : 'QR code off')));
  $('saveQr').onclick = () => { api({ type: 'settings', value: { play: { publicUrl: $('qrUrl').value } } }); toast('Saved'); };
  function renderQr() {
    if (!S.play) return;
    setSeg('qrOn', S.play.enabled ? '1' : '0');
    if (document.activeElement !== $('qrUrl') && !$('qrUrl').dataset.filled) { $('qrUrl').value = S.play.publicUrl || ''; $('qrUrl').dataset.filled = '1'; }
    $('qrNow').innerHTML = S.play.enabled && S.play.url ? `QR code opens: <a href="${esc(S.play.url)}" target="_blank">${esc(S.play.url)}</a>` : '';
  }
  function renderPeers() {
    $('peerEdit').innerHTML = S.peers.map((p, i) => `<div class="peer-row"><div class="top"><b>${esc(p.name)}</b>
        ${p.linked ? (p.status && p.status.ok ? '<span class="pstat ok">Linked ✓</span>' : `<span class="pstat bad">${esc((p.status && p.status.error) || 'checking…')}</span>`) : '<span class="pstat bad">Score only (no password)</span>'}
        <button class="danger sm" data-rmpeer="${i}">Remove</button></div>
        <div class="small muted">${esc(p.url)}</div>
        <div class="row gap mt"><input type="password" autocomplete="new-password" data-pw="${i}" placeholder="${p.linked ? 'Change its password' : 'Its coach password, to link'}"><button class="ghost sm" data-link="${i}">${p.linked ? 'Update' : 'Link'}</button></div></div>`).join('') || '<p class="hint">No other courts added.</p>';
    const L = LOCAL || S;
    const opts = [`<option value="">${esc(L.court)}</option>`].concat(L.peers.map((p, i) => `<option value="${p.linked ? i : 'url:' + esc(p.url)}">${esc(p.name)}${p.linked ? '' : ' ↗'}</option>`));
    if ($('courtSwitch').dataset.k !== opts.join()) { $('courtSwitch').innerHTML = opts.join(''); $('courtSwitch').dataset.k = opts.join(); }
    $('courtSwitch').value = BASE ? BASE.split('/')[2] : '';
  }
  $('peerEdit').onclick = (e) => {
    const rm = e.target.closest('[data-rmpeer]');
    if (rm) { if (!confirm('Remove this court?')) return; const peers = S.peers.map((p) => ({ name: p.name, url: p.url })); peers.splice(+rm.dataset.rmpeer, 1); api({ type: 'settings', value: { peers } }); return; }
    const ln = e.target.closest('[data-link]');
    if (ln) {
      const i = +ln.dataset.link, pw = document.querySelector(`[data-pw="${i}"]`).value;
      if (!pw) return toast('Type that court\'s coach password');
      const peers = S.peers.map((p, k) => ({ name: p.name, url: p.url, password: k === i ? pw : undefined }));
      api({ type: 'settings', value: { peers } }); toast('Linking…');
    }
  };
  $('addPeer').onclick = () => {
    let url = $('peerUrl').value.trim(); if (!url) return toast('Enter the other Pi\'s address');
    if (!/^https?:\/\//.test(url)) url = 'http://' + url;
    if (!/:\d+/.test(url.replace(/^https?:\/\//, '')) && url.startsWith('http://')) url += ':8080';
    const peers = S.peers.map((p) => ({ name: p.name, url: p.url })).concat([{ name: $('peerName').value.trim() || 'Court 2', url, password: $('peerPw').value }]);
    api({ type: 'settings', value: { peers } });
    $('peerName').value = ''; $('peerUrl').value = ''; $('peerPw').value = ''; toast('Court added');
  };
  function switchCourt(v) {
    if (String(v).startsWith('url:')) { location.href = String(v).slice(4) + '/admin'; return; }
    BASE = v === '' || v === undefined ? '' : '/peer/' + v;
    filled = false; rpFilled = false; sndFilled = false; $('rpCam').innerHTML = '<option value="">— choose after "find cameras" —</option>'; lastMatchId = null; lastBtnKey = ''; $('qrUrl').dataset.filled = '';
    $('preview').src = BASE + '/display';
    connect(); loadConfig(); loadResults();
    toast(BASE ? 'Now controlling ' + (LOCAL.peers[+v] || {}).name : 'Now controlling ' + LOCAL.court);
  }
  $('courtSwitch').onchange = (e) => switchCourt(e.target.value);

  // ---------------- match list (Americano / Mexicano sessions) ----------------
  sel.qMode = 'total';
  seg('qMode', 'qMode', (v) => { $('qValL').firstChild.textContent = v === 'timed' ? 'Minutes' : v === 'firstTo' ? 'First to (points)' : 'Points in total'; $('qVal').value = v === 'timed' ? 12 : v === 'firstTo' ? 21 : 24; });
  function qParse(text) {
    const out = [], bad = [];
    text.split('\n').map((l) => l.trim()).filter(Boolean).forEach((line) => {
      const parts = line.replace(/^\d+[.)]\s*/, '').split(/\s+(?:v|vs|versus)\.?\s+/i);
      if (parts.length !== 2) { bad.push(line); return; }
      let first = 0;
      const teams = parts.map((p, i) => {
        p = p.trim(); if (p.startsWith('*')) { first = i; p = p.slice(1).trim(); }
        let name = '', rest = p; const c = p.indexOf(':'); if (c > 0) { name = p.slice(0, c).trim(); rest = p.slice(c + 1); }
        const players = rest.split(/\s*(?:&|\/|\+|,| and )\s*/i).map((x) => x.trim()).filter(Boolean).slice(0, 2);
        return { name: (name || players.join(' & ')).slice(0, 24), players };
      });
      out.push({ teams, firstServer: first });
    });
    return { out, bad };
  }
  let qBuiltFor = '';
  function qCourts() {
    const L = LOCAL || S;
    return [{ name: L.court, url: '/api/cmd' }].concat(L.peers.map((p, i) => p.linked && p.status && p.status.ok ? { name: p.name, url: '/peer/' + i + '/api/cmd' } : null).filter(Boolean));
  }
  function renderQueue() {
    const cs = qCourts(), key = cs.map((c) => c.name).join('|');
    if (key !== qBuiltFor) {
      const keep = {}; document.querySelectorAll('#qCourts textarea').forEach((ta) => (keep[ta.dataset.c] = ta.value));
      qBuiltFor = key;
      $('qCourts').innerHTML = cs.map((c, i) => `<label class="lbl q-court-l">${esc(c.name)} — matches in order</label><textarea rows="6" data-c="${i}" placeholder="Tom & Jess v Sam & Alex\nMia & Ben v Zoe & Leo"></textarea>`).join('') +
        (cs.length < 2 ? '<p class="hint">To load both courts from here, link the other court in Settings → Other courts.</p>' : '');
      document.querySelectorAll('#qCourts textarea').forEach((ta) => { if (keep[ta.dataset.c]) ta.value = keep[ta.dataset.c]; });
    }
    const q = S.queue;
    $('qNowH').textContent = (S.court || 'This court') + ' — match list';
    if (!q) { $('qNow').innerHTML = '<p class="muted">No match list loaded on this court.</p>'; return; }
    if (document.activeElement && document.activeElement.dataset && (document.activeElement.dataset.qa || document.activeElement.dataset.qb)) return;
    const nx = q.matches.find((m) => m.status === 'pending');
    const done = q.matches.filter((m) => m.status === 'done').length;
    $('qNow').innerHTML = `<p class="hint">${esc(q.title)} · ${esc(q.presetName)} · ${done} of ${q.matches.length} played</p>` + q.matches.map((m) => {
      const live = S.match && S.match.queueN === m.n && S.match.status === 'playing';
      const st = live ? 'Playing ' + S.match.points.join('–') : m.status === 'done' ? 'Final' : m.status === 'skipped' ? 'Skipped' : nx && nx.n === m.n ? 'Next — ready on the TV' : 'Waiting';
      const tm = (t) => `<div class="q-t ${m.winner === t && m.status === 'done' ? 'w' : ''}"><span>${m.firstServer === t ? '<span class="srv">● </span>' : ''}${esc(m.teams[t].name)}</span><span>${m.score ? m.score[t] : ''}</span></div>`;
      return `<div class="q-row ${nx && nx.n === m.n ? 'next' : ''}"><div class="q-top"><span>Match ${m.n}</span><span>${esc(st)}</span></div>${tm(0)}${tm(1)}
        <div class="q-act">${m.status === 'pending' || m.status === 'skipped' ? `<button class="ghost" data-qx="serve" data-n="${m.n}">Swap server</button>` : ''}${m.status === 'pending' && !live ? `<button class="ghost" data-qx="start" data-n="${m.n}">Start now</button>` : ''}${m.status !== 'done' && !live ? `<button class="ghost" data-qx="skip" data-n="${m.n}">${m.status === 'skipped' ? 'Unskip' : 'Skip'}</button>` : ''}</div>
          <div class="q-act"><input type="number" min="0" data-qa="${m.n}" placeholder="${m.score ? m.score[0] : '0'}"><span>–</span><input type="number" min="0" data-qb="${m.n}" placeholder="${m.score ? m.score[1] : '0'}"><button class="ghost" data-qx="score" data-n="${m.n}">${m.status === 'done' ? 'Correct' : 'Enter score'}</button></div></div>`;
    }).join('') + `<div class="btnrow mt"><button class="ghost" data-qx="copy">Copy results</button><button class="danger" data-qx="clear">Clear list</button></div>`;
  }
  $('qNow').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-qx]'); if (!b) return;
    const n = +b.dataset.n, x = b.dataset.qx;
    if (x === 'serve') api({ type: 'queueServe', n });
    if (x === 'skip') api({ type: 'queueSkip', n });
    if (x === 'start') { const r = await api({ type: 'queueStart', n }); if (r && r.ok) toast('Match ' + n + ' started'); }
    if (x === 'score') { const a = document.querySelector(`[data-qa="${n}"]`).value, c = document.querySelector(`[data-qb="${n}"]`).value; if (a === '' || c === '') return toast('Enter both scores'); await api({ type: 'queueScore', n, score: [+a, +c] }); toast('Score saved'); }
    if (x === 'clear' && confirm('Clear the match list on this court?')) api({ type: 'queueClear' });
    if (x === 'copy') {
      const txt = S.queue.matches.filter((m) => m.status === 'done').map((m) => `Match ${m.n}: ${m.teams[0].name} ${m.score[0]}–${m.score[1]} ${m.teams[1].name}`).join('\n');
      try { await navigator.clipboard.writeText(txt); toast('Results copied'); } catch { prompt('Copy the results:', txt); }
    }
  });
  $('qLoad').onclick = async () => {
    const v = Math.max(1, +$('qVal').value || 24), mode = sel.qMode;
    const rules = { matchType: 'points', pointsMode: mode, serveEvery: +$('qServe').value, sideChanges: 'never', endsEveryPoints: S.settings.defaults.endsEveryPoints || 0, deuce: 'golden' };
    if (mode === 'timed') rules.timedMinutes = v; else rules.pointsTarget = v;
    const presetName = mode === 'total' ? v + ' points' : mode === 'firstTo' ? 'First to ' + v : v + ' minutes';
    const cs = qCourts(); const msgs = [];
    for (let i = 0; i < cs.length; i++) {
      const ta = document.querySelector(`#qCourts textarea[data-c="${i}"]`); if (!ta || !ta.value.trim()) continue;
      const { out, bad } = qParse(ta.value);
      if (bad.length) { msgs.push(`${cs[i].name}: couldn't read "${bad[0]}" — use "Team v Team"`); continue; }
      try {
        const r = await fetch(cs[i].url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'queueLoad', title: $('qTitle').value, presetName, rules, matches: out }) });
        const j = await r.json(); msgs.push(j.error ? `${cs[i].name}: ${j.error}` : `${cs[i].name}: ${out.length} matches loaded ✓`);
      } catch { msgs.push(`${cs[i].name}: not reachable`); }
    }
    $('qLoadMsg').textContent = msgs.join(' · ') || 'Type at least one match first.';
  };

  // ---------------- live stream ----------------
  function render() {
    fillOnce(); if ($('swVer')) $('swVer').textContent = S.version || '–';
    renderScore(); renderLog(); renderOverride(); renderDisplayTab(); renderButtons(); renderPeers(); renderQr(); renderQueue(); renderAds(); renderUpdate(); renderRef(); renderReplay(); renderSounds(); if (S.autoLink !== undefined) setSeg('autoLink', S.autoLink ? '1' : '0');
    setSeg('presetPick', sel.preset = S.match ? sel.preset : S.home.preset); setSeg('deucePick', S.home.deuce);
    if (!S.match) sel.deuce = S.home.deuce;
    $('deuceHint').textContent = DEUCE_HINT[S.home.deuce];
    document.title = `Coach · ${S.court}`;
  }
  function connect() {
    if (es) es.close();
    es = new EventSource(BASE + '/api/stream');
    es.onmessage = (e) => { S = JSON.parse(e.data); if (!BASE && S.version) { if (!window.__ver) window.__ver = S.version; else if (S.version !== window.__ver) { location.reload(); return; } } if (!BASE) LOCAL = S; offset = S.serverTime - Date.now(); $('liveDot').className = 'dot ok'; $('liveTxt').textContent = 'Live'; render(); };
    es.onerror = () => { $('liveDot').className = 'dot bad'; $('liveTxt').textContent = 'Reconnecting…'; };
  }
  async function start() {
    $('login').classList.add('hidden'); $('app').classList.remove('hidden');
    connect(); fitPreview(); setTimeout(fitPreview, 300); pollPeers();
  }
  fetch('/api/session').then((r) => r.json()).then((s) => (s.authed ? start() : showLogin()));
})();
