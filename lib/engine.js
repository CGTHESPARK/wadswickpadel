/*
 * Wadswick Padel Scoreboard - scoring engine
 * ------------------------------------------
 * Pure, dependency-free and isomorphic (runs in Node on the Pi and in the browser
 * for previews). Every function takes a match state and returns a NEW state, so
 * undo/redo is just a stack of snapshots.
 *
 * Rules implemented (FIP Rules of Padel, version applying from 1 Jan 2026):
 *  - Rule 1 scoring: 0/15/30/40/game; three deuce options:
 *      'advantage' (Option 1)  - win by two points from deuce
 *      'star'      (Option 2)  - Advantage 1, Advantage 2, then a deciding Star Point at Deuce 3
 *      'golden'    (Option 3)  - deciding Golden Point at the first deuce
 *    For star/golden deciding points the receiving pair chooses the side to receive.
 *  - Sets to N games (6 standard, 4 for mini sets) with a 2-game margin,
 *    tie-break at N-N (first to 7, win by 2), recorded as N+1 - N.
 *  - Deciding set options: full set with tie-break, advantage set (no tie-break),
 *    or a match tie-break to 7 / super tie-break to 10 in place of the last set.
 *  - Tie-break service: player due serves 1 point, then each player serves 2 in turn.
 *    The next set is started by the pair that did NOT begin serving in the tie-break.
 *  - Rule 5 change of ends: after the 1st, 3rd and every odd game of each set;
 *    every 6 points in a tie-break.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PadelEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEUCE_MODES = {
    golden: { label: 'Golden Point', short: 'GOLDEN POINT' },
    star: { label: 'Star Point', short: 'STAR POINT' },
    advantage: { label: 'Advantage', short: 'ADVANTAGE' },
  };

  // Presets shown on the home screen. `rules` are merged over DEFAULT_RULES.
  // The points presets are Americano / Mexicano-style matches (every rally is a point).
  const PRESETS = [
    { id: 'bo3', name: 'Best of 3', sub: 'First to 2 sets', rules: { setsToWin: 2, gamesPerSet: 6, finalSet: 'full' } },
    { id: 'bo3stb', name: 'Best of 3 + STB', sub: '3rd set = super tie-break to 10', rules: { setsToWin: 2, gamesPerSet: 6, finalSet: 'superTiebreak' } },
    { id: 'bo5', name: 'Best of 5', sub: 'First to 3 sets', rules: { setsToWin: 3, gamesPerSet: 6, finalSet: 'full' } },
    { id: 'oneset', name: 'One Set', sub: 'First to 6 games', rules: { setsToWin: 1, gamesPerSet: 6, finalSet: 'full' } },
    { id: 'mini', name: 'Mini Sets', sub: 'Sets to 4 · best of 3', rules: { setsToWin: 2, gamesPerSet: 4, finalSet: 'full' } },
    { id: 'tb7', name: 'Tie-Break', sub: 'First to 7 points', rules: { matchType: 'tiebreak', tiebreakOnlyPoints: 7 } },
    { id: 'stb10', name: 'Super Tie-Break', sub: 'First to 10 points', rules: { matchType: 'tiebreak', tiebreakOnlyPoints: 10 } },
    { id: 'pts24', name: '24 Points', sub: 'Americano / Mexicano match', rules: { matchType: 'points', pointsMode: 'total', pointsTarget: 24 } },
    { id: 'pts32', name: '32 Points', sub: 'Americano / Mexicano match', rules: { matchType: 'points', pointsMode: 'total', pointsTarget: 32 } },
    { id: 'open', name: 'Open Play', sub: 'Sets of 6 · no match end', rules: { setsToWin: 0, gamesPerSet: 6, finalSet: 'full' } },
  ];

  const DEFAULT_RULES = {
    matchType: 'sets',        // 'sets' | 'tiebreak' (a single tie-break is the whole match)
    setsToWin: 2,             // 1, 2, 3 ... ; 0 = unlimited (open play)
    gamesPerSet: 6,
    deuce: 'golden',          // 'advantage' | 'golden' | 'star'
    tiebreak: true,           // tie-break at gamesPerSet-all in normal sets
    tiebreakPoints: 7,
    finalSet: 'full',         // 'full' | 'advantageSet' | 'superTiebreak' | 'matchTiebreak'
    superTiebreakPoints: 10,
    matchTiebreakPoints: 7,
    tiebreakOnlyPoints: 7,
    sideChanges: 'odd',        // 'odd' (FIP: after odd games, every 6 tie-break points) | 'set' (end of each set) | 'never'
    endsEveryPoints: 0,        // points matches: change ends every N points (0 = never)
    // matchType 'points' (social formats: Americano, Mexicano, King of the Court):
    pointsMode: 'total',      // 'total' = fixed number of rallies (e.g. 24, can end 12-12) | 'firstTo' = first to N | 'timed'
    pointsTarget: 24,
    serveEvery: 4,            // serve passes to the next player every N points
    decidingPoint: false,     // 'total' mode: if level at the end, one more point decides
    timedMinutes: 12,         // 'timed' mode
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const other = (t) => (t === 0 ? 1 : 0);

  function presetById(id) { return PRESETS.find((p) => p.id === id) || PRESETS[0]; }

  /** Build a fresh match. opts: { preset, rules, teams:[{name,players:[..]}], firstServer:0|1, startEnds:{end1:0|1} } */
  function newMatch(opts = {}) {
    const preset = presetById(opts.preset || 'bo3');
    const rules = Object.assign({}, DEFAULT_RULES, opts.preset === 'custom' ? {} : preset.rules, opts.rules || {});
    const teams = [0, 1].map((i) => {
      const t = (opts.teams && opts.teams[i]) || {};
      return {
        name: (t.name || (i === 0 ? 'Team A' : 'Team B')).slice(0, 24),
        players: [0, 1].map((p) => ((t.players && t.players[p]) || '').slice(0, 24)),
      };
    });
    const first = opts.firstServer === 1 ? 1 : 0;
    const s = {
      v: 1,
      id: Date.now().toString(36),
      status: 'playing',
      preset: opts.preset === 'custom' ? 'custom' : preset.id,
      presetName: opts.presetName || preset.name,
      eventRef: opts.eventRef || null,
      rules,
      teams,
      setsWon: [0, 0],
      sets: [],                 // completed: {games:[a,b], tb:[a,b]|null, winner, superTb?}
      games: [0, 0],
      points: [0, 0],
      tiebreak: null,           // {target, startIdx, kind:'set'|'super'|'match'|'only'}
      // Service rotation: 4 slots; idx moves on one per game.
      serve: { order: first === 0 ? [[0, 0], [1, 0], [0, 1], [1, 1]] : [[1, 0], [0, 0], [1, 1], [0, 1]], idx: 0 },
      ends: { end1: opts.startEnds && opts.startEnds.end1 === 1 ? 1 : 0 }, // team index at End 1
      winner: null,
      startedAt: Date.now(),
      finishedAt: null,
      totalPoints: [0, 0],
      lastEvent: { type: 'start', at: Date.now() },
      seq: 0,
    };
    if (rules.matchType === 'tiebreak') {
      s.tiebreak = { target: rules.tiebreakOnlyPoints, startIdx: 0, kind: 'only' };
    }
    return s;
  }

  // ---------- helpers ----------
  function isDecidingSet(s) {
    const r = s.rules;
    return r.setsToWin > 0 && s.setsWon[0] === r.setsToWin - 1 && s.setsWon[1] === r.setsToWin - 1;
  }

  function currentServer(s) {
    let idx = s.serve.idx;
    if (s.rules.matchType === 'points') idx = ((s.serve.base || 0) + Math.floor((s.points[0] + s.points[1]) / (s.rules.serveEvery || 4))) % 4;
    else if (s.tiebreak) {
      const n = s.points[0] + s.points[1];
      idx = (s.tiebreak.startIdx + Math.ceil(n / 2)) % 4;
    }
    const [team, player] = s.serve.order[idx];
    return { team, player, idx };
  }

  /** Serving side: right ("deuce side") when an even number of points played in the game. */
  function serveSide(s) {
    const n = s.points[0] + s.points[1];
    return n % 2 === 0 ? 'right' : 'left';
  }

  function gameWinner(s) {
    const [a, b] = s.points;
    if (s.tiebreak) {
      const T = s.tiebreak.target;
      if (a >= T && a - b >= 2) return 0;
      if (b >= T && b - a >= 2) return 1;
      return null;
    }
    const mode = s.rules.deuce;
    for (const t of [0, 1]) {
      const p = s.points[t], o = s.points[other(t)];
      if (p < 4) continue;
      if (p - o >= 2) return t;
      if (mode === 'golden' && p === 4 && o === 3) return t;          // golden point at 3-3
      if (mode === 'star' && p === 6 && o === 5) return t;            // star point at Deuce 3 (5-5)
    }
    return null;
  }

  function startTiebreakIfDue(s) {
    const r = s.rules, g = r.gamesPerSet;
    if (s.tiebreak) return;
    const deciding = isDecidingSet(s);
    if (deciding && (r.finalSet === 'superTiebreak' || r.finalSet === 'matchTiebreak')) {
      if (s.games[0] === 0 && s.games[1] === 0 && s.points[0] === 0 && s.points[1] === 0) {
        s.tiebreak = { target: r.finalSet === 'superTiebreak' ? r.superTiebreakPoints : r.matchTiebreakPoints, startIdx: s.serve.idx, kind: r.finalSet === 'superTiebreak' ? 'super' : 'match' };
      }
      return;
    }
    if (deciding && r.finalSet === 'advantageSet') return;
    if (r.tiebreak && s.games[0] === g && s.games[1] === g) {
      s.tiebreak = { target: r.tiebreakPoints, startIdx: s.serve.idx, kind: 'set' };
    }
  }

  function setWinner(s) {
    const g = s.rules.gamesPerSet;
    for (const t of [0, 1]) {
      const a = s.games[t], b = s.games[other(t)];
      if (a >= g && a - b >= 2) return t;
    }
    return null;
  }

  function changeEnds(s) { s.ends.end1 = other(s.ends.end1); }
  // how often ends change: true/'odd' = FIP rule, 'set' = end of each set, false/'never' = never
  function sidesMode(r) { return r.sideChanges === true || r.sideChanges === 'odd' ? 'odd' : r.sideChanges === 'set' ? 'set' : 'never'; }

  function finishMatch(s, winner) {
    s.status = 'finished';
    s.winner = winner;
    s.finishedAt = Date.now();
  }

  /** Award a point to team t (0|1). Returns a new state. */
  function addPoint(state, t) {
    if (state.status !== 'playing') return state;
    const s = clone(state);
    s.seq++;
    s.points[t]++;
    s.totalPoints[t]++;
    const ev = { type: 'point', team: t, at: Date.now(), changeEnds: false };

    if (s.rules.matchType === 'points') {
      const r = s.rules, [a, b] = s.points, total = a + b;
      let done = false, winner = null;
      if (r.pointsMode === 'firstTo') { if (s.points[t] >= r.pointsTarget) { done = true; winner = t; } }
      else if (r.pointsMode === 'total') {
        if (total >= r.pointsTarget && (a !== b || !r.decidingPoint)) { done = true; winner = a === b ? null : (a > b ? 0 : 1); }
      }
      if (done) { finishMatch(s, winner); s.lastEvent = Object.assign(ev, { type: 'match', team: winner }); }
      else {
        const every = +r.endsEveryPoints || 0;
        if (every > 0 && total % every === 0) { changeEnds(s); ev.changeEnds = true; }
        s.lastEvent = ev;
      }
      return s;
    }

    const gw = gameWinner(s);
    if (gw === null) {
      // Mid-game. Tie-break end change every 6 points.
      if (s.tiebreak && sidesMode(s.rules) === 'odd') {
        const n = s.points[0] + s.points[1];
        if (n % 6 === 0) { changeEnds(s); ev.changeEnds = true; }
      }
      ev.deuceState = deuceState(s);
      s.lastEvent = ev;
      return s;
    }

    // ----- game (or tie-break) won -----
    const tb = s.tiebreak;
    if (tb && tb.kind === 'only') {
      s.sets.push({ games: [s.points[0], s.points[1]], tb: null, winner: gw, tbOnly: true });
      s.setsWon[gw]++;
      finishMatch(s, gw);
      s.lastEvent = Object.assign(ev, { type: 'match', team: gw });
      return s;
    }
    if (tb && (tb.kind === 'super' || tb.kind === 'match')) {
      // super tie-break replaces the deciding set; recorded as a 1-0 set with the tie-break score
      const games = [0, 0]; games[gw] = 1;
      s.sets.push({ games, tb: [s.points[0], s.points[1]], winner: gw, superTb: true });
      s.setsWon[gw]++;
      s.points = [0, 0]; s.games = [0, 0]; s.tiebreak = null;
      finishMatch(s, gw);
      s.lastEvent = Object.assign(ev, { type: 'match', team: gw });
      return s;
    }

    s.games[gw]++;
    let tbScore = null;
    if (tb) {
      tbScore = [s.points[0], s.points[1]];
      s.serve.idx = (tb.startIdx + 1) % 4; // pair that did not start the tie-break serves first next set
      s.tiebreak = null;
    } else {
      s.serve.idx = (s.serve.idx + 1) % 4;
    }
    s.points = [0, 0];
    const gamesInSet = s.games[0] + s.games[1];
    const sw = tbScore ? gw : setWinner(s);

    // Rule 5: change ends after odd games of the set (a tie-break counts as one game).
    if (sidesMode(s.rules) === 'odd' && gamesInSet % 2 === 1) { changeEnds(s); ev.changeEnds = true; }

    if (sw === null) {
      ev.type = 'game'; ev.team = gw;
      startTiebreakIfDue(s);
      s.lastEvent = ev;
      return s;
    }

    // ----- set won -----
    s.sets.push({ games: [s.games[0], s.games[1]], tb: tbScore, winner: sw });
    s.setsWon[sw]++;
    s.games = [0, 0];
    const r = s.rules;
    if (r.setsToWin > 0 && s.setsWon[sw] >= r.setsToWin) {
      finishMatch(s, sw);
      ev.type = 'match'; ev.team = sw; ev.changeEnds = false;
      s.lastEvent = ev;
      return s;
    }
    ev.type = 'set'; ev.team = sw; ev.setScore = s.sets[s.sets.length - 1];
    if (sidesMode(r) === 'set') { changeEnds(s); ev.changeEnds = true; }
    startTiebreakIfDue(s); // deciding super tie-break starts straight away
    s.lastEvent = ev;
    return s;
  }

  /** Describe the 40-40 situation for display. */
  function deuceState(s) {
    if (s.tiebreak || s.rules.matchType === 'points') return null;
    const [a, b] = s.points;
    if (a < 3 || b < 3) return null;
    const mode = s.rules.deuce;
    const lead = a === b ? null : (a > b ? 0 : 1);
    if (mode === 'golden') return { kind: 'golden', lead: null, label: 'GOLDEN POINT', note: 'Receivers choose side' };
    if (mode === 'star') {
      const n = Math.min(a, b) - 2; // 1,2,3
      if (lead === null) {
        if (n >= 3) return { kind: 'star', lead: null, label: 'STAR POINT', note: 'Receivers choose side' };
        return { kind: 'deuce', lead: null, label: 'DEUCE ' + n, n };
      }
      return { kind: 'adv', lead, label: 'ADVANTAGE ' + n, n };
    }
    if (lead === null) return { kind: 'deuce', lead: null, label: 'DEUCE' };
    return { kind: 'adv', lead, label: 'ADVANTAGE' };
  }

  /** Point labels for each team, e.g. ['40','AD'] or ['5','3'] in a tie-break. */
  function pointLabels(s) {
    const [a, b] = s.points;
    if (s.tiebreak || s.rules.matchType === 'points') return [String(a), String(b)];
    const map = ['0', '15', '30', '40'];
    if (a >= 3 && b >= 3) {
      if (a === b) return ['40', '40'];
      return a > b ? ['AD', '40'] : ['40', 'AD'];
    }
    return [map[Math.min(a, 3)], map[Math.min(b, 3)]];
  }

  /** What would happen if team t won the next point: 'match' | 'set' | 'game' | null */
  function pointImportance(s, t) {
    if (s.status !== 'playing') return null;
    const n = addPoint(s, t);
    if (n.status === 'finished') return 'match';
    if (n.sets.length > s.sets.length) return 'set';
    if (n.lastEvent.type === 'game') return 'game';
    return null;
  }

  /** Banner shown on the scoreboard: MATCH POINT / SET POINT / BREAK POINT / deuce labels. */
  function situation(s) {
    if (s.status !== 'playing') return null;
    if (s.rules.matchType === 'points') {
      const r = s.rules, total = s.points[0] + s.points[1];
      if (r.pointsMode === 'total' && total === r.pointsTarget - 1) return [{ team: null, label: 'LAST POINT' }];
      if (r.pointsMode === 'total' && total >= r.pointsTarget) return [{ team: null, label: 'DECIDING POINT' }];
      if (r.pointsMode === 'firstTo') return [0, 1].filter((t) => s.points[t] === r.pointsTarget - 1).map((t) => ({ team: t, label: 'MATCH POINT' }));
      return [];
    }
    const srv = currentServer(s).team;
    const res = [];
    for (const t of [0, 1]) {
      const imp = pointImportance(s, t);
      if (imp === 'match') res.push({ team: t, label: 'MATCH POINT' });
      else if (imp === 'set') res.push({ team: t, label: 'SET POINT' });
      else if (imp === 'game' && !s.tiebreak && t !== srv) res.push({ team: t, label: 'BREAK POINT' });
    }
    return res;
  }

  // ---------- admin overrides (all return new state) ----------
  function override(state, cmd) {
    const s = clone(state);
    s.seq++;
    const t = cmd.team === 1 ? 1 : 0;
    const int = (v, max = 99) => Math.max(0, Math.min(max, parseInt(v, 10) || 0));
    switch (cmd.op) {
      case 'setPoints': s.points = [int(cmd.value[0], 60), int(cmd.value[1], 60)]; break;
      case 'setGames': s.games = [int(cmd.value[0], 30), int(cmd.value[1], 30)]; startTiebreakIfDue(s); break;
      case 'setSets': {
        // value: [[a,b],[a,b]...] completed sets
        s.sets = (cmd.value || []).map((g) => {
          const games = [int(g[0], 30), int(g[1], 30)];
          return { games, tb: null, winner: games[0] > games[1] ? 0 : 1 };
        });
        s.setsWon = [0, 0];
        s.sets.forEach((x) => s.setsWon[x.winner]++);
        break;
      }
      case 'setServer': {
        // choose which slot is serving now: team + player
        const p = cmd.player === 1 ? 1 : 0;
        const idx = s.serve.order.findIndex((o) => o[0] === t && o[1] === p);
        if (s.rules.matchType === 'points') {
          // points matches rotate by points played: shift the rotation so this player serves now and it carries on from them
          const n = Math.floor((s.points[0] + s.points[1]) / (s.rules.serveEvery || 4));
          s.serve.base = ((idx - n) % 4 + 4) % 4;
        } else if (s.tiebreak) {
          const n = s.points[0] + s.points[1];
          s.tiebreak.startIdx = ((idx - Math.ceil(n / 2)) % 4 + 4) % 4;
        } else s.serve.idx = idx;
        break;
      }
      case 'swapPartnerOrder': {
        // swap which player of team t serves first in the rotation
        s.serve.order = s.serve.order.map((o) => (o[0] === t ? [t, o[1] === 0 ? 1 : 0] : o));
        break;
      }
      case 'swapEnds': changeEnds(s); s.lastEvent = { type: 'changeEnds', at: Date.now(), manual: true, changeEnds: true }; break;
      case 'setTiebreak':
        if (cmd.value) s.tiebreak = { target: int(cmd.target || s.rules.tiebreakPoints, 50) || 7, startIdx: s.serve.idx, kind: cmd.kind || 'set' };
        else s.tiebreak = null;
        break;
      case 'setRules': Object.assign(s.rules, cmd.value || {}); break;
      case 'setTeams':
        (cmd.value || []).forEach((tm, i) => {
          if (!tm || i > 1) return;
          if (typeof tm.name === 'string') s.teams[i].name = tm.name.slice(0, 24);
          if (Array.isArray(tm.players)) s.teams[i].players = [0, 1].map((p) => String(tm.players[p] || '').slice(0, 24));
        });
        break;
      case 'endMatch': finishMatch(s, cmd.team === null || cmd.team === undefined ? null : t); s.lastEvent = { type: 'match', team: s.winner, at: Date.now(), manual: true }; break;
      case 'resume': s.status = 'playing'; s.winner = null; s.finishedAt = null; break;
      case 'removePoint':
        if (s.points[t] > 0) s.points[t]--;
        break;
      default: return state;
    }
    if (cmd.op !== 'swapEnds' && cmd.op !== 'endMatch') s.lastEvent = { type: 'override', op: cmd.op, at: Date.now() };
    return s;
  }

  /** Snapshot for display: everything a screen needs, precomputed. */
  function view(s) {
    if (!s) return null;
    const srv = currentServer(s);
    return {
      status: s.status,
      preset: s.preset,
      presetName: s.presetName,
      rules: s.rules,
      teams: s.teams,
      setsWon: s.setsWon,
      sets: s.sets,
      games: s.games,
      points: s.points,
      pointLabels: pointLabels(s),
      tiebreak: s.tiebreak,
      server: srv,
      serveOrder: s.serve.order,
      serveSide: serveSide(s),
      ends: s.ends,
      deuce: deuceState(s),
      situation: situation(s),
      deciding: isDecidingSet(s),
      winner: s.winner,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      totalPoints: s.totalPoints,
      lastEvent: s.lastEvent,
      seq: s.seq,
      setNumber: s.sets.length + (s.status === 'playing' ? 1 : 0),
      queueN: s.queueN || null,
      pointsMatch: s.rules.matchType === 'points' ? { mode: s.rules.pointsMode, target: s.rules.pointsTarget, played: s.points[0] + s.points[1] } : null,
    };
  }

  function describeRules(r) {
    if (r.matchType === 'points') return (r.pointsMode === 'total' ? `${r.pointsTarget} points in total` + (r.decidingPoint ? ' (deciding point if level)' : '') : r.pointsMode === 'firstTo' ? `First to ${r.pointsTarget} points` : `${r.timedMinutes}-minute match`) + (+r.endsEveryPoints > 0 ? ` · change ends every ${r.endsEveryPoints} points` : '');
    if (r.matchType === 'tiebreak') return `Single tie-break to ${r.tiebreakOnlyPoints}`;
    const parts = [];
    parts.push(r.setsToWin === 0 ? 'Open play' : r.setsToWin === 1 ? 'One set' : `Best of ${r.setsToWin * 2 - 1} sets`);
    parts.push(`${r.gamesPerSet}-game sets`);
    if (r.tiebreak) parts.push(`tie-break at ${r.gamesPerSet}-${r.gamesPerSet}`);
    if (r.setsToWin > 1) {
      if (r.finalSet === 'superTiebreak') parts.push(`deciding set = super tie-break to ${r.superTiebreakPoints}`);
      if (r.finalSet === 'matchTiebreak') parts.push(`deciding set = tie-break to ${r.matchTiebreakPoints}`);
      if (r.finalSet === 'advantageSet') parts.push('deciding set without tie-break');
    }
    parts.push(DEUCE_MODES[r.deuce].label);
    const sm = sidesMode(r);
    parts.push(sm === 'odd' ? 'change ends after odd games' : sm === 'set' ? 'change ends after each set' : 'no change of ends');
    return parts.join(' · ');
  }

  const SIDE_MODES = { odd: 'After odd games (FIP)', set: 'After each set', never: 'Never' };
  return { PRESETS, DEFAULT_RULES, DEUCE_MODES, SIDE_MODES, sidesMode, newMatch, addPoint, override, view, pointLabels, deuceState, currentServer, situation, describeRules, presetById, clone };
});
