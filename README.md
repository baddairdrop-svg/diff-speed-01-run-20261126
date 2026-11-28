# Diff two texts faster — 27 November 2026

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/baddairdrop-svg/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/baddairdrop-svg/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster exact drop-in for make.fun's own makefun-diff 1.0.0, for
the make.fun bounty
[diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126),
entered by **@badd-airdrop2**.

`solve.js` returns, for every `{ old, new }` pair, exactly the
patch makefun-diff 1.0.0 returns — same line cutting, same common
prefix/suffix handling, same greedy Myers furthest-reaching search
with the deletion tie-break and no diagonal pruning, same hunk
grouping and `%` markers. It runs that exact search allocation-free
over an `Int32Array` V with a flat recorded history, indexes lines
zero-copy by spans into the original text with collision-safe
hash interning, and materializes line strings only for lines
actually emitted in the patch.

## Run

```
node main.ts
```

Reads `/input/cases.json`, writes `/output/answers.json`.
Node 22, no dependencies, no network, deterministic.

## Files

- `main.ts` — the driver the harness runs.
- `solve.js` — the diff engine (`run(input)`).
- `LICENSE` — MIT.

## Licence

MIT — see `LICENSE`.
