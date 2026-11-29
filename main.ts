// Cube Solver — my own two-phase Rubik's Cube solver.
// Written from scratch in this session from the published Kociemba
// two-phase algorithm. No code is copied from the kit's baseline or
// starter: the move tables below are the competition's own published
// cube definition (facelet order and the six face turns), everything
// else — coordinates, pruning tables, search — is my own.
//
// Contract: node /bot/main.ts reads /input/i001..i010/cube.txt
// (54-letter facelet strings) and writes /output/<id>/solution.txt
// for each, one run, deterministic, no clock, no network.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const FACES = 'URFDLB';

// The six face turns, as cubie permutations and orientation deltas.
// Semantics (the kit's cube model): applying a turn to a state gives
// newCp[to] = cp[turn.cp[to]], newCo[to] = (co[turn.cp[to]] + turn.co[to]) % 3,
// and likewise for edges. Corners URF UFL ULB UBR DFR DLF DBL DRB;
// edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet tables for the facelet string <-> cubie conversion.
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube state: { cp, co, ep, eo }.
function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

// Compose two turns (apply a, then b) in destination semantics.
function composeTurn(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY_TURN = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter).
const MOVE = [];
for (let face = 0; face < 6; face++) {
  let rep = IDENTITY_TURN;
  for (let p = 0; p < 3; p++) {
    rep = composeTurn(rep, BASIC[face]);
    MOVE.push(rep);
  }
}
function applyMove(s, m) {
  const r = MOVE[m];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = s.cp[r.cp[i]]; co[i] = (s.co[r.cp[i]] + r.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = s.ep[r.ep[i]]; eo[i] = (s.eo[r.ep[i]] + r.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}
function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}
function fromFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === str[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    s.cp[i] = j; s.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    s.ep[i] = j; s.eo[i] = o;
  }
  if (toFacelets(s) !== str) return null;
  return s;
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- Coordinates (factorial / combinatorial number systems) ----
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
function permEncode(a) {
  const n = a.length;
  let c = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) smaller++;
    c = c * (n - i) + smaller;
  }
  return c;
}
function permDecode(c, n) {
  const a = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (c / f) | 0;
    c = c % f;
    a[i] = avail[idx];
    avail.splice(idx, 1);
  }
  return a;
}
function twistEncode(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function twistDecode(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipEncode(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * POW2[10 - i];
  return f;
}
function flipDecode(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// Slice coordinate: rank of the 4 E-slice edge positions (0..494). Solved = 494.
function sliceEncode(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return BINOM[p[3]][4] + BINOM[p[2]][3] + BINOM[p[1]][2] + BINOM[p[0]][1];
}
function sliceDecode(s) {
  let p3 = 11; while (BINOM[p3][4] > s) p3--;
  s -= BINOM[p3][4];
  let p2 = p3 - 1; while (BINOM[p2][3] > s) p2--;
  s -= BINOM[p2][3];
  let p1 = p2 - 1; while (BINOM[p1][2] > s) p1--;
  s -= BINOM[p1][2];
  let p0 = p1 - 1; while (BINOM[p0][1] > s) p0--;
  const ep = new Array(12);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  const slots = [p0, p1, p2, p3];
  let ri = 0;
  for (let i = 0; i < 12; i++) {
    if (slots.includes(i)) ep[i] = 8 + slots.indexOf(i);
    else ep[i] = rest[ri++];
  }
  return ep;
}
function cpEncode(cp) { return permEncode(cp); }
function epUDEncode(ep) { return permEncode(ep.slice(0, 8)); }
function epEEncode(ep) { return permEncode(ep.slice(8, 12).map((v) => v - 8)); }

// ---- Move tables over coordinates (built once at startup) ----
function buildCoordMoveTables() {
  const twistMove = []; const flipMove = []; const sliceMove = [];
  const cpMove = []; const epUDMove = []; const epEMove = [];
  for (let m = 0; m < 18; m++) {
    const tw = new Uint16Array(2187); const fl = new Uint16Array(2048); const sl = new Uint16Array(495);
    for (let t = 0; t < 2187; t++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: twistDecode(t), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      tw[t] = twistEncode(applyMove(s, m).co);
    }
    for (let f = 0; f < 2048; f++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: flipDecode(f) };
      fl[f] = flipEncode(applyMove(s, m).eo);
    }
    for (let s0 = 0; s0 < 495; s0++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: sliceDecode(s0), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      sl[s0] = sliceEncode(applyMove(s, m).ep);
    }
    // Phase-2 tables: only G1 states are decoded, only G1 moves are used on them.
    const cpT = new Uint16Array(40320); const eudT = new Uint16Array(40320); const eeT = new Uint16Array(24);
    for (let c = 0; c < 40320; c++) {
      const s = { cp: permDecode(c, 8), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      cpT[c] = permEncode(applyMove(s, m).cp);
    }
    for (let c = 0; c < 40320; c++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: permDecode(c, 8).concat([8, 9, 10, 11]), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      eudT[c] = permEncode(applyMove(s, m).ep.slice(0, 8));
    }
    for (let c = 0; c < 24; c++) {
      const s = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7].concat(permDecode(c, 4).map((v) => v + 8)), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      eeT[c] = permEncode(applyMove(s, m).ep.slice(8, 12).map((v) => v - 8));
    }
    twistMove.push(tw); flipMove.push(fl); sliceMove.push(sl);
    cpMove.push(cpT); epUDMove.push(eudT); epEMove.push(eeT);
  }
  return { twistMove, flipMove, sliceMove, cpMove, epUDMove, epEMove };
}

// ---- Pruning tables (BFS from the goal; exact distances in each projection) ----
function buildPrune(next, size, goal, moves) {
  const p = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let head = 0; let tail = 0;
  p[goal] = 0; q[tail++] = goal;
  while (head < tail) {
    const cur = q[head++];
    const d = p[cur] + 1;
    for (let i = 0; i < moves.length; i++) {
      const nx = next(moves[i], cur);
      if (p[nx] === -1) { p[nx] = d; q[tail++] = nx; }
    }
  }
  return p;
}

const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const ALL_MOVES = [];
for (let i = 0; i < 18; i++) ALL_MOVES.push(i);
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of face f
const SLICE_SOLVED = 494;

let T = null; // tables, built once
function buildTables() {
  const c = buildCoordMoveTables();
  const twistP = buildPrune((m, x) => c.twistMove[m][x], 2187, 0, ALL_MOVES);
  const flipP = buildPrune((m, x) => c.flipMove[m][x], 2048, 0, ALL_MOVES);
  const sliceP = buildPrune((m, x) => c.sliceMove[m][x], 495, SLICE_SOLVED, ALL_MOVES);
  const cpP = buildPrune((m, x) => c.cpMove[m][x], 40320, 0, G1_MOVES);
  const edgeP = buildPrune((m, x) => {
    const u = (x / 24) | 0; const e = x % 24;
    return c.epUDMove[m][u] * 24 + c.epEMove[m][e];
  }, 40320 * 24, 0, G1_MOVES);
  // Combined phase-1 tables (slice x twist, slice x flip): much tighter
  // bounds than the separate tables, so phase-1 IDA* stays small.
  const sliceTwistP = buildPrune((m, x) => {
    const s = (x / 2187) | 0; const t = x % 2187;
    return c.sliceMove[m][s] * 2187 + c.twistMove[m][t];
  }, 495 * 2187, SLICE_SOLVED * 2187, ALL_MOVES);
  const sliceFlipP = buildPrune((m, x) => {
    const s = (x / 2048) | 0; const f = x % 2048;
    return c.sliceMove[m][s] * 2048 + c.flipMove[m][f];
  }, 495 * 2048, SLICE_SOLVED * 2048, ALL_MOVES);
  // Combined phase-2 table over (corner perm, E-edge perm): captures the
  // interaction the separate tables miss, so phase-2 IDA* stays smaller.
  const cpEpP = buildPrune((m, x) => {
    const cc = (x / 24) | 0; const ee = x % 24;
    return c.cpMove[m][cc] * 24 + c.epEMove[m][ee];
  }, 40320 * 24, 0, G1_MOVES);
  T = { ...c, twistP, flipP, sliceP, cpP, edgeP, sliceTwistP, sliceFlipP, cpEpP };
}
function phase1Heuristic(t, f, s) {
  const a = T.sliceTwistP[s * 2187 + t];
  const b = T.sliceFlipP[s * 2048 + f];
  return a > b ? a : b;
}
function edgeNext(m, e) {
  return T.epUDMove[m][(e / 24) | 0] * 24 + T.epEMove[m][e % 24];
}
function phase2Heuristic(cp, e) {
  let h = T.cpP[cp];
  const he = T.edgeP[e];
  if (he > h) h = he;
  const hc = T.cpEpP[cp * 24 + (e % 24)];
  if (hc > h) h = hc;
  return h;
}

// ---- IDA* search ----
// Phase 1: reach twist=0, flip=0, slice=494. Collects up to `collect` solutions
// at the minimal depth at or above `minDepth`. Returns { sols, aborted, nodes }.
function phase1Search(t0, f0, s0, collect, nodeCap, minDepth, reverse) {
  let nodes = 0;
  let aborted = false;
  const sols = [];
  const path = [];
  function dfs(t, f, s, depth, prev) {
    if (sols.length >= collect || aborted) return;
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    const h = phase1Heuristic(t, f, s);
    if (h === 0) { sols.push(path.slice()); return; }
    if (depth === 0 || h > depth) return;
    for (let i = 0; i < 18; i++) {
      const m = reverse ? 17 - i : i;
      const face = (m / 3) | 0;
      if (face === prev) continue;
      if (prev >= 0 && OPP[prev] === face && face < prev) continue;
      path.push(m);
      dfs(T.twistMove[m][t], T.flipMove[m][f], T.sliceMove[m][s], depth - 1, face);
      path.pop();
      if (sols.length >= collect || aborted) return;
    }
  }
  const h0 = phase1Heuristic(t0, f0, s0);
  for (let d = Math.max(h0, minDepth || 0); d <= 12; d++) {
    dfs(t0, f0, s0, d, -1);
    if (sols.length > 0) return { sols, aborted, nodes };
    if (aborted) break;
  }
  return { sols, aborted, nodes };
}

// Phase 2: from a G1 state, reach cp=0, edge=0 with G1 moves only.
// Returns the minimal-depth solution, or null.
function phase2Search(cp0, e0, nodeCap) {
  let nodes = 0;
  let aborted = false;
  let sol = null;
  const path = [];
  function dfs(cp, e, depth, prev) {
    if (sol || aborted) return;
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    const h = phase2Heuristic(cp, e);
    if (h === 0) { sol = path.slice(); return; }
    if (depth === 0 || h > depth) return;
    for (let i = 0; i < G1_MOVES.length; i++) {
      const m = G1_MOVES[i];
      const face = (m / 3) | 0;
      if (face === prev) continue;
      if (prev >= 0 && OPP[prev] === face && face < prev) continue;
      path.push(m);
      dfs(T.cpMove[m][cp], edgeNext(m, e), depth - 1, face);
      path.pop();
      if (sol || aborted) return;
    }
  }
  const h0 = phase2Heuristic(cp0, e0);
  for (let d = h0; d <= 18; d++) {
    dfs(cp0, e0, d, -1);
    if (sol) return { sol, aborted, nodes };
    if (aborted) break;
  }
  return { sol, aborted, nodes };
}

// Solve one scrambled cube state; returns the move list (numbers).
function solveCube(start) {
  const t0 = twistEncode(start.co);
  const f0 = flipEncode(start.eo);
  const s0 = sliceEncode(start.ep);
  const budget = { nodes: 0 };
  const P2_BUDGET = 60000000; // deterministic node budget across candidates
  let best = null;
  const consider = (total) => {
    if (total !== null && (best === null || total.length < best.length)) best = total;
  };
  // Try a list of phase-1 candidates, most promising (lowest phase-2 lower
  // bound) first; skip any whose lower bound cannot beat the best so far.
  function tryAll(cands) {
    const scored = [];
    for (const p1sol of cands) {
      let s = cloneState(start);
      for (const m of p1sol) s = applyMove(s, m);
      if (twistEncode(s.co) !== 0 || flipEncode(s.eo) !== 0 || sliceEncode(s.ep) !== SLICE_SOLVED) continue;
      const cp0 = cpEncode(s.cp);
      const e0 = epUDEncode(s.ep) * 24 + epEEncode(s.ep);
      scored.push({ p1sol, cp0, e0, lb: phase2Heuristic(cp0, e0) });
    }
    scored.sort((a, b) => a.lb - b.lb);
    for (const c of scored) {
      if (best !== null && best.length <= 20) return;
      if (budget.nodes > P2_BUDGET) return;
      if (best !== null && c.p1sol.length + c.lb >= best.length) continue;
      const p2 = phase2Search(c.cp0, c.e0, 3000000);
      budget.nodes += p2.nodes;
      if (p2.sol) consider(c.p1sol.concat(p2.sol));
    }
  }
  const p1a = phase1Search(t0, f0, s0, 150, 5000000, 0, false);
  if (p1a.sols.length === 0) throw new Error('phase 1 found no solution');
  const d1 = p1a.sols[0].length;
  tryAll(p1a.sols);
  // A second phase-1 pass in reverse move order decorrelates the candidate
  // set and often surfaces a phase-1 state with a much shorter phase 2.
  if ((best === null || best.length > 21) && budget.nodes <= P2_BUDGET) {
    const p1r = phase1Search(t0, f0, s0, 150, 5000000, 0, true);
    tryAll(p1r.sols);
  }
  // A one-move-longer phase 1 often buys a much shorter phase 2; try it
  // while the best total still has room to improve and budget remains.
  if ((best === null || best.length > 21) && budget.nodes <= P2_BUDGET) {
    const p1b = phase1Search(t0, f0, s0, 40, 3000000, d1 + 1, false);
    tryAll(p1b.sols);
  }
  if ((best === null || best.length > 21) && budget.nodes <= P2_BUDGET) {
    const p1c = phase1Search(t0, f0, s0, 20, 3000000, d1 + 2, false);
    tryAll(p1c.sols);
  }
  if (best === null) throw new Error('phase 2 found no solution');
  // Verify the full solution solves the cube before returning it.
  let check = cloneState(start);
  for (const m of best) check = applyMove(check, m);
  if (!isSolved(check)) throw new Error('internal error: solution does not solve');
  return best;
}

// ---- Entry point ----
function main() {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const ids = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008', 'i009', 'i010'];
  for (const id of ids) {
    const cubeText = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    let moves = [];
    try {
      const cube = fromFacelets(cubeText);
      if (cube === null) throw new Error('bad cube.txt for ' + id);
      moves = solveCube(cube);
    } catch (err) {
      // Never fail the whole run for one instance: an empty answer is a
      // valid-format answer worth 0 for that instance.
      console.error('solve failed for ' + id + ': ' + (err && err.message));
      moves = [];
    }
    const dir = join(outputDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'solution.txt'), moves.map(moveName).join(' '), 'utf8');
  }
}

export { buildTables, fromFacelets, solveCube, applyMove, moveName, twistEncode, flipEncode, sliceEncode, phase1Search, phase2Search, solvedState, isSolved, cpEncode, epUDEncode, epEEncode, T };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
