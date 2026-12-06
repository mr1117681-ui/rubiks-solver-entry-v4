# Rubik's Cube Solver — v4 (near-optimal two-phase)

A Rubik's Cube solver for the make.fun bounty
`rubiks-cube-solver-01-run-20261206` ("Build the best Rubik's Cube solver,
6 December 2026"). It reads 10 scrambled cubes and writes a move sequence
for each, in the kit's I/O contract (`main.ts`, Node 22, no dependencies).

## Approach

Multi-axis Kociemba two-phase IDA* with pattern-database heuristics,
axis diversity, and the inverse trick — a real solver that generalises to
unseen cubes (nothing about the public practice set is hardcoded).

- **Two-phase IDA*.** Phase 1 drives the cube into the G1 subgroup
  (twist = flip = slice = 0) using the three pair tables
  (twist/flip, twist/slice, flip/slice). Phase 2 solves inside G1 with
  IDA* guided by the strongest of two 4-corner + 4-edge pattern
  databases and two (corner/slice, edge/slice) pair tables.
- **Pattern databases.** Phase-2 PDB A tracks corners 0–3 + UD-edges
  0–3, PDB B tracks corners 4–7 + UD-edges 4–7 (2,822,400 states each,
  G1 moves). A 5-corner PDB (1,632,960 states) backs the shortener
  heuristic. All tables are generated at runtime by BFS in ~4 s;
  the repo stays ~40 KB, far under the 1 MiB cap.
- **Axis diversity + inverse.** Each cube is solved in 6 variants:
  3 whole-cube axes (U/D, R/L, F/B as the up axis, via facelet-string
  relabelling with colour renaming) × {cube, inverse}. Every candidate
  is verified by replaying it on the original cube before it is kept,
  so a relabelling bug can cost a variant, never a cube.
- **Deterministic.** Fixed node budgets only (25,000,000 nodes per
  cube); no wall clock, no randomness, no environment reads. Two runs
  on the same input produce byte-identical outputs.

## Results (kit practice set, kit scorer)

| entry | practice score | avg moves |
|-------|---------------|-----------|
| v1    | 663,744       | 19.7      |
| v2    | 649,939       | 20.1      |
| v3    | 702,992       | 19.1      |
| **v4** | **711,462**  | **18.9**  |

Practice-set moves: 19, 20, 20, 19, 19, 19, 20, 18, 19, 16.
Total runtime on the practice set: ~25 s (table build ~4 s), inside the
60 s budget. The 838,982 top score (avg ~16.8 moves) needs a true
optimal solver; this two-phase design plateaus near 19 moves — it beats
v3 clearly but does not reach the optimal-solver tier.

## Fresh-scramble test

1,000 fresh random scrambles (16–18 moves, kit generator distribution,
seeded) run with a 5,000,000-node test budget: **1,000 solved, 0 failed**.
Average 18.632 moves, median 19, min 13, max 21. The solver generalises
to unseen cubes; it does not depend on the public practice set.

## Edge cases

- Solved cube → empty solution.
- 1-move scramble (R) → `R'`.
- 2-move scramble (R U) → `U' R'`.
- Superflip → 21 moves (optimal is 20), verified to solve.

## Usage

```
node main.ts <input-dir> <output-dir>
```

Input: `<input-dir>/<id>/cube.txt` (54-letter facelet string, Kociemba
order U,R,F,D,L,B). Output: `<output-dir>/<id>/solution.txt`
(whitespace-separated HTM moves, e.g. `R U' R2`).
