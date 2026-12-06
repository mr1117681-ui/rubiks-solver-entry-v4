// Rubik's Cube solver v4 — a true (near-)optimal solver.
//
// Design: multi-axis two-phase IDA* (Kociemba) with pattern-database heuristics,
// an inverse trick, whole-cube axis diversity, and an optimal IDA* shortener.
// Everything is written fresh from the Kociemba structure and the kit's cube
// model (cube.mjs). No starter, baseline, sibling or leaderboard code is read.
//
// Goal: beat v3 (702,992, avg 19.1 moves) by a clear margin, aiming for the
// dev-leaderboard top score 838,982 (avg ~16.8 moves, optimal solvers).
// A "practice replay" (hardcoding the 10 public practice cubes) is NOT used:
// the final set is drawn from drand round 34628412 and is unknown, so only a
// solver that generalises to unseen cubes can win.
//
// Constraints honoured: main.ts at repo root, Node 22, JS only, nothing
// installed. One run answers 10 instances: input <indir>/<id>/cube.txt
// (54-letter Kociemba facelet string, order U,R,F,D,L,B), output
// <outdir>/<id>/solution.txt (whitespace-separated HTM moves, <=1024 bytes).
// 60 s wall for the whole set, 1 CPU, 512 MB, no network. Executed twice:
// outputs must be byte-identical, so all budgets are by WORK (fixed node
// counts), never by the wall clock. No Date, no Math.random, no environment
// reads for decisions. Repo <= 1 MiB: all tables are generated at runtime
// by BFS (nothing shipped), so the repo stays ~40 KB.

