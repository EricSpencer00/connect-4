"use strict";
const MATE = 10000;
const FILES = "abcdefg";
const NAMES = ["Red", "Amber"];
// level: [max depth, time ms, randomness]
const LEVELS = { 1: [1, 0, 160], 2: [2, 0, 110], 3: [4, 0, 70], 4: [6, 0, 45], 5: [8, 0, 25], 6: [12, 600, 10], 7: [64, 1000, 0], 8: [64, 2500, 0] };
const BOOK = { "": 3, "3": 3 };
const PONDER_MS = 5000, ANALYSIS_MS = 15000;

const $ = (id) => document.getElementById(id);

/* ---------------- engine worker ---------------- */
class Engine {
  constructor() { this.spawn(); }
  spawn() {
    const src = `${C4Engine.toString()}\n(${engineWorkerBoot.toString()})()`;
    this.worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    this.worker.onmessage = (e) => this.onMessage(e.data);
    this.job = null;
  }
  onMessage({ id, type, info }) {
    const job = this.job;
    if (!job || job.id !== id) return;
    if (type === "info") { job.last = info; job.onInfo(info); }
    else { this.job = null; job.resolve(info || job.last); }
  }
  go(moves, opts, onInfo = () => {}) {
    this.stop();
    return new Promise((resolve) => {
      const id = Math.random();
      this.job = { id, onInfo, resolve, last: null };
      this.worker.postMessage({ id, moves, opts });
    });
  }
  stop() {
    if (!this.job) return;
    const job = this.job;
    this.worker.terminate();
    this.spawn();
    job.resolve(null);
  }
}

/* ---------------- rules ---------------- */
function winLine(g, c) {
  const r = g[c].length - 1, p = g[c][r];
  const at = (x, y) => (x >= 0 && x < 7 && y >= 0 && y < g[x].length ? g[x][y] : -1);
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const cells = [[c, r]];
    for (const s of [1, -1]) for (let k = 1; at(c + s * k * dx, r + s * k * dy) === p; k++) cells.push([c + s * k * dx, r + s * k * dy]);
    if (cells.length >= 4) return cells;
  }
  return null;
}
function outcome(moves) {
  const g = Array.from({ length: 7 }, () => []);
  for (let i = 0; i < moves.length; i++) {
    g[moves[i]].push(i % 2);
    const line = winLine(g, moves[i]);
    if (line) return { winner: i % 2, line, ply: i + 1 };
  }
  return moves.length === 42 ? { winner: -1, line: [], ply: 42 } : null;
}
const legal = (moves, c) => moves.filter((m) => m === c).length < 6;

/* ---------------- notation and scores ---------------- */
function notate(moves, from, seq) {
  const h = new Array(7).fill(0);
  for (let i = 0; i < from; i++) h[moves[i]]++;
  return seq.map((c) => FILES[c] + ++h[c]);
}
function numbered(ply, sans) {
  let out = "";
  sans.forEach((s, i) => {
    const p = ply + i;
    if (p % 2 === 0) out += `${p / 2 + 1}. `;
    else if (i === 0) out += `${(p - 1) / 2 + 1}… `;
    out += s + " ";
  });
  return out.trim();
}
const isMate = (s) => Math.abs(s) > MATE - 100;
// score from the side to move -> label; mates as #N (winner's moves)
function label(s, signed = true) {
  if (s == null) return "";
  if (isMate(s)) {
    const n = s > 0 ? (MATE - s + 1) / 2 : (MATE + s) / 2;
    return (s > 0 ? "#" : "#-") + n;
  }
  const v = (s / 100).toFixed(1);
  return signed && s > 0 ? "+" + v : v === "-0.0" ? "0.0" : v;
}
const winPct = (s) => (isMate(s) ? (s > 0 ? 100 : 0) : 100 / (1 + Math.exp(-s / 120)));
const bestOf = (scores) => Math.max(...scores.filter((s) => s != null));

