// Connect 4 engine: 49-bit bitboard held as two int32 halves, negamax with
// alpha-beta, transposition table, threat-ordered moves and iterative deepening.
// Runs in a Web Worker (see engineWorkerBoot) or under Node for tests.
function C4Engine() {
  const W = 7, H = 6, SIZE = W * H;
  const MATE = 10000, INF = 30000;

  // Bit index of (col,row) = col*7 + row; row 6 of each column is a sentinel.
  const bit = (i) => [i < 32 ? 1 << i : 0, i >= 32 ? 1 << (i - 32) : 0];
  function maskOf(pred) {
    let lo = 0, hi = 0;
    for (let c = 0; c < W; c++) for (let r = 0; r < H; r++) if (pred(c, r)) {
      const [l, h] = bit(c * 7 + r); lo |= l; hi |= h;
    }
    return [lo, hi];
  }
  const [BL, BH] = maskOf(() => true);
  const [BOTL, BOTH] = maskOf((c, r) => r === 0);
  const [ODDL, ODDH] = maskOf((c, r) => r % 2 === 0);   // rows 1,3,5: good for first player
  const [EVENL, EVENH] = maskOf((c, r) => r % 2 === 1); // rows 2,4,6: good for second player
  const COLMASK = [];
  for (let c = 0; c < W; c++) COLMASK.push(maskOf((cc) => cc === c));
  const CENTER_W = [0, 1, 2, 4, 2, 1, 0];
  const ORDER = [3, 2, 4, 1, 5, 0, 6];

  let RL = 0, RH = 0;
  function shl(lo, hi, k) { RL = lo << k; RH = (hi << k) | (lo >>> (32 - k)); }
  function shr(lo, hi, k) { RL = (lo >>> k) | (hi << (32 - k)); RH = hi >>> k; }
  function pc(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }

  // Empty squares that would complete four for stones (pl,ph). Result in RL/RH.
  function winSpots(pl, ph, ml, mh) {
    let rl, rh, tl, th;
    shl(pl, ph, 1); rl = RL; rh = RH;
    shl(pl, ph, 2); rl &= RL; rh &= RH;
    shl(pl, ph, 3); rl &= RL; rh &= RH;
    for (let i = 0; i < 3; i++) {
      const s = i === 0 ? 7 : i === 1 ? 6 : 8;
      shl(pl, ph, s); tl = RL; th = RH;
      shl(pl, ph, 2 * s); tl &= RL; th &= RH;
      shl(pl, ph, 3 * s); rl |= tl & RL; rh |= th & RH;
      shr(pl, ph, s); rl |= tl & RL; rh |= th & RH;
      shr(pl, ph, s); tl = RL; th = RH;
      shr(pl, ph, 2 * s); tl &= RL; th &= RH;
      shl(pl, ph, s); rl |= tl & RL; rh |= th & RH;
      shr(pl, ph, 3 * s); rl |= tl & RL; rh |= th & RH;
    }
    RL = rl & ~ml & BL; RH = rh & ~mh & BH;
  }

  // Position state: cur = stones of side to move.
  let cl = 0, ch = 0, ml = 0, mh = 0, moves = 0;
  const heights = new Int8Array(W);

  function reset(seq) {
    cl = ch = ml = mh = moves = 0; heights.fill(0);
    for (const c of seq) play(c);
  }
  function play(c) {
    const i = c * 7 + heights[c]++;
    cl ^= ml; ch ^= mh;
    if (i < 32) ml |= 1 << i; else mh |= 1 << (i - 32);
    moves++;
  }
  function undo(c) {
    const i = c * 7 + --heights[c];
    if (i < 32) ml &= ~(1 << i); else mh &= ~(1 << (i - 32));
    cl ^= ml; ch ^= mh;
    moves--;
  }
  function possible() {
    let lo = 0, hi = 0;
    for (let c = 0; c < W; c++) if (heights[c] < H) {
      const i = c * 7 + heights[c];
      if (i < 32) lo |= 1 << i; else hi |= 1 << (i - 32);
    }
    RL = lo; RH = hi;
  }
  function hasBit(lo, hi, c) {
    const i = c * 7 + heights[c];
    return i < 32 ? (lo >>> i) & 1 : (hi >>> (i - 32)) & 1;
  }

  // Static evaluation from the side to move, roughly 100 = one "pawn".
  function evaluate() {
    const ol = cl ^ ml, oh = ch ^ mh;
    winSpots(cl, ch, ml, mh); const al = RL, ah = RH;
    winSpots(ol, oh, ml, mh); const bl = RL, bh = RH;
    const first = (moves & 1) === 0; // side to move is the first player
    const [gl, gh] = first ? [ODDL, ODDH] : [EVENL, EVENH];
    const [xl, xh] = first ? [EVENL, EVENH] : [ODDL, ODDH];
    let s = 18 * (pc(al) + pc(ah) - pc(bl) - pc(bh));
    s += 14 * (pc(al & gl) + pc(ah & gh) - pc(bl & xl) - pc(bh & xh));
    // stacked threats: two of my winning squares on top of each other
    shl(al, ah, 1); s += 45 * (pc(al & RL) + pc(ah & RH));
    shl(bl, bh, 1); s -= 45 * (pc(bl & RL) + pc(bh & RH));
    for (let c = 1; c < 6; c++) {
      const [kl, kh] = COLMASK[c];
      s += 3 * CENTER_W[c] * (pc(cl & kl) + pc(ch & kh) - pc(ol & kl) - pc(oh & kh));
    }
    return s + 4;
  }

  // Transposition table.
  const TT_BITS = 21, TT_SIZE = 1 << TT_BITS;
  const ttKL = new Int32Array(TT_SIZE), ttKH = new Int32Array(TT_SIZE);
  const ttVal = new Int16Array(TT_SIZE), ttDepth = new Int8Array(TT_SIZE);
  const ttFlag = new Int8Array(TT_SIZE), ttMove = new Int8Array(TT_SIZE);
  let kL = 0, kH = 0;
  function key() {
    const s = (cl >>> 0) + (ml >>> 0) + (BOTL >>> 0);
    kL = s >>> 0;
    kH = (ch + mh + BOTH + Math.floor(s / 4294967296)) | 0;
    kL |= 0;
    return Math.imul(kL ^ Math.imul(kH + 0x632be5ab, 0x9e3779b1), 0x85ebca6b) >>> (32 - TT_BITS);
  }
  function clearTT() { ttFlag.fill(0); }
  const EXACT = 1, LOWER = 2, UPPER = 3;
  const toTT = (s, ply) => (s > MATE - 100 ? s + ply : s < -MATE + 100 ? s - ply : s);
  const fromTT = (s, ply) => (s > MATE - 100 ? s - ply : s < -MATE + 100 ? s + ply : s);

  let nodes = 0, deadline = Infinity, aborted = false;

  function negamax(depth, alpha, beta, ply) {
    if ((++nodes & 4095) === 0 && Date.now() > deadline) aborted = true;
    if (aborted) return 0;
    if (moves === SIZE) return 0;

    possible(); const pl = RL, ph = RH;
    winSpots(cl, ch, ml, mh);
    if ((RL & pl) | (RH & ph)) return MATE - (ply + 1);

    winSpots(cl ^ ml, ch ^ mh, ml, mh); const ol = RL, oh = RH;
    let fl = pl & ol, fh = ph & oh;
    let cand_l, cand_h;
    const nForced = pc(fl) + pc(fh);
    if (nForced > 1) return -(MATE - (ply + 2));
    if (nForced === 1) { cand_l = fl; cand_h = fh; } else { cand_l = pl; cand_h = ph; }
    shr(ol, oh, 1); cand_l &= ~RL; cand_h &= ~RH;
    if ((cand_l | cand_h) === 0) return -(MATE - (ply + 2));
    if (moves === SIZE - 2) return 0; // both remaining squares filled without a win

    // mate distance pruning
    const lo = -(MATE - (ply + 2)), hi = MATE - (ply + 3);
    if (alpha < lo) { alpha = lo; if (alpha >= beta) return alpha; }
    if (beta > hi) { beta = hi; if (alpha >= beta) return beta; }

    const single = pc(cand_l) + pc(cand_h) === 1;
    if (single) depth++; // forced moves don't cost depth
    if (depth <= 0) return evaluate();

    const idx = key(), myKL = kL, myKH = kH;
    let ttBest = -1;
    if (ttFlag[idx] && ttKL[idx] === myKL && ttKH[idx] === myKH) {
      ttBest = ttMove[idx];
      if (ttDepth[idx] >= depth) {
        const v = fromTT(ttVal[idx], ply), f = ttFlag[idx];
        if (f === EXACT) return v;
        if (f === LOWER && v >= beta) return v;
        if (f === UPPER && v <= alpha) return v;
      }
    }

    // order: TT move, then by number of winning squares created, then centre
    const list = [], keys = [];
    for (let k = 0; k < W; k++) {
      const c = ORDER[k];
      if (!hasBit(cand_l, cand_h, c)) continue;
      let sc;
      if (c === ttBest) sc = 1000;
      else {
        const i = c * 7 + heights[c];
        let nl = cl, nh = ch;
        if (i < 32) nl |= 1 << i; else nh |= 1 << (i - 32);
        let mml = ml, mmh = mh;
        if (i < 32) mml |= 1 << i; else mmh |= 1 << (i - 32);
        winSpots(nl, nh, mml, mmh);
        sc = (pc(RL) + pc(RH)) * 8 - k;
      }
      let j = list.length;
      while (j > 0 && keys[j - 1] < sc) { list[j] = list[j - 1]; keys[j] = keys[j - 1]; j--; }
      list[j] = c; keys[j] = sc;
    }

    const a0 = alpha;
    let best = -INF, bestMove = list[0];
    for (let n = 0; n < list.length; n++) {
      const c = list[n];
      play(c);
      const s = -negamax(depth - 1, -beta, -alpha, ply + 1);
      undo(c);
      if (aborted) return 0;
      if (s > best) { best = s; bestMove = c; }
      if (s > alpha) alpha = s;
      if (alpha >= beta) break;
    }
    ttKL[idx] = myKL; ttKH[idx] = myKH;
    ttVal[idx] = toTT(best, ply); ttDepth[idx] = depth; ttMove[idx] = bestMove;
    ttFlag[idx] = best <= a0 ? UPPER : best >= beta ? LOWER : EXACT;
    return best;
  }

  function pvFrom(first) {
    const pv = [first], played = [first];
    play(first);
    let won = false;
    for (let n = 0; n < 40 && moves < SIZE; n++) {
      possible(); const pl = RL, ph = RH;
      winSpots(cl, ch, ml, mh);
      let c = -1;
      for (let k = 0; k < W; k++) if (hasBit(RL & pl, RH & ph, k)) { c = k; won = true; break; }
      if (c < 0) {
        const idx = key();
        if (!(ttFlag[idx] && ttKL[idx] === kL && ttKH[idx] === kH)) break;
        c = ttMove[idx];
        if (c < 0 || heights[c] >= H) break;
      }
      pv.push(c); play(c); played.push(c);
      if (won) break;
    }
    for (let i = played.length - 1; i >= 0; i--) undo(played[i]);
    return pv;
  }

  // Iterative deepening at the root, scoring every legal column (multi-PV).
  // onInfo receives {depth, scores[7], best, pv, nodes, nps, ms, solved}.
  function search(seq, opts, onInfo) {
    reset(seq);
    const maxDepth = Math.min(opts.maxDepth || 64, SIZE - moves);
    const start = Date.now();
    deadline = opts.timeMs ? start + opts.timeMs : Infinity;
    aborted = false; nodes = 0;
    if (opts.fresh) clearTT();

    const legal = [];
    for (const c of ORDER) if (heights[c] < H) legal.push(c);
    if (!legal.length) return null;
    possible(); winSpots(cl, ch, ml, mh);
    const winNow = legal.filter((c) => hasBit(RL, RH, c));

    let order = legal.slice(), result = null;
    for (let d = 1; d <= maxDepth; d++) {
      const scores = new Array(W).fill(null);
      for (const c of order) {
        if (winNow.includes(c)) { scores[c] = MATE - 1; continue; }
        play(c);
        const s = -negamax(d - 1, -INF, INF, 1);
        undo(c);
        if (aborted) break;
        scores[c] = s;
      }
      if (aborted) break;
      order.sort((a, b) => scores[b] - scores[a] || ORDER.indexOf(a) - ORDER.indexOf(b));
      const best = order[0];
      const ms = Date.now() - start;
      // a mate at ply p is proven shortest once the nominal depth reaches p
      const solved = d >= SIZE - moves || order.every((c) => Math.abs(scores[c]) > MATE - 100 && MATE - Math.abs(scores[c]) <= d);
      result = { depth: d, scores, best, pv: pvFrom(best), nodes, nps: Math.round(nodes / Math.max(ms, 1) * 1000), ms, solved };
      onInfo && onInfo(result);
      if (solved) break;
      if (opts.timeMs && ms > opts.timeMs * 0.55) break; // next depth would not finish
    }
    return result;
  }

  return { search, MATE, W, H };
}

function engineWorkerBoot() {
  const E = C4Engine();
  self.onmessage = (e) => {
    const { id, moves, opts } = e.data;
    const r = E.search(moves, opts, (info) => self.postMessage({ id, type: "info", info }));
    self.postMessage({ id, type: "done", info: r });
  };
}

if (typeof module !== "undefined") module.exports = { C4Engine };