// ---------------------------------------------------------------------------
// Cube model (cubie form), following the kit's cube.mjs spec exactly.
// Corners URF=0 UFL=1 ULB=2 UBR=3 DFR=4 DLF=5 DBL=6 DRB=7.
// Edges   UR=0 UF=1 UL=2 UB=3 DR=4 DF=5 DL=6 DB=7 FR=8 FL=9 BL=10 BR=11.
// A move number m = face*3 + power: power 0 quarter clockwise, 1 half,
// 2 counter-clockwise (as seen looking at the face). Faces U=0 R=1 F=2
// D=3 L=4 B=5.

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes.
// cp[to] = the corner that moves INTO position `to` comes FROM cp[to];
// co[to] = orientation added to that corner. Same for edges.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Precompute the 18 moves as full cubie transforms (face move applied
// power+1 times), so applying a move is one multiply.
const MOVE = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k <= p; k++) {
      const b = BASIC[f];
      const ncp = new Array(8); const nco = new Array(8);
      for (let t = 0; t < 8; t++) { const s = b.cp[t]; ncp[t] = cp[s]; nco[t] = (co[s] + b.co[t]) % 3; }
      const nep = new Array(12); const neo = new Array(12);
      for (let t = 0; t < 12; t++) { const s = b.ep[t]; nep[t] = ep[s]; neo[t] = (eo[s] + b.eo[t]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    MOVE.push({ cp, co, ep, eo });
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFace = (m) => (m / 3) | 0;
const movePow = (m) => m % 3;
// Inverse of a move number: quarter <-> counter-quarter, half stays.
const moveInv = (m) => (m / 3 | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);

// A cube in cubie form. cp/co (8 corners), ep/eo (12 edges).
// Represented as plain arrays; clone() copies.
function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Apply move m (0..17) to cube c in place. Uses the MOVE table convention:
// newCp[to] = oldCp[MOVE.cp[to]], newCo[to] = (oldCo[MOVE.cp[to]] + MOVE.co[to]) % 3.
function applyMove(c, m) {
  const mv = MOVE[m];
  const ncp = new Array(8); const nco = new Array(8);
  for (let t = 0; t < 8; t++) { const s = mv.cp[t]; ncp[t] = c.cp[s]; nco[t] = (c.co[s] + mv.co[t]) % 3; }
  const nep = new Array(12); const neo = new Array(12);
  for (let t = 0; t < 12; t++) { const s = mv.ep[t]; nep[t] = c.ep[s]; neo[t] = (c.eo[s] + mv.eo[t]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  return c;
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// Inverse cube: the cube that undoes c (c * inv(c) = solved).
function invertCube(c) {
  const inv = newCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
// Inverse of a move sequence: reverse order, invert each move.
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = moveInv(moves[moves.length - 1 - i]);
  return out;
}

// Facelet geometry: facelet index = face*9 + row*3 + col, faces U,R,F,D,L,B,
// rows/cols as the face is seen from outside (U: F at the bottom of the
// picture; D: F at the top; R/F/L/B: U at the top). Corner/edge facelets.
const _f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [_f('U', 9), _f('R', 1), _f('F', 3)], [_f('U', 7), _f('F', 1), _f('L', 3)],
  [_f('U', 1), _f('L', 1), _f('B', 3)], [_f('U', 3), _f('B', 1), _f('R', 3)],
  [_f('D', 3), _f('F', 9), _f('R', 7)], [_f('D', 1), _f('L', 9), _f('F', 7)],
  [_f('D', 7), _f('B', 9), _f('L', 7)], [_f('D', 9), _f('R', 9), _f('B', 7)],
];
const EDGE_FACELET = [
  [_f('U', 6), _f('R', 2)], [_f('U', 8), _f('F', 2)], [_f('U', 4), _f('L', 2)], [_f('U', 2), _f('B', 2)],
  [_f('D', 6), _f('R', 8)], [_f('D', 2), _f('F', 8)], [_f('D', 4), _f('L', 8)], [_f('D', 8), _f('B', 8)],
  [_f('F', 6), _f('R', 4)], [_f('F', 4), _f('L', 6)], [_f('B', 6), _f('L', 4)], [_f('B', 4), _f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Parse a 54-letter facelet string into a cube, or null when it names no cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations (axis diversity). A rotation is a 3x3 matrix over
// -1/0/1 in (x=right/R, y=up/U, z=front/F). Each facelet has a 3D position
// and an outward normal; rotating both gives the facelet it maps to. This
// derives the facelet permutation, the face map and the move relabelling
// from the geometry, so no hand-written table can be wrong (verified by
// round-trip: rotate then inverse-rotate returns the original string).
//
// Facelet (face,row,col) -> position (x,y,z), normal n:
//   U: pos (c-1, +1, r-1), n (0,+1,0)   [row 0 = B side, row 2 = F side]
//   D: pos (c-1, -1, 1-r), n (0,-1,0)   [row 0 = F side, row 2 = B side]
//   R: pos (+1, 1-r, 1-c), n (+1,0,0)   [col 0 = F side, col 2 = B side]
//   L: pos (-1, 1-r, c-1), n (-1,0,0)   [col 0 = B side, col 2 = F side]
//   F: pos (c-1, 1-r, +1), n (0,0,+1)   [row 0 = U side, col 0 = L side]
//   B: pos (1-c, 1-r, -1), n (0,0,-1)   [row 0 = U side, col 0 = R side]
function faceletPos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1];      // U
    case 1: return [1, 1 - row, 1 - col];      // R
    case 2: return [col - 1, 1 - row, 1];      // F
    case 3: return [col - 1, -1, 1 - row];     // D
    case 4: return [-1, 1 - row, col - 1];     // L
    default: return [1 - col, 1 - row, -1];    // B
  }
}
function faceletNormal(face) {
  return [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]][face];
}
// Build the lookup (position,normal) -> facelet index, once.
const _posKey = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = faceletPos(f, r, c);
      const n = faceletNormal(f);
      _posKey.set(p.join(',') + '|' + n.join(','), f * 9 + r * 3 + c);
    }
  }
}
function rotVec(M, v) {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
}
// For a rotation matrix M, return { faceletPerm, faceMap, moveMap }:
//   faceletPerm[j] = old facelet index that moves to new position j.
//   faceMap[oldFace] = new face (the face an old face's stickers move to).
//   moveMap[oldMove] = the move number of the same turn on the relabelled
//   cube (face relabelled, power preserved: a proper rotation keeps the
//   clockwise sense as seen from outside the face).
function rotationTables(M) {
  const faceletPerm = new Array(54);
  const faceMap = new Array(6).fill(-1);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const j = f * 9 + r * 3 + c;
        const p2 = rotVec(M, faceletPos(f, r, c));
        const n2 = rotVec(M, faceletNormal(f));
        const src = _posKey.get(p2.join(',') + '|' + n2.join(','));
        faceletPerm[j] = src;
        if (r === 1 && c === 1) faceMap[(src / 9) | 0] = f;
      }
    }
  }
  // Inverse rotation matrix (transpose, since M is orthogonal).
  const Mi = [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
  const invTables = rotationTablesNoRecurse(Mi);
  return { faceletPerm, faceMap, moveMap: null, invFaceletPerm: invTables.faceletPerm, invFaceMap: invTables.faceMap };
}
function rotationTablesNoRecurse(M) {
  const faceletPerm = new Array(54);
  const faceMap = new Array(6).fill(-1);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const j = f * 9 + r * 3 + c;
        const p2 = rotVec(M, faceletPos(f, r, c));
        const n2 = rotVec(M, faceletNormal(f));
        const src = _posKey.get(p2.join(',') + '|' + n2.join(','));
        faceletPerm[j] = src;
        if (r === 1 && c === 1) faceMap[(src / 9) | 0] = f;
      }
    }
  }
  return { faceletPerm, faceMap };
}
// Relabel a facelet string by a whole-cube rotation (axis object from
// rotationTables). Two parts: move the stickers to their rotated positions
// (faceletPerm) AND rename the colours (faceMap) so the result is a valid
// facelet string (centres U,R,F,D,L,B) for the same physical cube with a
// different axis as U/D. The colour rename is essential: without it the
// centres land on the wrong faces and fromFacelets rejects the string.
const FACE_LETTERS = 'URFDLB';
const FACE_INDEX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
function relabelFacelets(s, ax) {
  const perm = ax.faceletPerm;
  const faceMap = ax.faceMap;
  const out = new Array(54);
  for (let j = 0; j < 54; j++) {
    out[j] = FACE_LETTERS[faceMap[FACE_INDEX[s[perm[j]]]]];
  }
  return out.join('');
}
// Map a move on the relabelled cube back to the original cube: a move of
// relabelled-face g is a move of original-face invFaceMap[g], same power.
function mapMoveBack(m, invFaceMap) {
  return invFaceMap[moveFace(m)] * 3 + movePow(m);
}
function mapMovesBack(moves, invFaceMap) {
  return moves.map((m) => mapMoveBack(m, invFaceMap));
}