function classify(scores, c) {
  if (!scores || scores[c] == null) return null;
  const vals = scores.filter((s) => s != null);
  const best = bestOf(scores), played = scores[c];
  const drop = Math.max(0, winPct(best) - winPct(played));
  const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
  let cls = "best", glyph = "";
  if (drop < 0.5) {
    const sorted = vals.map(winPct).sort((a, b) => b - a);
    const gap = sorted.length > 1 ? sorted[0] - sorted[1] : 0;
    if (isMate(played) && played > 0 && gap >= 50) { cls = "brilliant"; glyph = "!!"; }
    else if (gap >= 20) { cls = "great"; glyph = "!"; }
  } else if (drop < 10) cls = "good";
  else if (drop < 20) { cls = "inacc"; glyph = "?!"; }
  else if (drop < 30) { cls = "mistake"; glyph = "?"; }
  else { cls = "blunder"; glyph = "??"; }
  return { cls, glyph, acc };
}

/* ---------------- sound ---------------- */
let audio;
function clack(strength = 1) {
  try {
    audio = audio || new AudioContext();
    const t = audio.currentTime, len = 0.09;
    const buf = audio.createBuffer(1, audio.sampleRate * len, audio.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 6);
    const src = audio.createBufferSource(); src.buffer = buf;
    const bp = audio.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1400; bp.Q.value = 2.5;
    const g = audio.createGain(); g.gain.value = 0.35 * strength;
    src.connect(bp).connect(g).connect(audio.destination); src.start(t);
    const o = audio.createOscillator(); o.frequency.setValueAtTime(190, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.08);
    const og = audio.createGain(); og.gain.setValueAtTime(0.25 * strength, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og).connect(audio.destination); o.start(t); o.stop(t + 0.12);
  } catch (_) { /* audio unavailable */ }
}

/* ---------------- board drawing ---------------- */
function drawFront() {
  let holes = "", rims = "";
  for (let c = 0; c < 7; c++) for (let r = 0; r < 6; r++) {
    const x = 80 + c * 100, y = 80 + r * 100;
    holes += `M${x - 41} ${y}a41 41 0 1 0 82 0a41 41 0 1 0 -82 0Z`;
    rims += `<circle cx="${x}" cy="${y}" r="42.5" fill="none" stroke="url(#rim)" stroke-width="4"/>`;
  }
  const d = `M21 0H739A21 21 0 0 1 760 21V639A21 21 0 0 1 739 660H21A21 21 0 0 1 0 639V21A21 21 0 0 1 21 0Z${holes}`;
  document.querySelector(".front").innerHTML = `
  <svg viewBox="0 0 760 660" aria-hidden="true">
    <defs>
      <linearGradient id="oak" x1="0" y1="0" x2="0.25" y2="1">
        <stop offset="0" stop-color="#e9a65a"/><stop offset=".5" stop-color="#cf8a40"/><stop offset="1" stop-color="#a9642a"/>
      </linearGradient>
      <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#5a2c0c"/><stop offset=".5" stop-color="#8a4c1c"/><stop offset="1" stop-color="#ffd7a0"/>
      </linearGradient>
      <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/>
      </linearGradient>
      <filter id="grain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.004 0.07" numOctaves="4" seed="9"/>
        <feColorMatrix values="0 0 0 0 .32  0 0 0 0 .14  0 0 0 0 .03  0 0 0 1.8 -.62"/>
        <feComposite in2="SourceAlpha" operator="in"/>
      </filter>
    </defs>
    <path d="${d}" fill="url(#oak)" fill-rule="evenodd"/>
    <path d="${d}" fill="#000" fill-rule="evenodd" filter="url(#grain)"/>
    <path d="${d}" fill="url(#sheen)" fill-rule="evenodd"/>
    ${rims}
    <rect x="2" y="2" width="756" height="656" rx="20" fill="none" stroke="#ffd9a6" stroke-opacity=".55" stroke-width="3"/>
    <rect x="1" y="1" width="758" height="658" rx="21" fill="none" stroke="#3b1d08" stroke-width="2"/>
  </svg>`;
}

