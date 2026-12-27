# Did the odds match the outcomes?

Kalshi runs markets on whether Bitcoin will finish the next 15 minutes higher than it started. A contract priced at 30¢ says there is a 30% chance. This project compares those prices with what happened.

**Across 13 price ranges, the biggest gap between the price and how often it came true was 2.7 points.** One pattern looked like free money. It came from how the price was averaged.

![Quoted price against how often it came true, for 13 price ranges. Every dot is within 3 points of the diagonal.](docs/calibration.svg)

That is an average over the whole 15 minutes. Split the same quotes by time left as well and the misses get bigger: 6 of 43 cells are off by more than 3 points. The worst is 8.8 points, in a cell of only 110 quotes. Nine cells with fewer than 100 quotes were left out of the table, so the 86,511 quotes are the ones in the cells shown.

## Who did what

I made this with Claude, an AI assistant. The questions started with me: I thought I'd seen three patterns in these markets, [listed below](#where-the-questions-came-from). Claude wrote most of the code, ran the tests and drafted most of this page. The commits say so too.

## The gap that was never there

Contracts that dipped to 15¢ or less near the end had an average midpoint of 4.8¢ and won 6.7% of the time. That is 4.7 standard errors from fair, with each market counted once. It looked like an edge.

The midpoint is halfway between the best offer to buy and the best offer to sell. Nobody can count on buying there. So the next step was to ask what a buyer would have paid:

| Price used | Cost | Won |
| --- | --- | --- |
| Average midpoint during the dip | 4.8¢ | 6.7% |
| Midpoint at the first quote in the dip | 6.8¢ | 6.7% |
| The next minute's asking price, plus the fee | 7.4¢ | 6.7% |

At the first quote the contracts were fairly priced. Buying them at the asking price lost 10% of the money put at risk. That assumes an order of 100 contracts, which sets how the fee rounds, and assumes 100 were for sale at that price. The data has no order depth, so a real order could have done worse.

To see where the gap came from, the same test was run on simulated markets where every price is exactly right, so no edge can exist. **It "found" the same edge in 96% of the simulated datasets.**

![Real and simulated fair markets side by side. In both, the average midpoint sits below the win rate and the midpoint at the first quote matches it.](docs/phantom-edge.svg)

The cause is the averaging. A contract that recovers leaves the cheap sample, and one that keeps falling stays in it, so the average is lower than the price at the start of the dip. The simulation shows that this alone can make a gap this size. It can't show that nothing else played a part in the real markets.

The same gap turned up again in markets from 24 October to 21 December, after the original sample ended: 4.9¢ on average, 6.8¢ at the
first quote, and 7.2% came true ([replication](reports/replication-2026-12-27.md)).

### Try it yourself

This runs right after cloning. It needs Node.js 20 or newer, and no database, API key or install:

```bash
git clone https://github.com/eduvrex/kalshi-btc-research.git
cd kalshi-btc-research
npm run demo
```

It takes a few seconds and prints the simulated and real numbers next to each other. The simulation runs fresh each time. The real numbers are typed in from the [published reports](reports/), and a test checks that they match. The simulation ([`src/research/phantom-edge.js`](src/research/phantom-edge.js)) runs the same trading rule and statistics as the study, not a copy of them.

> **Research and paper trading only. Not financial advice.** Nothing in this repository places, modifies, or cancels real orders. There is no order-placement code. The "paper desk" simulates fills against captured market data.

## Can someone flip one coin at the last minute?

Kalshi runs the same 15-minute market on nine coins, and they usually finish together: all nine went the same way in
33.8% of windows, against 0.4% if they were unrelated. My theory was that someone could use that. Let everything look
settled, push one thinly traded coin across the line in the last minutes, and collect.

The theory is mine. Claude proposed the tests. They were written down, with the result that would count against the theory, and
[committed](src/research/cross-crypto/PLAN.md) before any result was looked at. The follow-ups came later, and say so.

![Estimates for the flip and fading tests sit on the fair line in every period and group](docs/cross-crypto.svg)

