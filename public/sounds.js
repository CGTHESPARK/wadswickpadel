/* Wadswick Padel – sounds for the TV, made in the browser (no audio files).
   SOUNDS[event][variant 1..4](play) where play.tone/noise/whistle schedule notes from now. */
(function () {
  'use strict';
  let ac = null, master = null;
  function ctx() {
    if (!ac) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ac = new C(); master = ac.createGain();
      const lim = ac.createDynamicsCompressor();             // limiter: lets the boost go loud without distorting
      lim.threshold.value = -6; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
      const out = ac.createGain(); out.gain.value = 1.6;   // make-up gain after the limiter
      master.connect(lim); lim.connect(out); out.connect(ac.destination); }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }
  const N = (n) => 440 * Math.pow(2, (n - 69) / 12);        // MIDI note -> Hz
  function tone(t0, f, dur, o = {}) {
    const a = ac, osc = a.createOscillator(), g = a.createGain();
    osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(f, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    if (o.vib) { const l = a.createOscillator(), lg = a.createGain(); l.frequency.value = o.vib; lg.gain.value = f * 0.06; l.connect(lg); lg.connect(osc.frequency); l.start(t0); l.stop(t0 + dur + 0.05); }
    const v = o.vol == null ? 0.35 : o.vol, at = o.attack || 0.005;
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + at);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); g.connect(master); osc.start(t0); osc.stop(t0 + dur + 0.05);
  }
  function noise(t0, dur, o = {}) {
    const a = ac, len = Math.ceil(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    src.buffer = buf; f.type = o.filter || 'bandpass'; f.frequency.setValueAtTime(o.from || 1200, t0); if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t0 + dur); f.Q.value = o.q || 1;
    const v = o.vol == null ? 0.4 : o.vol;
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + (o.attack || 0.01)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(master); src.start(t0); src.stop(t0 + dur + 0.02);
  }
  const notes = (t, list, step, dur, o) => list.forEach((n, i) => tone(t + i * step, N(n), dur, o));
  const chord = (t, list, dur, o) => list.forEach((n) => tone(t, N(n), dur, Object.assign({ vol: 0.18 }, o)));
  const bell = (t, n, dur = 1.6, vol = 0.3) => { tone(t, N(n), dur, { vol }); tone(t, N(n) * 2.01, dur * 0.6, { vol: vol * 0.35 }); tone(t, N(n) * 3.02, dur * 0.3, { vol: vol * 0.15 }); };
  const whistle = (t, dur, vol = 0.22) => { tone(t, 2900, dur, { vol, vib: 32, attack: 0.02 }); noise(t, dur, { from: 2900, q: 8, vol: vol * 0.4 }); };

  const S = {
    point: {
      1: (t) => tone(t, 880, 0.12, { vol: 0.3 }),
      2: (t) => tone(t, 520, 0.09, { type: 'triangle', to: 900, vol: 0.4 }),
      3: (t) => { tone(t, 988, 0.07, { vol: 0.25 }); tone(t + 0.08, 1319, 0.1, { vol: 0.25 }); },
      4: (t) => noise(t, 0.05, { from: 1800, q: 4, vol: 0.6 }),
    },
    game: {
      1: (t) => notes(t, [76, 81], 0.12, 0.25, { vol: 0.3 }),
      2: (t) => notes(t, [72, 76, 79], 0.1, 0.4, { type: 'triangle', vol: 0.35 }),
      3: (t) => { tone(t, N(72), 0.5, { type: 'triangle', vol: 0.4 }); tone(t + 0.12, N(79), 0.6, { type: 'triangle', vol: 0.35 }); },
      4: (t) => bell(t, 84, 1.4, 0.28),
    },
    set: {
      1: (t) => notes(t, [72, 76, 79, 84], 0.11, 0.5, { vol: 0.3 }),
      2: (t) => { notes(t, [67, 72, 76], 0.12, 0.3, { type: 'square', vol: 0.08 }); chord(t + 0.36, [67, 72, 76, 79], 1.0, { type: 'square', vol: 0.05 }); },
      3: (t) => [84, 88, 91].forEach((n, i) => bell(t + i * 0.16, n, 1.5, 0.22)),
      4: (t) => { tone(t, 300, 0.5, { to: 1200, vol: 0.12, type: 'sawtooth' }); bell(t + 0.5, 88, 1.6, 0.3); },
    },
    match: {
      1: (t) => { notes(t, [67, 67, 67, 72], 0.14, 0.25, { type: 'square', vol: 0.07 }); chord(t + 0.6, [72, 76, 79, 84], 1.6, { type: 'square', vol: 0.05 }); },
      2: (t) => { notes(t, [60, 64, 67, 72, 76, 79, 84], 0.08, 0.4, { type: 'triangle', vol: 0.3 }); chord(t + 0.6, [72, 76, 79], 1.8, { type: 'triangle' }); },
      3: (t) => [96, 91, 88, 84, 79, 76, 72].forEach((n, i) => bell(t + i * 0.12, n, 1.6, 0.18)),
      4: (t) => { noise(t, 1.8, { filter: 'lowpass', from: 600, to: 3000, vol: 0.18, attack: 0.6 }); chord(t + 0.5, [60, 67, 72, 76], 1.8, { vol: 0.12 }); },
    },
    changeEnds: {
      1: (t) => noise(t, 0.6, { from: 400, to: 4000, q: 2, vol: 0.35, attack: 0.25 }),
      2: (t) => { bell(t, 76, 0.9, 0.28); bell(t + 0.35, 72, 1.2, 0.28); },
      3: (t) => notes(t, [81, 81, 81], 0.22, 0.12, { vol: 0.28 }),
      4: (t) => { tone(t, 500, 0.35, { to: 900, vol: 0.25 }); tone(t + 0.35, 900, 0.35, { to: 500, vol: 0.25 }); },
    },
    call: {
      1: (t) => whistle(t, 0.45),
      2: (t) => { whistle(t, 0.18); whistle(t + 0.26, 0.3); },
      3: (t) => tone(t, 140, 0.45, { type: 'square', vol: 0.12 }),
      4: (t) => bell(t, 88, 0.9, 0.3),
    },
    undo: {
      1: (t) => tone(t, 880, 0.18, { to: 520, vol: 0.28 }),
      2: (t) => tone(t, 160, 0.2, { type: 'triangle', to: 80, vol: 0.5 }),
      3: (t) => tone(t, 900, 0.1, { type: 'triangle', to: 500, vol: 0.4 }),
      4: (t) => noise(t, 0.04, { from: 900, q: 3, vol: 0.5 }),
    },
  };
  window.PadelSounds = {
    play(event, variant, when, volume) {
      const a = ctx(); if (!a || !S[event] || !S[event][variant]) return;
      const v = Math.max(0, Math.min(200, volume == null ? 70 : volume)) / 100;   // 100 = normal, 200 = max boost
      master.gain.setValueAtTime(v <= 1 ? v : 1 + (v - 1) * 5, a.currentTime);   // up to 6x on the boost end
      S[event][variant](a.currentTime + Math.max(0, when || 0) + 0.02);
    },
    unlock() { ctx(); },
  };
})();