function discEl(c, r, p) {
  const el = document.createElement("div");
  el.className = `disc p${p}`;
  el.style.left = `${((40 + c * 100) / 760) * 100}%`;
  el.style.top = `${((40 + (5 - r) * 100) / 660) * 100}%`;
  el.dataset.cell = `${c},${r}`;
  return el;
}

/* ---------------- app state ---------------- */
const engine = new Engine();
const S = {
  moves: [], view: 0, human: 0, level: 8, analysis: false, hint: false,
  ann: {},      // ply -> {scores, depth}: analysis of the position after `ply` moves
  meta: {},     // ply index i -> classification of moves[i]
  shown: null,  // engine info shown on the plaque, with the ply it belongs to
  busy: false, token: 0, hover: -1,
};

function load() {
  try {
    const p = JSON.parse(localStorage.getItem("c4prefs") || "{}");
    if (p.level) S.level = p.level;
    if (p.side != null) S.side = p.side;
  } catch (_) { /* ignore */ }
  S.side = S.side ?? "0";
}
function save() { localStorage.setItem("c4prefs", JSON.stringify({ level: S.level, side: S.side })); }

const toMove = (ply) => ply % 2;
const over = () => outcome(S.moves);
const engineTurn = () => !S.analysis && !over() && toMove(S.moves.length) !== S.human;

/* ---------------- rendering ---------------- */
function renderBoard(animatePly = -1) {
  const box = $("discs");
  box.textContent = "";
  const seq = S.moves.slice(0, S.view);
  const res = outcome(seq);
  const winCells = new Set((res?.line || []).map(([c, r]) => `${c},${r}`));
  const h = new Array(7).fill(0);
  seq.forEach((c, i) => {
    const r = h[c]++;
    const el = discEl(c, r, i % 2);
    if (i === seq.length - 1) el.classList.add("last");
    if (winCells.has(`${c},${r}`)) el.classList.add("win");
    box.appendChild(el);
    if (i === animatePly) {
      const fall = ((40 + (5 - r) * 100 + 90) / 80) * 100;
      el.animate([
        { transform: `translateY(-${fall}%)`, easing: "cubic-bezier(.55,0,1,.45)" },
        { transform: "translateY(0)", offset: 0.72, easing: "cubic-bezier(0,.5,.5,1)" },
        { transform: "translateY(-9%)", offset: 0.86, easing: "cubic-bezier(.5,0,1,.5)" },
        { transform: "translateY(0)" },
      ], { duration: 300 + (6 - r) * 45 });
      setTimeout(() => clack(0.6 + (6 - r) * 0.07), (300 + (6 - r) * 45) * 0.72);
    }
  });
  renderCols();
}

function canHumanDrop() {
  if (over() && S.view === S.moves.length) return false;
  if (S.analysis) return !outcome(S.moves.slice(0, S.view));
  return !over() && toMove(S.moves.length) === S.human && !S.busy;
}

function renderCols() {
  const seq = S.moves.slice(0, S.view);
  const can = canHumanDrop();
  [...$("cols").children].forEach((b, c) => { b.disabled = !can || !legal(seq, c); });
  renderHints();
}

function renderHints() {
  const seq = S.moves.slice(0, S.view);
  const side = toMove(seq.length);
  const ann = S.ann[seq.length];
  const show = (S.analysis || (S.hint && S.view === S.moves.length)) && ann && !outcome(seq);
  const best = show ? bestOf(ann.scores) : null;
  [...$("hints").children].forEach((slot, c) => {
    const ghost = slot.querySelector(".ghost");
    ghost.className = `ghost p${side}`;
    slot.classList.toggle("hover", S.hover === c && canHumanDrop() && legal(seq, c));
    slot.querySelectorAll(".chip-eval,.arrow").forEach((n) => n.remove());
    if (show && ann.scores[c] != null) {
      const s = ann.scores[c];
      const chip = document.createElement("span");
      chip.className = "chip-eval" + (s === best ? " best" : isMate(s) && s < 0 ? " lose" : "");
      chip.textContent = label(s);
      slot.appendChild(chip);
      if (s === best && S.hover !== c) { const a = document.createElement("span"); a.className = "arrow"; slot.appendChild(a); }
    }
  });
}