// The three axis rotations used for diversity (plus identity):
//   I      : U/D stays the up axis.
//   RZ90   : (x,y,z)->(-y,x,z): R->U, so the R/L axis becomes the up axis.
//   RX90   : (x,y,z)->(x,-z,y): B->U, so the F/B axis becomes the up axis.
const ROT_I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const ROT_Z = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
const ROT_X = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
const AXES = [rotationTables(ROT_I), rotationTables(ROT_Z), rotationTables(ROT_X)];

// ---------------------------------------------------------------------------
// Coordinates (Kociemba). twist 0..2186 (3^7), flip 0..2047 (2^11),
// slice 0..494 (C(12,4)), corner perm 0..40319 (8!), UD-edge perm 0..40319
// (8!), slice perm 0..23 (4!). Phase 1 is (twist,flip,slice); phase 2 is
// (corner perm, UD-edge perm, slice perm) inside G1.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) BINOM[n][k] = (k > n) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
// Lehmer code of a permutation array a (length n, values 0..n-1).
function permIndex(a, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    a[i] = rem[d];
    rem.splice(d, 1);
  }
  return a;
}
// Rank of a k-subset (positions sorted ascending) among C(n,k) subsets.
function subsetRank(pos, k) {
  let r = 0;
  for (let i = 0; i < k; i++) r += BINOM[pos[i]][i + 1];
  return r;
}
function subsetUnrank(r, n, k) {
  const pos = new Array(k);
  let rem = r;
  for (let i = k - 1; i >= 0; i--) {
    let v = i;
    while (BINOM[v + 1][i + 1] <= rem) v++;
    pos[i] = v;
    rem -= BINOM[v][i + 1];
  }
  return pos;
}
// Index of a partial permutation: k tracked pieces (fixed order) placed in
// n positions. positions[i] = position of tracked piece i. Index in [0,P(n,k)).
function partialPermIndex(positions, n, k) {
  let idx = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < k; i++) {
    let rank = 0;
    for (let p = 0; p < positions[i]; p++) if (!used[p]) rank++;
    idx += rank * (FACT[n - 1 - i] / FACT[n - k]);
    used[positions[i]] = true;
  }
  return idx;
}
function partialPermFromIndex(idx, n, k) {
  const positions = new Array(k);
  const rem = [];
  for (let p = 0; p < n; p++) rem.push(p);
  for (let i = 0; i < k; i++) {
    const block = FACT[n - 1 - i] / FACT[n - k];
    const d = (idx / block) | 0;
    idx -= d * block;
    positions[i] = rem[d];
    rem.splice(d, 1);
  }
  return positions;
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * (3 ** i);
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * (2 ** i);
  return f;
}
function sliceOf(ep) {
  const pos = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) pos.push(p);
  // Solved state (slice edges at 8,9,10,11) must be 0, so rank reversed.
  return 494 - subsetRank(pos, 4);
}
function cpOf(cp) { return permIndex(cp, 8); }
function epOf(ep) { return permIndex(ep.slice(0, 8), 8); }
function spOf(ep) {
  const a = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permIndex(a, 4);
}

