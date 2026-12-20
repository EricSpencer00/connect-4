// node docs/test/engine.test.js : engine vs brute force on random late positions, plus speed.
const { C4Engine } = require("../engine.js");
const E = C4Engine(), MATE = E.MATE;

function board(seq) {
  const g = Array.from({ length: 7 }, () => []);
  let won = false;
  seq.forEach((c, i) => { g[c].push(i % 2); if (wins(g, c)) won = true; });
  return { g, won };
}
function wins(g, c) {
  const r = g[c].length - 1, p = g[c][r];
  const at = (x, y) => (x >= 0 && x < 7 && y >= 0 && y < g[x].length ? g[x][y] : -1);
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    let n = 1;
    for (const s of [1, -1]) for (let k = 1; at(c + s * k * dx, r + s * k * dy) === p; k++) n++;
    if (n >= 4) return true;
  }
  return false;
}
// exact negamax score with the engine's mate convention (MATE - ply of winning disc)
function brute(g, n, ply) {
  if (n === 42) return 0;
  let best = -Infinity;
  for (let c = 0; c < 7; c++) if (g[c].length < 6) {
    g[c].push(n % 2);
    const s = wins(g, c) ? MATE - (ply + 1) : -brute(g, n + 1, ply + 1);
    g[c].pop();
    if (s > best) best = s;
  }
  return best;
}
function randomPosition(n) {
  for (;;) {
    const seq = [];
    let ok = true;
    const g = Array.from({ length: 7 }, () => []);
    while (seq.length < n) {
      const open = [0, 1, 2, 3, 4, 5, 6].filter((c) => g[c].length < 6);
      const c = open[Math.floor(Math.random() * open.length)];
      g[c].push(seq.length % 2); seq.push(c);
      if (wins(g, c)) { ok = false; break; }
    }
    if (ok) return seq;
  }
}

let bad = 0;
for (let t = 0; t < 300; t++) {
  const seq = randomPosition(30 + Math.floor(Math.random() * 4));
  const { g } = board(seq);
  const r = E.search(seq, { fresh: true });
  for (let c = 0; c < 7; c++) {
    if (g[c].length >= 6) continue;
    g[c].push(seq.length % 2);
    const want = wins(g, c) ? MATE - 1 : -brute(g, seq.length + 1, 1);
    g[c].pop();
    // the engine only promises exactness for wins/losses and sign of draws
    const got = r.scores[c];
    const same = Math.abs(want) > MATE - 100 ? got === want : Math.abs(got) < MATE - 100;
    if (!same) { bad++; if (bad < 5) console.log("MISMATCH", seq.join(""), c, want, got); }
  }
}
console.log(bad ? `FAIL ${bad} column scores wrong` : "ok: 300 late positions match brute force");

for (const ms of [1000, 2000]) {
  const r = E.search([], { timeMs: ms, fresh: true });
  console.log(`start, ${ms}ms: depth ${r.depth} best ${"abcdefg"[r.best]} nodes ${r.nodes} nps ${r.nps}`, r.scores.join(" "));
}
const mid = [3, 3, 3, 3, 2, 4, 2, 2, 4, 4];
const r = E.search(mid, { timeMs: 1500, fresh: true });
console.log(`mid: depth ${r.depth} best ${"abcdefg"[r.best]} nps ${r.nps} solved ${r.solved}`, r.scores.join(" "));
process.exit(bad ? 1 : 0);
