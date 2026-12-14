// Run with: node test/engine.test.js
const E = require('../lib/engine');
const assert = require('assert');
let passed = 0;
function test(name, fn) { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } }
const pts = (s, seq) => { for (const c of seq) s = E.addPoint(s, c === 'A' ? 0 : 1); return s; };
const game = (s, t) => pts(s, t === 0 ? 'AAAA' : 'BBBB');
const games = (s, seq) => { for (const c of seq) s = game(s, c === 'A' ? 0 : 1); return s; };

console.log('Point scoring');
test('15/30/40 labels', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = pts(s, 'AB'); assert.deepStrictEqual(E.pointLabels(s), ['15', '15']);
  s = pts(s, 'AA'); assert.deepStrictEqual(E.pointLabels(s), ['40', '15']); s = pts(s, 'A'); assert.deepStrictEqual(E.pointLabels(s), ['0', '0']); assert.deepStrictEqual(s.games, [1, 0]);
});
test('Golden point: 40-40 next point wins', () => {
  let s = E.newMatch({ rules: { deuce: 'golden' } });
  s = pts(s, 'AAABBB'); assert.strictEqual(E.deuceState(s).kind, 'golden');
  s = pts(s, 'B'); assert.deepStrictEqual(s.games, [0, 1]);
});
test('Advantage: must win by two', () => {
  let s = E.newMatch({ rules: { deuce: 'advantage' } });
  s = pts(s, 'AAABBB' + 'A'); assert.deepStrictEqual(E.pointLabels(s), ['AD', '40']);
  s = pts(s, 'B'); assert.strictEqual(E.deuceState(s).label, 'DEUCE');
  s = pts(s, 'BABABA'); assert.deepStrictEqual(s.games, [0, 0]);
  s = pts(s, 'AA'); assert.deepStrictEqual(s.games, [1, 0]);
});
test('Star point: Adv 1, Adv 2, then deciding Star Point at Deuce 3', () => {
  let s = E.newMatch({ rules: { deuce: 'star' } });
  s = pts(s, 'AAABBB'); assert.strictEqual(E.deuceState(s).label, 'DEUCE 1');
  s = pts(s, 'A'); assert.strictEqual(E.deuceState(s).label, 'ADVANTAGE 1');
  s = pts(s, 'B'); assert.strictEqual(E.deuceState(s).label, 'DEUCE 2');
  s = pts(s, 'B'); assert.strictEqual(E.deuceState(s).label, 'ADVANTAGE 2');
  s = pts(s, 'A'); assert.strictEqual(E.deuceState(s).label, 'STAR POINT');
  s = pts(s, 'A'); assert.deepStrictEqual(s.games, [1, 0], 'star point decides game');
});
test('Star point: winning advantage 1 wins the game', () => {
  let s = E.newMatch({ rules: { deuce: 'star' } });
  s = pts(s, 'AAABBB' + 'BB'); assert.deepStrictEqual(s.games, [0, 1]);
});

