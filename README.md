[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/encangmulyana-lang/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/encangmulyana-lang/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Launch Radar

An entry for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01)
bounty. It reads a sealed DefiLlama snapshot of 758 protocols, finds the ones
that record no token yet, ranks 200 of them by an implied value, and hands the
reader a web dashboard with the board, a detail view for every protocol, and a
six-step farm plan each.

## The value model (peer-median-1)

A protocol with no token is worth what the market already pays for the same
kind of business:

- **Peer multiple** — the median market-cap-to-TVL ratio of the listed
  protocols in the protocol's own category. Five or more listed peers stand
  on their own median; three or four are blended half-and-half with the
  overall median (0.17x), because a three-protocol median is noisy; fewer
  than three fall back to the overall median. Clamped to 0.02x–1.50x.
- **Growth** — the seven-day TVL change, clamped to −50%…+100%, moves the
  value by half its size.
- **Age** — a protocol that has run longer without a token scores up to 30%
  more, on the view that a launch grows likelier the longer it runs.

```
implied = TVL × peerMultiple × (1 + clamp(change_7d, −50, +100) / 100 × 0.5)
              × (0.70 + min(ageDays, 1460) / 1460 × 0.30)
```

No protocol name is ever special-cased: the same function (`impliedValue` in
`lib/model.ts`) scores every row. Listed protocols never enter the ranked
board; they appear in the dashboard's separate Live view at the market's own
value.

## The board

200 rows: all 40 watchlist slugs (TVL ≥ $50M, no token recorded, not a
wrapped/staked/bridged product) plus the 160 largest pre-token protocols
below the floor, by TVL. Top of the board on the sealed snapshot
(2026-11-14): Steakhouse Financial $373.3M, Gauntlet $222.4M, USDD $145.1M,
Veda $108.7M, Bittensor dTAO $88.6M.

## Run it

Node 22.18 or later, standard library only, no network:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`main.ts` writes `board.json`, `data.js`, copies `dashboard/` and
`screenshots/` into the output, and writes `dossier.json` with the vendored
`vendor/makefun-board.ts`. The run is deterministic: two runs write identical
bytes. Open `out/dashboard/index.html` in a browser (no network needed) to
use the board.

## Layout

- `main.ts` — entrypoint: reads the snapshot, writes the outputs.
- `lib/model.ts` — the peer-median model, the board builder, the farm plans.
- `dashboard/` — the static page: `index.html`, `app.css`, `app.js`.
- `screenshots/` — the board, a protocol detail view, and a filtered view.
- `vendor/makefun-board.ts` — the make.fun dossier library (as shipped).