function renderPlaque() {
  const sh = S.shown;
  if (!sh) { $("engEval").textContent = "0.0"; $("engStats").innerHTML = ""; $("engPv").textContent = ""; renderBar(0); return; }
  const { info, ply } = sh;
  if (sh.book) {
    $("engEval").textContent = "book";
    $("engStats").innerHTML = "";
    $("engPv").textContent = numbered(ply, notate(S.moves, ply, [sh.move]));
    return;
  }
  const s = info.scores[info.best];
  const red = ply % 2 === 0 ? s : -s;
  $("engEval").textContent = label(red);
  const kn = info.nodes >= 1e6 ? (info.nodes / 1e6).toFixed(1) + "M" : Math.round(info.nodes / 1e3) + "k";
  $("engStats").innerHTML = `depth ${info.depth}${info.solved ? " ✓" : ""}<br>${kn} nodes · ${(info.nps / 1e6).toFixed(1)}M/s`;
  $("engPv").textContent = numbered(ply, notate(S.moves, ply, info.pv));
  renderBar(red);
}

function renderBar(red) {
  const bar = $("evalbar"), bottom = S.analysis ? 0 : S.human;
  let pct = winPct(red); // red share
  bar.classList.toggle("flip", bottom === 1);
  $("evalfill").style.height = `${pct}%`;
  const bottomShare = bottom === 0 ? pct : 100 - pct;
  bar.classList.toggle("top", bottomShare < 50);
  $("evaltext").textContent = label(Math.abs(red), false).replace("#-", "#");
}

function renderSheet() {
  const ol = $("moves");
  ol.textContent = "";
  const sans = notate(S.moves, 0, S.moves);
  for (let i = 0; i < S.moves.length; i += 2) {
    const li = document.createElement("li");
    for (let j = i; j < Math.min(i + 2, S.moves.length); j++) {
      const sp = document.createElement("span");
      sp.className = `mv p${j % 2}` + (j + 1 === S.view ? " cur" : "");
      const m = S.meta[j];
      sp.innerHTML = `<span class="dot"></span>${sans[j]}${m && m.glyph ? `<span class="g ${m.cls}">${m.glyph}</span>` : ""}`;
      sp.onclick = () => goto(j + 1);
      li.appendChild(sp);
    }
    ol.appendChild(li);
  }
  const cur = ol.querySelector(".cur");
  if (cur) cur.scrollIntoView({ block: "nearest" });
  renderReview();
}

function renderReview() {
  const box = $("review");
  const res = over();
  if (!res) { box.hidden = true; return; }
  const rows = [0, 1].map((p) => {
    const ms = Object.entries(S.meta).filter(([i]) => i % 2 === p).map(([, m]) => m).filter(Boolean);
    const acc = ms.length ? ms.reduce((a, m) => a + m.acc, 0) / ms.length : null;
    const n = (k) => ms.filter((m) => m.cls === k).length;
    const who = S.analysis ? NAMES[p] : p === S.human ? "You" : "Engine";
    return `<tr><td>${who}</td><td class="acc">${acc == null ? "–" : acc.toFixed(1)}</td><td>${n("inacc")}</td><td>${n("mistake")}</td><td>${n("blunder")}</td></tr>`;
  });
  box.innerHTML = `<table><tr><td></td><td>Accuracy</td><td class="g inacc">?!</td><td class="g mistake">?</td><td class="g blunder">??</td></tr>${rows.join("")}</table>`;
  box.hidden = false;
}