- **The coins are linked.** That held in every period, and it isn't only Bitcoin leading the rest.
- **Whether someone flips them is unclear.** Coins quoted with the group reversed 1,279 times when their prices implied
  1,249, but most of those reversed together. Exactly one reversed in 376 windows. A baseline that lets the coins move
  together, with its correlation fitted on November, expects 320 (ratio 1.17, 95% interval 1.06 to 1.29). The ratio
  falls to 1.08 (0.98 to 1.19) if the correlation is 0.70 instead of 0.75. A lone reversal is also not proof of a push,
  and late moves did not fade the way a push would. This count was added on 27 December, after the results were known.
- **After hours is thinner, but not less predictable.** Each dollar goes with a bigger move because less money trades then.
  Kalshi's prices stayed as accurate as during the day.
- **One lead is still open.** When most coins agree and one is undecided, people may overpay for it to join them. The gap was
  about 2 points twice, but the separate test could not rule out chance, so I don't count it. That test's dates overlap
  an earlier period; without the overlap the gap is 1.5 points (95% interval -4.4 to +1.6).

The [full report](reports/cross-crypto-2026-12-22.md) starts with a
[correction dated 27 December](reports/cross-crypto-2026-12-22.md#correction-27-december-2026) and covers what these
tests can't see, including who was trading. The planted checks on simulated markets only show that the tests catch the
kind of push that was simulated.

## What's here

A data-collection and research system for [Kalshi](https://kalshi.com)'s 15-minute and hourly Bitcoin prediction markets. It captures live order books and index inputs, backfills everything the venues expose historically, stores it all in PostgreSQL, and runs the statistical studies.

## Why

Kalshi's `KXBTC15M` contracts ask "will BTC be higher at the end of this 15-minute window than at the start?" They settle on the CF Benchmarks Real-Time Index (BRTI): the 60-second average before close compared with the 60-second average before open. Short horizons, thin books at quiet hours, and a settlement index built from a handful of spot exchanges make these markets a natural place to look for mispricing. They also make it easy to fool yourself with patterns that don't survive realistic fills and fees.

A pattern was checked four ways before it counted: against what happened, with each market counted once, with a simulated purchase at the next minute's asking price plus the fee, and, for the fair-value model, on later dates the model had not seen.

## Where the questions came from

Three of the studies test things I thought I had seen in these markets.

| What I thought I'd seen | What the data said |
| --- | --- |
| A window can sit above the strike almost the whole time and still settle below it | It happens. Of 1,865 windows that spent at least 12 of the 15 minutes above, 118 (6.3%) settled below. The prices already allowed for it |
| Sometimes the index is on one side of the strike while the market's price favors the other | It happens, in 4.3% of the minutes checked. The market's price was the better guide |
| Commodity contracts priced at 5 to 15¢ come true more often than that | No. With each market counted once, price and outcome matched |

## Every study so far

At **1-minute granularity**, every hypothesis tested came back efficient once it was restated as an executable trade:

| Study | Question | Result | Report |
| --- | --- | --- | --- |
| Calibration grid | Do contracts quoted at X% resolve YES X% of the time (by series, price bucket, time-to-expiry, hour)? | Commodity tail claim flat per market. The grid's two Bonferroni-flagged favorite-side cells vanish once clustered by market. One BTC cell (+4.7z clustered) went on to the dip backtest | [calibration](reports/calibration-2026-08-28.md), [clustered addendum](reports/calibration-addendum-clustered-2026-08-28.md) |
| Dip backtest | Does a +4.7z clustered calibration gap on cheap BTC contracts survive simulated fills? | No. At the first quote in the dip the midpoint is fair, and the next ask plus the fee loses money; the gap only existed against an *average* quote | [dip-backtest](reports/dip-backtest-2026-08-28.md), [lesson](lessons/average-quote-conditioning-artifact.md), `npm run demo` |
| Rerun on later data (27 December) | Does the averaging gap show up in BTC windows from 24 October to 21 December? | Yes against the average quote (+2.3 points), no at the first quote (+0.4). Not planned before other results from these dates had been seen | [replication](reports/replication-2026-12-27.md) |
| Conditional calibration | When the index proxy is above the strike but the book is below 50¢, who is right? | The book. In every credible z-bucket, realized outcomes track the quoted mid, not the index model | [conditional-calibration](reports/conditional-calibration-2026-08-29.md) |
| Fair-value model + backtest | Does a logistic fair-value model on normalized distance-to-strike beat the market out of sample? | No. Market mid has lower Brier score (0.1631 vs 0.1663); the threshold sweep is flat after fees | [backtest-v0](reports/backtest-v0-2026-08-29.md) |
| Path analysis + prefix-quote study | Does the market misprice "path states" (time spent above the strike, hover distance)? | No. Quoted ≈ realized in all 20 cells; trading an empirical lookup against the quote loses about 10% on risk out of sample | [path-analysis](reports/path-analysis-2026-08-28.md), [prefix-quote](reports/prefix-quote-study-2026-08-28.md) |

Effects that last only seconds can't be seen in 1-minute candles. The live order-book capture, the dislocation monitor, and the paper desk are there to measure that regime.

## Screenshot

![Strike vs Settle board: 95 fifteen-minute Bitcoin windows over 24 hours, 43 settled YES and 52 NO, with the official settlement path charted](docs/kalshi-strike-board.jpg)

*A dashboard built from captured data: Kalshi's official settlement value for each `KXBTC15M` window over 24 hours, with the previous window's settlement as its strike (each dot is one window; green settled YES, red settled NO). This is a static snapshot, [`reports/strike-settle-board.html`](reports/strike-settle-board.html); the live view is served by `src/report/live-board.js`.*

## Architecture

```mermaid
flowchart LR
  subgraph Venues
    K[Kalshi REST + authenticated WebSocket]
    CB[Coinbase]
    KR[Kraken]
    BS[Bitstamp]
    GM[Gemini]
    PM[Polymarket RTDS<br/>Binance + Chainlink relays]
    PY[Pyth Hermes SSE<br/>optional key]
  end

  subgraph Collectors["Collectors (PM2)"]
    CK[collector-kalshi<br/>books, deltas, trades]
    CP[collector-prices<br/>1 Hz mids, BRTI proxy, spot trades]
  end

  subgraph Backfill
    BK[backfill-kalshi<br/>markets, settlements, candles, trades]
    BSH[download-spot-history<br/>exchange trades to 1s bars]
  end

  DB[(PostgreSQL 16<br/>daily-partitioned tick tables)]

  subgraph Studies
    DS[build-dataset]
    CAL[calibration / conditional-calibration]
    BT[fit-and-backtest / dip-backtest]
    PA[path-analysis / prefix-quote-study]
    LAG[crypto-lag-study]
  end

  subgraph Live["Live analytics"]
    MON[dislocation-monitor]
    PE[paper-engine<br/>simulated fills only]
    LB[live-board :8791<br/>board / paper desk / rules]
  end

  REP[reports/*.md<br/>+ static HTML dashboards]

  K --> CK --> DB
  CB & KR & BS & GM & PM & PY --> CP --> DB
  K --> BK --> DB
  CB & KR --> BSH --> DB
  DB --> DS --> DB
  DB --> CAL & BT & PA & LAG --> REP
  DB --> MON --> DB
  DB --> PE --> DB
  DB --> LB
  MON -. ntfy alerts .-> Phone((phone))
```

### Data sources

| Source | What is collected | Auth |
| --- | --- | --- |
| Kalshi WebSocket | Order book snapshots and deltas (venue `ts_ms`) and public trades; market discovery via REST as windows roll | API key (RSA-PSS signed handshake) |
| Kalshi REST | Market metadata, official settlement values, 1-minute candles, historical trades | None for market data |
| Coinbase, Kraken, Bitstamp, Gemini | Best bid/ask at 1 Hz. These four BRTI constituent exchanges feed a composite **BRTI proxy**. Coinbase spot trades are captured tick by tick | None |
| Coinbase / Kraken REST trade history | About 90 days of trades aggregated to 1-second bars for the backtests | None |
| Polymarket RTDS | Free Binance and Chainlink BTC relays, used as cross-references | None |
| Pyth Hermes | Crypto and commodity reference prices, used as change proxies | Bearer key (optional) |

**Free ground truth.** Each settled 15-minute market exposes its strike (official 60s BRTI average at open) and its settlement value (official average at close), and consecutive windows chain together. Backfilling settled markets therefore gives an official BRTI series at 15-minute cadence with no license. Outcomes and strikes in every study are exact, and only intra-window paths use the proxy. The data-quality report measures the proxy against those official values continuously. See [lessons/strike-chain-free-brti.md](lessons/strike-chain-free-brti.md).

### Schema overview

Defined in [`db/schema.sql`](db/schema.sql) and applied by `scripts/migrate.js`. The high-volume tables are partitioned by day, and the collectors create partitions ahead of time.

| Group | Tables |
| --- | --- |
| Kalshi market data | `kalshi_markets` (metadata, strikes, official `expiration_value`), `kalshi_book_snapshots` (1s books: best bid/ask, mid, spread, depth), `kalshi_book_deltas` (raw WS deltas), `kalshi_trades`, `kalshi_candles_1m` |
| Index and spot | `index_ticks` (exchange mids, `proxy_composite`, Polymarket and Pyth relays), `spot_ticks`, `spot_bars_1s` |
| Research datasets | `model_rows` (one row per market-minute: normalized distance-to-strike `z`, quotes, next-minute fills, outcome), `settlement_screens`, `window_path_stats`, `window_path_prefix` |
| Live analytics | `dislocation_events`, `paper_trades`, `paper_equity` |
| Operations | `collector_heartbeats`, `clock_sync`, `backfill_progress`, `spot_dl_state` |

### Repository layout

```
src/collectors/   live WebSocket collectors (Kalshi books/trades; exchange + relay price feeds)
src/backfill/     resumable historical backfills (Kalshi; Coinbase/Kraken spot history)
src/research/     studies, the fair-market demo, fair-value models (analytic + Monte Carlo), dislocation
                  monitor, paper engine; cross-crypto/ has its own plan, downloader and tests
src/report/       data-quality report and the live board (HTTP + SSE) with paper desk and rules pages
src/lib/          config + startup checks, pg pool/partitions/buffered inserts, Kalshi auth/REST helpers,
                  pure helpers (fees, statistics, the dip rule, time windows, order book, paper-fill
                  rules), shutdown, logging
db/schema.sql     full schema
scripts/          migrate, README figures, dashboard snapshot builder, retention/archival, status pings
test/             unit tests (see Tests): no database, network or credentials needed
docs/             README figures and dashboard screenshot
.github/          CI workflow (Node 20: npm ci, syntax check, npm test)
reports/          generated study reports and two static dashboard snapshots
lessons/          one-page post-mortems of API quirks, data pitfalls and methodology mistakes
NOTES.md          verified API facts (Kalshi, BRTI, Polymarket, Pyth) with sources
```

## Running it

### Requirements

- Node.js 20+
- PostgreSQL 16
- [PM2](https://pm2.keymetrics.io/) for the long-running processes
- A Kalshi API key, needed **only** for the live order-book collector. Backfills and all historical studies use public endpoints.

### Setup

```bash
# 1. Database
createuser btc --pwprompt
createdb btc_research --owner btc

# 2. Dependencies
npm ci

# 3. Configuration
cp .env.example .env
#    edit .env: database credentials, and optionally Kalshi key ID + path to the private key PEM
#    (keep the PEM outside the repository; .gitignore blocks *.pem / *.key as a backstop)

# 4. Schema
npm run migrate
```

Every environment variable is listed with a one-line description in [`.env.example`](.env.example). Each program checks its settings before doing anything else and, if one is missing or invalid, exits with a message naming the variable (for example `PGUSER`, a Kalshi key file that is not found, or `SNAPSHOT_INTERVAL_MS=fast`). It also explains the usual PostgreSQL connection errors (server down, wrong password, missing database or tables). Secret values are never printed.

### Tests

```bash
npm test                 # the whole suite
node test/run.js fees    # only test files whose name contains "fees"
npm run check            # node --check on every JavaScript file (what CI also runs)
```

[`test/run.js`](test/run.js) runs every `test/*.test.js` in its own process: **714 checks in 19 files**, a few seconds, with no database, network or credentials (synthetic data and fake query functions only). CI runs the same thing on every push and pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml): Node 20, `npm ci`, `node --check` on every JavaScript file, `npm test`).

| Test file | What it pins down |
| --- | --- |
| `math.test.js` | Fee vs **all 21 rows** of Kalshi's published fee table, normal CDF/quantiles, Wilson CI, the calibration engine on synthetic data, effective-horizon variance. See [lessons/float-ceiling-fee-bug.md](lessons/float-ceiling-fee-bug.md) for why the whole table is checked |
| `fees.test.js` | Whole-order fee rounding (a 1-lot pays the 1¢ minimum), YES/NO symmetry, amortised per-contract fees, the float-ceiling traps |
| `windows.test.js` | The 60-second settlement average over `[close-60s, close)`, 15-minute windows, effective horizon, composite and realized sigma, UTC day keys and daily partitions under US daylight-saving changes (run under five host time zones) |
| `calibration.test.js` | Price/time bucket boundaries, the per-candle accumulator, Wilson/z cells, Brier, log loss, drawdown and t-stats, clustering by market |
| `backtest.test.js` | Look-ahead-free fills: decide at minute *t*, fill at the next minute's opening quote with the exact fee, one trade per market, outcomes and later rows never influence a decision; day split; logistic fit; dip, prefix-quote and lead-lag rules |
| `phantom-edge.test.js` | The demo's simulated prices are fair in every price range, the average-quote test finds an edge in them anyway, the first-quote and purchase tests don't, and the "real" column matches the published reports |
| `cross-crypto.test.js` | The nine-coin study on simulated markets: fair ones come out clean, planted pushes are caught, settings fitted on one period are reused unchanged on the others |
| `lone.test.js` | Strict lone flips against reversals that happen together, the linked and independent baselines, the planted check |
| `replicate.test.js` | The rerun on later data: both cost stand-ins, all 52 calibration cells, the averaging gap on fair simulated markets |
| `dataset.test.js` | Model rows (quote at *t*, fill quote from the next candle), settlement screens, path statistics and prefix rows, freshness rules, Monte Carlo fair value vs the analytic one |
| `config.test.js`, `env.test.js`, `startup.test.js` | Environment parsing and validation, agreement with `.env.example`, key-file checks, and that every entry point refuses to start on a missing setting without connecting to anything |
| `db.test.js` | Insert chunking under the 65535-parameter limit, which database failures are retried, re-queueing unwritten rows, market-row mapping, partitions, backoff |
| `orderbook.test.js`, `lifecycle.test.js` | Order-book maintenance (integer quantities, no float dust, sequence gaps), graceful shutdown and unhandled-rejection handling |
| `paper.test.js`, `auth.test.js`, `guardrails.test.js` | Paper-desk fill rules, the websocket request signature, and a source scan that enforces the "no order placement" rule below |

### Historical research pipeline (no Kalshi key needed)

```bash
npm run backfill                 # Kalshi markets, settlements, 1-min candles, trades (hours; resumable)
#   node src/backfill/backfill-kalshi.js candles --skip-markets   # candles only, faster first pass
npm run spot-history             # Coinbase + Kraken trades -> 1s bars (hours; resumable)
npm run dataset                  # build model_rows + settlement_screens
npm run calibration              # calibration grid, reversal and hour-of-day panels
npm run calibration:conditional  # index-vs-quote disagreement panels
npm run backtest                 # fit fair-value model on train days, backtest on held-out days
node src/research/dip-backtest.js
node src/research/path-analysis.js
node src/research/prefix-quote-study.js
node src/research/crypto-lag-study.js
```

Each study writes a dated Markdown report to `reports/`.

### Live capture

```bash
mkdir -p logs
pm2 start ecosystem.config.js    # collector-kalshi, collector-prices, dislocation-monitor
pm2 start src/report/live-board.js --name live-board --kill-timeout 8000
pm2 start src/research/paper-engine.js --name paper-engine --kill-timeout 8000
pm2 save
npm run report -- 24             # data-quality report over the last 24h
```

The live board serves on `http://127.0.0.1:8791` by default (`LIVE_BOARD_HOST` / `LIVE_BOARD_PORT`). It has a live window view with rendered formulas, the paper desk at `/paper`, and strategy rules at `/rules`. Top-of-book changes are pushed from the collector through `pg_notify` and relayed to the browser over Server-Sent Events.

**Shutdown and outages.** On `SIGINT`/`SIGTERM` (`pm2 stop` or `restart`) the collectors stop reconnecting, flush their buffered rows and close the pool before exiting; `--kill-timeout 8000` (set in `ecosystem.config.js`) gives them time to do so. If PostgreSQL is briefly unavailable, rows that failed to insert stay buffered (capped at 200k rows per table, oldest dropped first) and are retried instead of being dropped. A feed that goes silent without closing is reconnected after 60 seconds.

**Storage.** Full-depth capture writes several GB per day. `scripts/retention.sql` prunes aged partitions. `scripts/setup-archive.sh` and `scripts/archive-partitions.sql` move cold partitions to a PostgreSQL tablespace on an external drive instead, so nothing is lost. `scripts/retention-loop.sh` runs whichever applies every 6 hours.

**Alerts.** If `NTFY_TOPIC` is set, the dislocation monitor, `scripts/status-ping.sh`, and the retention loop push short notifications to [ntfy.sh](https://ntfy.sh).

## How the studies work

- **Calibration** (`calibration.js`): bucket every quoted moment by price and minutes-to-expiry, then compare the mean quote with the realized YES frequency. It reports gap, z-score, Wilson interval, and EV after the exact taker fee for both sides, and applies a Bonferroni-adjusted threshold across the grid. A clustered addendum re-runs the key panels with one unit per market, because candles in the same market share an outcome.
- **Conditional calibration** (`conditional-calibration.js`): restricts the sample to minutes where the BRTI proxy and the quoted book disagree, using normalized distance `z = x / (σ·√τ_eff)`. τ_eff accounts for the 60-second settlement average (τ − 2D/3, verified in the tests). A freshness split separates fresh index spikes from slow drift.
- **Fair-value model and backtest** (`fit-and-backtest.js`): logistic `P(up) = σ(a + b·z)` fit on train days only. Fills happen at the *next* minute's opening quote, never same-minute data, with exact per-order fee rounding. It compares Brier score with the market mid over identical rows, sweeps thresholds as a pattern rather than cherry-picking the best one, and includes a settlement-window push/reversal screen.
- **Monte Carlo fair value** (`mc-fair.js`): block bootstrap of recent empirical 1-second returns with an exact simulation of the 60-second settlement average, used alongside the analytic Φ(z).
- **Path analysis and prefix-quote study**: strike-anchored 1s paths per window, time-above and hover-distance statistics, and an out-of-sample test of an empirical "windows like this" lookup against live quotes.
- **Paper engine** (`paper-engine.js`): several simulated strategies on separate virtual books. Taker entries fill at the captured ask plus fee. Maker entries fill only when a captured trade prints strictly through the resting price. Risk limits and a kill file stop simulated entries. The engine never sends orders.

### Known limitations

- **The original quotes are gone.** The database behind the August reports was deleted in September 2026 to free disk space, so those tables can't be rebuilt number for number. The pipeline still runs on fresh data from Kalshi's public endpoints.
- **Up to one second of look-ahead in the spot input.** One-second bars are stamped with the start of their second, and `build-dataset.js` and `crypto-lag-study.js` read the bar stamped at the decision time, so it can include trades up to 0.999 s later. Fills are not affected: they always use the next minute's quote. A leak like this could only flatter a strategy, and the studies found no edge even with it.
- **A 14¢/16¢ quote falls outside the "mid ≤ 15¢" panels.** Its floating-point mid is 0.15000000000000002, so `dip-backtest.js` and the reversal panel in `calibration.js` leave it out. The published reports were produced with this behaviour.

## Lessons

[`lessons/`](lessons/) holds 16 short post-mortems, one per file: what happened and why it mattered. Examples:

- A per-subscription (not per-market) WebSocket sequence counter that would have caused a snapshot-request storm
- Floating-point dust that left phantom order-book levels, which showed up as negative spreads
- A frozen exchange feed silently averaged into the index proxy, caught by decomposing residuals per venue
- Why comparing outcomes to an *average* quote creates edges that can't be traded
- Operational lessons: `caffeinate` doesn't keep a laptop awake on battery, and order-book depth can never be backfilled

## Guardrails

- **No live trading code.** The paper engine and dashboards only read market data and write simulated records. `test/guardrails.test.js` enforces it by scanning the source: no order or portfolio endpoints, requests only ever signed for `GET`, every outbound `POST` goes to the optional ntfy.sh notifier, and no key material in the tree.
- **No market manipulation.** The project measures and models settlement-index behavior. It never trades the underlying to influence a settlement.
- **Secrets stay out of the tree.** Credentials come from `.env` (ignored by git), and the Kalshi private key is referenced by path only.

## Disclaimer

This is a personal research project, shared to show the engineering and the methodology. It is not investment, trading, or financial advice, and nothing here recommends trading any contract. Prediction-market trading carries risk of loss. Kalshi, CF Benchmarks, Pyth, Polymarket and the exchanges named above are referenced only as data sources. This project is not affiliated with them. Check each venue's API terms before collecting data.