console.log('Sets, tie-breaks and matches');
test('Set to 6 with 2-game margin, 7-5', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = games(s, 'AAAAABBBBB'); assert.deepStrictEqual(s.games, [5, 5]);
  s = games(s, 'A'); assert.deepStrictEqual(s.games, [6, 5]); assert.strictEqual(s.sets.length, 0);
  s = games(s, 'A'); assert.deepStrictEqual(s.sets[0].games, [7, 5]); assert.deepStrictEqual(s.setsWon, [1, 0]);
});
test('Tie-break at 6-6 to 7 win by two, recorded 7-6', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = games(s, 'ABABABABABAB'); assert.ok(s.tiebreak); assert.strictEqual(s.tiebreak.target, 7);
  s = pts(s, 'AAAAAABBBBBB'); assert.ok(s.tiebreak, '6-6 continues');
  s = pts(s, 'AA'); assert.deepStrictEqual(s.sets[0].games, [7, 6]); assert.deepStrictEqual(s.sets[0].tb, [8, 6]);
});
test('Tie-break service: 1 point then 2 each; next set starts with other pair', () => {
  let s = E.newMatch({ preset: 'bo3', firstServer: 0 });
  s = games(s, 'ABABABABABAB'); // 12 games played, rotation idx = 0 -> Team A player 0 due
  const srv = [];
  for (let i = 0; i < 7; i++) { srv.push(E.currentServer(s).team); s = E.addPoint(s, i % 2); }
  assert.deepStrictEqual(srv, [0, 1, 1, 0, 0, 1, 1]);
  let t = E.newMatch({ preset: 'bo3', firstServer: 0 });
  t = games(t, 'ABABABABABAB');
  const tbStarter = E.currentServer(t).team;
  t = pts(t, 'AAAAAAA');
  assert.strictEqual(E.currentServer(t).team, 1 - tbStarter);
});
test('Ends change after games 1,3,5 and every 6 tie-break points', () => {
  let s = E.newMatch({ preset: 'bo3' });
  const e0 = s.ends.end1;
  s = games(s, 'A'); assert.notStrictEqual(s.ends.end1, e0);
  s = games(s, 'A'); assert.notStrictEqual(s.ends.end1, e0);
  s = games(s, 'A'); assert.strictEqual(s.ends.end1, e0);
  let t = E.newMatch({ preset: 'bo3' });
  t = games(t, 'ABABABABABAB'); const before = t.ends.end1;
  t = pts(t, 'ABABAB'); assert.notStrictEqual(t.ends.end1, before, 'change after 6 TB points');
});
test('Set 6-3 (odd total) changes ends at set end; then after game 1 of next set again', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = games(s, 'AAABBBAAA'); assert.strictEqual(s.lastEvent.type, 'set'); assert.ok(s.lastEvent.changeEnds);
  s = games(s, 'B'); assert.ok(s.lastEvent.changeEnds);
});
test('Best of 3 match finishes at 2 sets', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = games(s, 'AAAAAA'); s = games(s, 'AAAAAA');
  assert.strictEqual(s.status, 'finished'); assert.strictEqual(s.winner, 0);
  const s2 = E.addPoint(s, 1); assert.strictEqual(s2, s, 'no points after match end');
});
test('Super tie-break to 10 replaces deciding set', () => {
  let s = E.newMatch({ preset: 'bo3stb' });
  s = games(s, 'AAAAAA'); s = games(s, 'BBBBBB');
  assert.ok(s.tiebreak); assert.strictEqual(s.tiebreak.target, 10); assert.strictEqual(s.tiebreak.kind, 'super');
  s = pts(s, 'AAAAAAAAABBBBBBBBB'); assert.strictEqual(s.status, 'playing');
  s = pts(s, 'BB'); assert.strictEqual(s.status, 'finished'); assert.strictEqual(s.winner, 1);
  assert.deepStrictEqual(s.sets[2].tb, [9, 11]);
});
test('Advantage final set: no tie-break at 6-6', () => {
  let s = E.newMatch({ preset: 'bo3', rules: { finalSet: 'advantageSet' } });
  s = games(s, 'AAAAAA'); s = games(s, 'BBBBBB');
  s = games(s, 'ABABABABABAB'); assert.strictEqual(s.tiebreak, null);
  s = games(s, 'AA'); assert.strictEqual(s.status, 'finished'); assert.deepStrictEqual(s.sets[2].games, [8, 6]);
});
test('Mini sets: tie-break at 4-4', () => {
  let s = E.newMatch({ preset: 'mini' });
  s = games(s, 'ABABABAB'); assert.ok(s.tiebreak);
});
test('Tie-break only match (first to 7)', () => {
  let s = E.newMatch({ preset: 'tb7' });
  s = pts(s, 'AAAAAABBBBBB'); assert.strictEqual(s.status, 'playing');
  s = pts(s, 'AA'); assert.strictEqual(s.status, 'finished');
});
test('Open play never finishes', () => {
  let s = E.newMatch({ preset: 'open' });
  for (let i = 0; i < 5; i++) s = games(s, 'AAAAAA');
  assert.strictEqual(s.status, 'playing'); assert.deepStrictEqual(s.setsWon, [5, 0]);
});
test('Service rotates A1,B1,A2,B2 across games', () => {
  let s = E.newMatch({ preset: 'bo3' });
  const seq = [];
  for (let i = 0; i < 5; i++) { const c = E.currentServer(s); seq.push(c.team + ':' + c.player); s = game(s, 0); }
  assert.deepStrictEqual(seq, ['0:0', '1:0', '0:1', '1:1', '0:0']);
});
test('Situation: set point / match point / break point', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = games(s, 'AAAAA'); s = pts(s, s.serve.order[s.serve.idx][0] === 0 ? 'AAA' : 'AAA');
  assert.ok(E.situation(s).some((x) => x.label === 'SET POINT' && x.team === 0));
  let m = E.newMatch({ preset: 'bo3' }); m = games(m, 'AAAAAA'); m = games(m, 'AAAAA'); m = pts(m, 'AAA');
  assert.ok(E.situation(m).some((x) => x.label === 'MATCH POINT'));
  let b = E.newMatch({ preset: 'bo3', firstServer: 0 }); b = pts(b, 'BBB');
  assert.ok(E.situation(b).some((x) => x.label === 'BREAK POINT' && x.team === 1));
});
test('Overrides: set games, server, ends, end match', () => {
  let s = E.newMatch({ preset: 'bo3' });
  s = E.override(s, { op: 'setGames', value: [6, 6] }); assert.ok(s.tiebreak);
  s = E.override(s, { op: 'setServer', team: 1, player: 1 }); assert.deepStrictEqual([E.currentServer(s).team, E.currentServer(s).player], [1, 1]);
  const e = s.ends.end1; s = E.override(s, { op: 'swapEnds' }); assert.notStrictEqual(s.ends.end1, e);
  s = E.override(s, { op: 'endMatch', team: 1 }); assert.strictEqual(s.status, 'finished');
  s = E.override(s, { op: 'resume' }); assert.strictEqual(s.status, 'playing');
});
console.log('Points matches (social formats)');
test('Total points: ends after 24 rallies, draw allowed', () => {
  let s = E.newMatch({ preset: 'custom', rules: { matchType: 'points', pointsMode: 'total', pointsTarget: 24 } });
  for (let i = 0; i < 23; i++) s = E.addPoint(s, i % 2);
  assert.strictEqual(s.status, 'playing'); assert.ok(E.situation(s).some((x) => x.label === 'LAST POINT'));
  s = E.addPoint(s, 1); assert.strictEqual(s.status, 'finished'); assert.deepStrictEqual(s.points, [12, 12]); assert.strictEqual(s.winner, null);
});
test('Total points with deciding point: 12-12 plays one more', () => {
  let s = E.newMatch({ preset: 'custom', rules: { matchType: 'points', pointsMode: 'total', pointsTarget: 24, decidingPoint: true } });
  for (let i = 0; i < 24; i++) s = E.addPoint(s, i % 2);
  assert.strictEqual(s.status, 'playing'); s = E.addPoint(s, 0); assert.strictEqual(s.winner, 0); assert.deepStrictEqual(s.points, [13, 12]);
});
test('First to 21', () => {
  let s = E.newMatch({ preset: 'custom', rules: { matchType: 'points', pointsMode: 'firstTo', pointsTarget: 21 } });
  for (let i = 0; i < 20; i++) s = E.addPoint(s, 1);
  assert.ok(E.situation(s).some((x) => x.label === 'MATCH POINT')); s = E.addPoint(s, 1); assert.strictEqual(s.winner, 1);
});
test('Points: serve passes every 4 points round all 4 players', () => {
  let s = E.newMatch({ preset: 'custom', rules: { matchType: 'points', pointsMode: 'timed', serveEvery: 4 } });
  const seq = []; for (let i = 0; i < 16; i++) { if (i % 4 === 0) { const c = E.currentServer(s); seq.push(c.team + ':' + c.player); } s = E.addPoint(s, 0); }
  assert.deepStrictEqual(seq, ['0:0', '1:0', '0:1', '1:1']); assert.strictEqual(s.status, 'playing');
});
console.log(`\n${passed} tests passed` + (process.exitCode ? ' — FAILURES above' : ''));