function renderStatus() {
  const st = $("status"), res = over();
  st.classList.remove("thinking");
  if (res) {
    const score = res.winner === 0 ? "1–0" : res.winner === 1 ? "0–1" : "½–½";
    const text = res.winner < 0 ? "Draw" : S.analysis ? `${NAMES[res.winner]} wins` : res.winner === S.human ? "You win" : "Engine wins";
    st.innerHTML = `<span class="result">${score}</span>${text}`;
  } else if (S.analysis) st.textContent = `${NAMES[toMove(S.view)]} to move`;
  else if (engineTurn()) { st.textContent = "Engine thinking"; st.classList.add("thinking"); }
  else st.textContent = "Your move";
  $("btnBack").disabled = !S.moves.length;
  $("btnHint").disabled = S.analysis || !!res || engineTurn();
  $("btnHint").classList.toggle("on", S.hint);
  $("btnAnalyse").classList.toggle("on", S.analysis);
  $("btnPrev").disabled = S.view === 0;
  $("btnNext").disabled = S.view === S.moves.length;
}

function renderAll(animatePly) {
  renderBoard(animatePly);
  renderPlaque();
  renderSheet();
  renderStatus();
}

/* ---------------- flow ---------------- */
function push(c) {
  const ply = S.moves.length;
  S.meta[ply] = classify(S.ann[ply]?.scores, c);
  S.moves.push(c);
  S.view = S.moves.length;
  S.hint = false;
  renderAll(ply);
}

function humanDrop(c) {
  if (S.analysis) {
    if (outcome(S.moves.slice(0, S.view)) || !legal(S.moves.slice(0, S.view), c)) return;
    if (S.view < S.moves.length) {
      S.moves.length = S.view;
      for (const k of Object.keys(S.meta)) if (+k >= S.view) delete S.meta[k];
    }
    push(c);
    return next();
  }
  if (S.view !== S.moves.length) { goto(S.moves.length); return; }
  if (!canHumanDrop() || !legal(S.moves, c)) return;
  engine.stop();
  push(c);
  next();
}

function storeAnn(ply, info) {
  if (info && (!S.ann[ply] || S.ann[ply].depth <= info.depth || info.solved)) S.ann[ply] = { scores: info.scores, depth: info.depth };
}

async function next() {
  const token = ++S.token;
  const ply = S.moves.length;
  renderStatus();
  if (S.analysis) return analyse(token);
  if (over()) { engine.stop(); return; }

  if (engineTurn()) {
    S.busy = true; renderCols();
    const started = Date.now();
    const book = S.level >= 6 ? BOOK[S.moves.join("")] : undefined;
    let move;
    if (book !== undefined) {
      await sleep(450);
      if (token !== S.token) return;
      move = book;
      S.shown = { book: true, move, ply };
      renderPlaque();
    } else {
      const [maxDepth, timeMs, temp] = LEVELS[S.level];
      const info = await engine.go(S.moves, { maxDepth, timeMs }, (inf) => {
        if (token !== S.token) return;
        storeAnn(ply, inf);
        S.shown = { info: inf, ply }; renderPlaque();
      });
      if (token !== S.token || !info) return;
      storeAnn(ply, info);
      S.shown = { info, ply }; renderPlaque();
      move = pick(info.scores, temp);
      const wait = 350 - (Date.now() - started);
      if (wait > 0) await sleep(wait);
      if (token !== S.token) return;
    }
    S.busy = false;
    push(move);
    return next();
  }

  // human to move: ponder quietly so hints and move grading are ready
  if (S.ann[ply]?.depth >= 30) return;
  const info = await engine.go(S.moves, { timeMs: PONDER_MS }, (inf) => {
    if (token !== S.token) return;
    storeAnn(ply, inf);
    if (S.hint) renderHints();
  });
  if (token === S.token) { storeAnn(ply, info); renderHints(); }
}

async function analyse(token) {
  const ply = S.view, seq = S.moves.slice(0, ply);
  renderAll();
  if (outcome(seq)) { engine.stop(); return; }
  await engine.go(seq, { timeMs: ANALYSIS_MS }, (inf) => {
    if (token !== S.token) return;
    storeAnn(ply, inf);
    S.shown = { info: inf, ply };
    renderPlaque(); renderHints();
  });
}