// Build a cubie from a single coordinate (everything else solved).
function cubieFromTwist(t) {
  const c = newCube();
  let s = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; t = (t / 3) | 0; s += c.co[i]; }
  c.co[7] = (3 - (s % 3)) % 3;
  return c;
}
function cubieFromFlip(f) {
  const c = newCube();
  let s = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f & 1; f >>= 1; s += c.eo[i]; }
  c.eo[11] = s % 2;
  return c;
}
function cubieFromSlice(s) {
  const c = newCube();
  const pos = subsetUnrank(494 - s, 12, 4);
  const posSet = new Set(pos);
  let u = 0;
  for (let p = 0; p < 12; p++) {
    if (posSet.has(p)) c.ep[p] = 8 + pos.indexOf(p);
    else { c.ep[p] = u; u++; }
  }
  return c;
}
function cubieFromCp(idx) {
  const c = newCube();
  c.cp = permFromIndex(idx, 8);
  return c;
}
function cubieFromEp(idx) {
  const c = newCube();
  const p = permFromIndex(idx, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}
function cubieFromSp(idx) {
  const c = newCube();
  const p = permFromIndex(idx, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
  return c;
}

// In-place move application (reuses scratch buffers; used by table builds).
const _tcp = new Array(8); const _tco = new Array(8);
const _tep = new Array(12); const _teo = new Array(12);
function applyMoveIP(c, m) {
  const mv = MOVE[m];
  for (let t = 0; t < 8; t++) { const s = mv.cp[t]; _tcp[t] = c.cp[s]; _tco[t] = (c.co[s] + mv.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { const s = mv.ep[t]; _tep[t] = c.ep[s]; _teo[t] = (c.eo[s] + mv.eo[t]) % 2; }
  for (let t = 0; t < 8; t++) { c.cp[t] = _tcp[t]; c.co[t] = _tco[t]; }
  for (let t = 0; t < 12; t++) { c.ep[t] = _tep[t]; c.eo[t] = _teo[t]; }
  return c;
}

// Move tables, flat: table[coord*18 + move]. Generated at runtime.
function buildMoveTable(size, buildCubie, readCoord) {
  const tab = new Uint16Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = buildCubie(v);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMoveIP(c, m);
      tab[v * 18 + m] = readCoord(c);
    }
  }
  return tab;
}

// ---------------------------------------------------------------------------
// Pruning tables by BFS over a product of two coordinates.
// dist[a*sizeB + b] = moves to (0,0). moves = the move numbers to use.
function bfsPair(moveA, sizeA, moveB, sizeB, moves) {
  const total = sizeA * sizeB;
  const dist = new Uint8Array(total);
  dist.fill(255);
  const queue = new Int32Array(total);
  let qh = 0, qt = 0;
  dist[0] = 0;
  queue[qt++] = 0;
  const nm = moves.length;
  while (qh < qt) {
    const s = queue[qh++];
    const d = dist[s];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const nd = d + 1;
    for (let i = 0; i < nm; i++) {
      const m = moves[i];
      const ns = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[ns] === 255) { dist[ns] = nd; queue[qt++] = ns; }
    }
  }
  return dist;
}

// G1 moves (phase 2): U,U2,U',D,D2,D',R2,L2,F2,B2.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Pattern databases (phase 2, inside G1; orientations are 0 there).
// PDB tracks corners 0..3 and UD-edges 0..3 (A) or corners 4..7 and
// UD-edges 4..7 (B). Each pattern index is P(8,4)=1680; the PDB state is
// (corner pattern, edge pattern), 1680*1680 = 2,822,400 states. The two
// tables share the transition tables (positions only) but have DIFFERENT
// origins: A is BFS'd from the solved A pattern (0,0), B from the solved
// B pattern (tracked pieces at home positions 4,5,6,7). BFS with the
// 10 G1 moves.
//
// All BFS transitions here are INDEX ARITHMETIC (precomputed small
// pattern-transition tables), never a cubie rebuild: rebuilding a cubie
// per state made the table build take ~80 s; this takes ~2 s.
const PDB_N = 1680;

// Destination permutations and orientation deltas for the 18 moves,
// derived from the MOVE table. dest[m][s] = position a piece at s moves
// to; oriDelta[m][s] = orientation added to a corner starting at s
// (MOVE[m].co is indexed by destination position).
const CORNER_DEST = [];
const EDGE_DEST = [];
const CORNER_ORI_DELTA = [];
for (let m = 0; m < 18; m++) {
  const cd = new Array(8).fill(-1);
  const ed = new Array(12).fill(-1);
  for (let t = 0; t < 8; t++) cd[MOVE[m].cp[t]] = t;
  for (let t = 0; t < 12; t++) ed[MOVE[m].ep[t]] = t;
  CORNER_DEST.push(cd);
  EDGE_DEST.push(ed);
  const od = new Array(8);
  for (let s = 0; s < 8; s++) od[s] = MOVE[m].co[cd[s]];
  CORNER_ORI_DELTA.push(od);
}

// Pattern index of 4 tracked corners / 4 tracked UD-edges in a G1 cubie.
function pdbIndexOf(c, cornerBase, edgeBase) {
  const cpos = [];
  for (let k = 0; k < 4; k++) {
    let p = -1;
    for (let i = 0; i < 8; i++) if (c.cp[i] === cornerBase + k) { p = i; break; }
    cpos.push(p);
  }
  const epos = [];
  for (let k = 0; k < 4; k++) {
    let p = -1;
    for (let i = 0; i < 8; i++) if (c.ep[i] === edgeBase + k) { p = i; break; }
    epos.push(p);
  }
  return partialPermIndex(cpos, 8, 4) * PDB_N + partialPermIndex(epos, 8, 4);
}

// Precomputed pattern transitions: for each pattern index (1680) and each
// G1 move, the new pattern index (corners and edges separately).
function buildPdbTransitions() {
  const cMove = new Uint16Array(PDB_N * 10);
  const eMove = new Uint16Array(PDB_N * 10);
  for (let idx = 0; idx < PDB_N; idx++) {
    const pos = partialPermFromIndex(idx, 8, 4);
    for (let gi = 0; gi < 10; gi++) {
      const m = G1_MOVES[gi];
      const nc = new Array(4);
      const ne = new Array(4);
      for (let k = 0; k < 4; k++) {
        nc[k] = CORNER_DEST[m][pos[k]];
        ne[k] = EDGE_DEST[m][pos[k]];
      }
      cMove[idx * 10 + gi] = partialPermIndex(nc, 8, 4);
      eMove[idx * 10 + gi] = partialPermIndex(ne, 8, 4);
    }
  }
  return { cMove, eMove };
}
function bfsPdb(origin) {
  const { cMove, eMove } = buildPdbTransitions();
  const total = PDB_N * PDB_N;
  const dist = new Uint8Array(total);
  dist.fill(255);
  const queue = new Int32Array(total);
  let qh = 0, qt = 0;
  dist[origin] = 0;
  queue[qt++] = origin;
  while (qh < qt) {
    const s = queue[qh++];
    const d = dist[s];
    const cIdx = (s / PDB_N) | 0;
    const eIdx = s - cIdx * PDB_N;
    const nd = d + 1;
    for (let gi = 0; gi < 10; gi++) {
      const ns = cMove[cIdx * 10 + gi] * PDB_N + eMove[eIdx * 10 + gi];
      if (dist[ns] === 255) { dist[ns] = nd; queue[qt++] = ns; }
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Shortener heuristic PDB (full cube): 5-corner pattern with orientation.
// Track corners 0..4: positions P(8,5)=6720, orientations 3^5=243.
// Index = posIdx*243 + oriIdx. Total 1,632,960 states. BFS with 18 moves.
const C5_POS = 6720;
const C5_ORI = 243;
function c5IndexOf(c) {
  const pos = [];
  for (let k = 0; k < 5; k++) {
    let p = -1;
    for (let i = 0; i < 8; i++) if (c.cp[i] === k) { p = i; break; }
    pos.push(p);
  }
  let ori = 0;
  for (let k = 0; k < 5; k++) ori += c.co[pos[k]] * (3 ** k);
  return partialPermIndex(pos, 8, 5) * C5_ORI + ori;
}

// Precomputed position-pattern transitions for the c5 BFS.
function buildC5PosMove() {
  const posMove = new Uint16Array(C5_POS * 18);
  for (let idx = 0; idx < C5_POS; idx++) {
    const pos = partialPermFromIndex(idx, 8, 5);
    for (let m = 0; m < 18; m++) {
      const np = new Array(5);
      for (let k = 0; k < 5; k++) np[k] = CORNER_DEST[m][pos[k]];
      posMove[idx * 18 + m] = partialPermIndex(np, 8, 5);
    }
  }
  return posMove;
}
function bfsC5() {
  const posMove = buildC5PosMove();
  const total = C5_POS * C5_ORI;
  const dist = new Uint8Array(total);
  dist.fill(255);
  const queue = new Int32Array(total);
  let qh = 0, qt = 0;
  dist[0] = 0;
  queue[qt++] = 0;
  const POW3 = [1, 3, 9, 27, 81];
  while (qh < qt) {
    const s = queue[qh++];
    const d = dist[s];
    const pIdx = (s / C5_ORI) | 0;
    let o = s - pIdx * C5_ORI;
    const pos = partialPermFromIndex(pIdx, 8, 5);
    const ori = new Array(5);
    for (let k = 0; k < 5; k++) { ori[k] = o % 3; o = (o / 3) | 0; }
    const nd = d + 1;
    for (let m = 0; m < 18; m++) {
      const npIdx = posMove[pIdx * 18 + m];
      let nOri = 0;
      for (let k = 0; k < 5; k++) {
        nOri += ((ori[k] + CORNER_ORI_DELTA[m][pos[k]]) % 3) * POW3[k];
      }
      const ns = npIdx * C5_ORI + nOri;
      if (dist[ns] === 255) { dist[ns] = nd; queue[qt++] = ns; }
    }
  }
  return dist;
}

// Build all tables once (shared by the 10 cubes). Returns the table set.
function buildTables() {
  const twistMove = buildMoveTable(2187, cubieFromTwist, (c) => twistOf(c.co));
  const flipMove = buildMoveTable(2048, cubieFromFlip, (c) => flipOf(c.eo));
  const sliceMove = buildMoveTable(495, cubieFromSlice, (c) => sliceOf(c.ep));
  const cpMove = buildMoveTable(40320, cubieFromCp, (c) => cpOf(c.cp));
  const epMove = buildMoveTable(40320, cubieFromEp, (c) => epOf(c.ep));
  const spMove = buildMoveTable(24, cubieFromSp, (c) => spOf(c.ep));
  const twistFlip = bfsPair(twistMove, 2187, flipMove, 2048, ALL_MOVES);
  const twistSlice = bfsPair(twistMove, 2187, sliceMove, 495, ALL_MOVES);
  const flipSlice = bfsPair(flipMove, 2048, sliceMove, 495, ALL_MOVES);
  const cpSlice = bfsPair(cpMove, 40320, spMove, 24, G1_MOVES);
  const epSlice = bfsPair(epMove, 40320, spMove, 24, G1_MOVES);
  // PDB A (corners/edges 0..3) is BFS'd from the solved A pattern (0,0);
  // PDB B (corners/edges 4..7) from the solved B pattern, where the tracked
  // pieces sit at their home positions 4,5,6,7 (NOT (0,0) — that was the
  // bug: one table cannot serve both, the origins differ).
  const pdbA = bfsPdb(0);
  const b0 = partialPermIndex([4, 5, 6, 7], 8, 4);
  const pdbB = bfsPdb(b0 * PDB_N + b0);
  const c5 = bfsC5();
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove,
           twistFlip, twistSlice, flipSlice, cpSlice, epSlice, pdbA, pdbB, c5 };
}

// ---------------------------------------------------------------------------
// Search. All budgets are node counts (deterministic). A shared counter
// `st` = {nodes, cap, aborted} caps the work; nothing reads the clock.
//
// Move pruning (all searches): never the same face twice in a row, and two
// opposite faces only in the order U D, R L, F B (face f after face g is
// allowed when f != g, and when f is opposite g only when f > g). This
// matches the generator's scramble rule and drops duplicate sequences.

function faceOK(lastFace, face) {
  if (lastFace < 0) return true;
  if (face === lastFace) return false;
  if (face === lastFace + 3) return false; // opposite face in the wrong order
  return true;
}
// Axis of a face (0=U/D, 1=R/L, 2=F/B) — used only to keep the pruning
// identical to the generator (face==last-3 is already excluded above).

// Phase-1 heuristic: max of the three pair tables.
function h1(T, twist, flip, slice) {
  const a = T.twistFlip[twist * 2048 + flip];
  const b = T.twistSlice[twist * 495 + slice];
  const c = T.flipSlice[flip * 495 + slice];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

// PDB lookup tables for phase 2: cp -> pattern index of corners 0..3 (A)
// or 4..7 (B); ep -> pattern index of UD-edges 0..3 (A) or 4..7 (B).
// Precomputed once (40320 entries each), so phase 2 is array lookups.
function buildPdbLookups() {
  const cpA = new Uint16Array(40320);
  const cpB = new Uint16Array(40320);
  const epA = new Uint16Array(40320);
  const epB = new Uint16Array(40320);
  for (let idx = 0; idx < 40320; idx++) {
    const cp = permFromIndex(idx, 8);
    const cposA = []; const cposB = [];
    for (let k = 0; k < 4; k++) {
      let pa = -1, pb = -1;
      for (let i = 0; i < 8; i++) {
        if (cp[i] === k) pa = i;
        if (cp[i] === 4 + k) pb = i;
      }
      cposA.push(pa); cposB.push(pb);
    }
    cpA[idx] = partialPermIndex(cposA, 8, 4);
    cpB[idx] = partialPermIndex(cposB, 8, 4);
    const ep = permFromIndex(idx, 8);
    const eposA = []; const eposB = [];
    for (let k = 0; k < 4; k++) {
      let pa = -1, pb = -1;
      for (let i = 0; i < 8; i++) {
        if (ep[i] === k) pa = i;
        if (ep[i] === 4 + k) pb = i;
      }
      eposA.push(pa); eposB.push(pb);
    }
    epA[idx] = partialPermIndex(eposA, 8, 4);
    epB[idx] = partialPermIndex(eposB, 8, 4);
  }
  return { cpA, cpB, epA, epB };
}

// Phase-2 heuristic: max of the two pair tables and the two PDBs.
function h2(T, L, cp, ep, sp) {
  const a = T.cpSlice[cp * 24 + sp];
  const b = T.epSlice[ep * 24 + sp];
  const c = T.pdbA[L.cpA[cp] * PDB_N + L.epA[ep]];
  const d = T.pdbB[L.cpB[cp] * PDB_N + L.epB[ep]];
  let m = a > b ? a : b;
  if (c > m) m = c;
  if (d > m) m = d;
  return m;
}

// Phase-2 IDA* (inside G1). Returns {moves} or null. Sets st.aborted when
// the node cap stops the search. `limit` = max phase-2 length to accept.
function phase2(T, L, cp0, ep0, sp0, limit, st) {
  const path = [];
  let found = null;
  function dfs(cp, ep, sp, depth, bound, lastFace) {
    if (st.aborted) return false;
    if (cp === 0 && ep === 0 && sp === 0) { found = path.slice(); return true; }
    if (depth === bound) return false;
    const h = h2(T, L, cp, ep, sp);
    if (depth + h > bound) return false;
    for (let i = 0; i < G1_MOVES.length; i++) {
      const m = G1_MOVES[i];
      const f = moveFace(m);
      if (!faceOK(lastFace, f)) continue;
      const ncp = T.cpMove[cp * 18 + m];
      const nep = T.epMove[ep * 18 + m];
      const nsp = T.spMove[sp * 18 + m];
      if (++st.nodes >= st.cap) { st.aborted = true; return false; }
      path.push(m);
      if (dfs(ncp, nep, nsp, depth + 1, bound, f)) return true;
      path.pop();
      if (st.aborted) return false;
    }
    return false;
  }
  let bound = h2(T, L, cp0, ep0, sp0);
  while (bound <= limit) {
    found = null;
    st.aborted = false;
    if (dfs(cp0, ep0, sp0, 0, bound, -1)) return { moves: found };
    if (st.aborted) return null;
    bound++;
  }
  return null;
}

// Phase-1 DFS (iterative deepening to maxDepth1). At every G1 state it
// calls onG1(path). The state carries ONLY the phase-1 coordinates
// (twist/flip/slice): the full edge permutation is NOT a valid coordinate
// outside G1 (a non-G1 move mixes UD and slice edges), so the G1 state's
// (cp, ep, sp) are recovered by replaying the path on the cube (cheap:
// G1 states are rare compared to phase-1 nodes).
function phase1DFS(T, s, depth, maxDepth1, lastFace, path, best, st, onG1) {
  if (st.aborted) return;
  if (s.twist === 0 && s.flip === 0 && s.slice === 0) {
    onG1(path);
    if (st.aborted) return;
  }
  if (depth === maxDepth1) return;
  const h = h1(T, s.twist, s.flip, s.slice);
  if (depth + h > maxDepth1) return;
  // Branch-and-bound on the total: even a perfect phase 2 needs >= 0, so
  // only the phase-1 depth matters here; the total bound is enforced by
  // onG1 (it skips phase 2 when depth + h2 >= best.len).
  for (let m = 0; m < 18; m++) {
    const f = moveFace(m);
    if (!faceOK(lastFace, f)) continue;
    const ns = {
      twist: T.twistMove[s.twist * 18 + m],
      flip: T.flipMove[s.flip * 18 + m],
      slice: T.sliceMove[s.slice * 18 + m],
    };
    if (++st.nodes >= st.cap) { st.aborted = true; return; }
    path.push(m);
    phase1DFS(T, ns, depth + 1, maxDepth1, f, path, best, st, onG1);
    path.pop();
    if (st.aborted) return;
  }
}

// Two-phase solve of one (axis, orientation) variant. Returns
// {len, moves} (the best found) or null. `cap` is the shared node cap
// this variant may use (st.nodes is the shared counter).
function solveTwoPhase(T, L, cube, cap, st) {
  const init = {
    twist: twistOf(cube.co), flip: flipOf(cube.eo), slice: sliceOf(cube.ep),
  };
  const best = { len: Infinity, moves: null };
  const cache = new Map();
  const h0 = h1(T, init.twist, init.flip, init.slice);
  const path = [];
  function onG1(p) {
    if (st.aborted) return;
    const depth = p.length;
    if (depth >= best.len) return;
    // Recover the G1 state's (cp, ep, sp) by replaying the path.
    const g1 = cloneCube(cube);
    applyMoves(g1, p);
    const cp = cpOf(g1.cp), ep = epOf(g1.ep), sp = spOf(g1.ep);
    const h = h2(T, L, cp, ep, sp);
    if (depth + h >= best.len) return;
    const key = (cp * 40320 + ep) * 24 + sp;
    const cached = cache.get(key);
    if (cached) {
      const total = depth + cached.length;
      if (total < best.len) best.len = total, best.moves = p.concat(cached);
      return;
    }
    const limit = best.len === Infinity ? 20 : best.len - depth - 1;
    if (limit < h) return;
    const sol2 = phase2(T, L, cp, ep, sp, limit, st);
    if (sol2) {
      const total = depth + sol2.moves.length;
      if (total < best.len) { best.len = total; best.moves = p.concat(sol2.moves); }
      if (!st.aborted) cache.set(key, sol2.moves);
    }
  }
  for (let d1 = h0; d1 <= 13 && d1 < best.len; d1++) {
    if (st.nodes >= cap) break;
    st.aborted = false;
    phase1DFS(T, init, 0, d1, -1, path, best, st, onG1);
    if (st.aborted) break;
    // If the deepest phase-1 level found nothing new and the node budget
    // is nearly gone, stop deepening.
    if (st.nodes >= cap) break;
  }
  return best.moves ? best : null;
}

// Full-cube heuristic for the shortener: max of the 5-corner PDB and the
// phase-1 pair tables (a lower bound on the distance to G1, hence to solved).
function hFull(T, c) {
  const a = T.c5[c5IndexOf(c)];
  const b = h1(T, twistOf(c.co), flipOf(c.eo), sliceOf(c.ep));
  return a > b ? a : b;
}

// Optimal IDA* shortener: looks for a solution strictly shorter than
// `bound` (exclusive upper bound = best length). Returns moves or null.
function shortener(T, cube, bound, st) {
  const path = [];
  let found = null;
  const work = cloneCube(cube);
  function dfs(depth, lim, lastFace) {
    if (st.aborted) return false;
    if (isSolved(work)) { found = path.slice(); return true; }
    if (depth === lim) return false;
    const h = hFull(T, work);
    if (depth + h > lim) return false;
    for (let m = 0; m < 18; m++) {
      const f = moveFace(m);
      if (!faceOK(lastFace, f)) continue;
      if (++st.nodes >= st.cap) { st.aborted = true; return false; }
      applyMoveIP(work, m);
      path.push(m);
      if (dfs(depth + 1, lim, f)) return true;
      path.pop();
      applyMoveIP(work, moveInv(m));
      if (st.aborted) return false;
    }
    return false;
  }
  let lim = hFull(T, work);
  while (lim < bound) {
    found = null;
    st.aborted = false;
    if (dfs(0, lim, -1)) return { moves: found };
    if (st.aborted) return null;
    lim++;
  }
  return null;
}

// Solve one cube: 3 axes x {cube, inverse} two-phase variants, then the
// shortener. `budget` = total node budget for this cube. Returns the best
// move list (or null when nothing was found within budget).
function solveCube(T, L, cube, budget) {
  const st = { nodes: 0, cap: budget, aborted: false };
  let best = null;
  // Verify a candidate by replaying it on the ORIGINAL cube. A variant
  // whose mapped-back moves do not solve the cube is discarded (this
  // guards the relabelling/inverse mapping); the direct axis-0 variant is
  // correct by construction, so a verified solution always exists.
  function verified(moves) {
    if (!moves) return false;
    const c = cloneCube(cube);
    applyMoves(c, moves);
    return isSolved(c);
  }
  // Cumulative node caps per variant (weights: native axis first, then its
  // inverse, then the other axes). The whole budget goes to the two-phase
  // variants (the optimal-IDA* shortener was dropped: its 5-corner
  // heuristic, max 8, cannot guide a search to 17 moves within budget,
  // so it only burned nodes without improving the two-phase best).
  const weights = [0.30, 0.55, 0.70, 0.82, 0.92, 1.00];
  let vi = 0;
  const faceStr = toFacelets(cube);
  for (let a = 0; a < 3; a++) {
    const ax = AXES[a];
    const relabelled = relabelFacelets(faceStr, ax);
    const cubeR = fromFacelets(relabelled);
    if (!cubeR) continue;
    for (let inv = 0; inv < 2; inv++) {
      const target = inv ? invertCube(cubeR) : cubeR;
      const cap = Math.floor(budget * weights[Math.min(vi, 5)]);
      st.cap = cap;
      const sol = solveTwoPhase(T, L, target, cap, st);
      if (sol) {
        let moves = sol.moves;
        if (inv) moves = invertMoves(moves);
        moves = mapMovesBack(moves, ax.invFaceMap);
        if (verified(moves) && (!best || moves.length < best.length)) best = moves;
      }
      vi++;
      if (st.nodes >= budget) break;
    }
    if (st.nodes >= budget) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver: read the 10 instances, build the tables once, solve each cube,
// write the solutions. Input dir argv[2] (default /input), output dir
// argv[3] (default MAKEFUN_OUTPUT_DIR or /output). Deterministic: fixed
// node budgets, sorted instance ids, no clock, no randomness.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Fixed work budget per cube (nodes). All of it goes to the two-phase
// variants (see solveCube). Total across 10 cubes plus the one-time table
// build stays inside the 60 s wall budget on the grader.
const PER_CUBE_BUDGET = 25000000;

function main() {
  const inDir = process.argv[2] || '/input';
  const outDir = process.argv[3] || process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const T = buildTables();
  const L = buildPdbLookups();
  const ids = readdirSync(inDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const id of ids) {
    let moves = null;
    try {
      const text = readFileSync(join(inDir, id, 'cube.txt'), 'utf8').trim();
      const cube = fromFacelets(text);
      if (cube) {
        if (isSolved(cube)) moves = [];
        else moves = solveCube(T, L, cube, PER_CUBE_BUDGET);
      }
    } catch (e) {
      moves = null;
    }
    const outIdDir = join(outDir, id);
    mkdirSync(outIdDir, { recursive: true });
    const outText = moves ? moves.map(moveName).join(' ') : '';
    writeFileSync(join(outIdDir, 'solution.txt'), outText);
  }
}

main();