function pick(scores, temp) {
  const cand = scores.map((s, c) => [s, c]).filter(([s]) => s != null);
  const best = Math.max(...cand.map(([s]) => s));
  if (!temp) return cand.find(([s]) => s === best)[1];
  const clip = (s) => Math.max(-3000, Math.min(3000, s));
  const w = cand.map(([s]) => Math.exp((clip(s) - clip(best)) / temp));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < cand.length; i++) if ((r -= w[i]) <= 0) return cand[i][1];
  return cand[0][1];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function goto(v) {
  S.view = Math.max(0, Math.min(S.moves.length, v));
  if (S.analysis) { S.token++; next(); return; }
  renderBoard(); renderSheet(); renderStatus();
}

function newGame(side, level) {
  engine.stop();
  S.level = level;
  S.side = side;
  S.human = side === "r" ? (Math.random() < 0.5 ? 0 : 1) : +side;
  S.moves = []; S.view = 0; S.ann = {}; S.meta = {}; S.shown = null; S.hint = false; S.busy = false;
  S.analysis = false;
  save();
  renderAll();
  next();
}

function takeback() {
  if (!S.moves.length) return;
  engine.stop(); S.busy = false;
  if (S.analysis) S.moves.length = Math.max(0, S.view - 1);
  else {
    S.moves.pop();
    while (S.moves.length && toMove(S.moves.length) !== S.human) S.moves.pop();
  }
  for (const k of Object.keys(S.meta)) if (+k >= S.moves.length) delete S.meta[k];
  S.view = S.moves.length; S.hint = false;
  S.shown = null;
  renderAll();
  next();
}

function toggleAnalysis() {
  S.analysis = !S.analysis;
  engine.stop(); S.busy = false;
  if (!S.analysis) S.view = S.moves.length;
  renderAll();
  next();
}

/* ---------------- wiring ---------------- */
function setup() {
  drawFront();
  for (let c = 0; c < 7; c++) {
    const slot = document.createElement("div");
    slot.className = "slot";
    slot.innerHTML = `<div class="ghost"></div>`;
    slot.onclick = () => humanDrop(c);
    $("hints").appendChild(slot);
    const b = document.createElement("button");
    b.setAttribute("aria-label", `Drop in ${FILES[c]}`);
    b.onclick = () => humanDrop(c);
    b.onmouseenter = () => { S.hover = c; renderHints(); };
    b.onmouseleave = () => { S.hover = -1; renderHints(); };
    $("cols").appendChild(b);
  }

  const dlg = $("newDialog");
  $("btnNew").onclick = () => {
    dlg.querySelector(`input[name=side][value="${S.side}"]`).checked = true;
    $("levelIn").value = S.level; $("levelOut").textContent = S.level;
    dlg.showModal();
  };
  $("levelIn").oninput = (e) => { $("levelOut").textContent = e.target.value; };
  dlg.addEventListener("close", () => {
    if (dlg.returnValue !== "ok") return;
    const f = new FormData(dlg.querySelector("form"));
    newGame(f.get("side"), +f.get("level"));
  });
  $("btnBack").onclick = takeback;
  $("btnHint").onclick = () => { S.hint = !S.hint; renderHints(); renderStatus(); };
  $("btnAnalyse").onclick = toggleAnalysis;
  $("btnPrev").onclick = () => goto(S.view - 1);
  $("btnNext").onclick = () => goto(S.view + 1);

  document.addEventListener("keydown", (e) => {
    if (dlg.open || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key >= "1" && e.key <= "7") humanDrop(+e.key - 1);
    else if (e.key === "ArrowLeft") goto(S.view - 1);
    else if (e.key === "ArrowRight") goto(S.view + 1);
    else if (e.key === "Home") goto(0);
    else if (e.key === "End") goto(S.moves.length);
    else if (e.key === "h" && !$("btnHint").disabled) $("btnHint").click();
    else if (e.key === "a") toggleAnalysis();
    else if (e.key === "u" || e.key === "Backspace") takeback();
    else if (e.key === "n") $("btnNew").click();
    else return;
    e.preventDefault();
  });

  load();
  newGame(S.side, S.level);
}

setup();
