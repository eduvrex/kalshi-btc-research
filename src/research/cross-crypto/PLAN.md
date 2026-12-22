# Test plan: linked coins, late flips and thin markets

Written on 2026-12-22, before any result was computed. The commit that adds this file comes before the
commit that adds the results. Anything decided later is labelled "exploratory" in the report.

## The thesis

1. The yes/no outcomes of Kalshi's 15-minute crypto markets move together. Sometimes all coins look set to
   finish the same way, and then one is pushed in the last minutes so that it flips.
2. When trading is thin or it is after hours, the price is less predictable and one person can move it more
   easily, to their own advantage.

## What would count against it

Late flips are not proof of anything on their own. A contract at 90¢ should lose 10% of the time. So the
question is never "did coins flip late?" but "did they flip **more often than their price said**, and did the
price behave as if it had been pushed?" A push that has no news behind it should fade once the market has settled.

Public prices can show a pattern that fits manipulation. They cannot show intent, or who traded.

## Data

- Markets: BTC, ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC and NEAR, every settled 15-minute window.
- Kalshi 1-minute candles (bid, ask, volume) and Coinbase 1-minute prices. Coinbase is one of the exchanges
  behind the settlement index.
- **Development period:** windows closing 2 to 30 November 2026. Code is written and debugged on this.
- **Confirmation period:** 1 to 21 December 2026. Run once, after the code is frozen.
- **Replication period:** 1 September to 1 November 2026, if the download fits on disk. Run once.

Definitions, fixed now:

- `T` is the close of a window. A quote "at 3 minutes left" is the closing bid and ask of the 1-minute candle
  ending at `T - 3 min`. The price is the midpoint. A quote counts only if 0 <= bid < ask < 1.
- **After hours** is any time outside Monday to Friday, 9:00 to 17:00 New York time. Thanksgiving Day counts as after hours.
- **Thin** and **busy** windows are the bottom and top quarter, coin by coin, of contracts traded from the open
  until 4 minutes before the close. The cut-offs come from the development period.
- A coin's **own move** in a minute is its return minus beta times Bitcoin's return. Beta is estimated by
  least squares on the development period. Own moves are divided by the coin's own standard deviation and capped at 5.
  Bitcoin is left out of tests that need an own move.
- One price per market at a fixed time. Never an average over a state: `npm run demo` shows how that invents edges.

## Primary tests

| | Question | Statistic | The thesis predicts | A fair market predicts |
| --- | --- | --- | --- | --- |
| P1 | Do outcomes move together? | Mean correlation of yes/no results over the 36 pairs | above 0 | 0 if unrelated |
| P2 | Do lone coins flip more than priced? | At 3 minutes left, at least 6 of the other 8 coins are priced at 70¢ or more on one side and so is this coin. Flips divided by the flips its own price implied | above 1 | 1 |
| P3 | Do late moves look like pushes? | Share of the coin's own move in the final minute given back over the next 5 minutes, when the market was undecided with 1 minute left (20¢ to 80¢), minus the same share for ordinary minutes 7, 8 and 9 minutes after the close | above 0 | 0 |
| P4 | Are results less predictable after hours? | Squared surprise at 3 minutes left, sum of (result - price)² over sum of price × (1 - price), after hours minus business hours | above 0 | 0 |
| P5 | Are results less predictable in thin windows? | The same, thin minus busy | above 0 | 0 |
| P6 | Is the price easier to move after hours? | Own move per dollar traded on Coinbase, median by coin, after hours over business hours, geometric mean over coins | above 1 | 1 |

P3 uses minutes after the close as its comparison because choosing windows that are undecided at the end would
make earlier minutes look as if they reverse even in a random walk.

Confidence intervals come from resampling whole days 2,000 times, because markets in the same window and windows
in the same day are not independent. The six p-values are two-sided and Holm-corrected at 5%.

## How the verdict is decided

- **"Outcomes are linked"** holds if P1 does.
- **"One coin gets flipped"** holds only if P2 and P3 both point the predicted way and pass in the development
  and confirmation periods. One without the other is mixed evidence. Neither is no evidence.
- **"Less predictable when thin or after hours"** holds if P4 or P5 passes in both periods.
- **"Easier to move"** holds if P6 passes in both periods.
- **"Used to someone's advantage"** needs P2 or P3 to be clearly stronger in thin or after-hours windows. That
  comparison is secondary, because it has less data.

A result that fails is reported just as prominently, together with the smallest effect the test could have seen.

## Secondary checks

- P2 and P3 split by thin/busy, after hours/business hours, and coin.
- P2 with 1, 2, 4 and 5 minutes left, with 60¢ and 80¢ cut-offs, and leaving out one coin at a time.
- P2 when the other coins do **not** agree, to separate "one coin was picked off" from ordinary mispricing.
- Trading volume in the final minutes before a lone flip, against markets with the same price that did not flip.
- P3 around each coin's Kalshi launch, if the launch falls inside the available history.
- **Controls on simulated markets.** A fair, correlated market with no pushing must give P2 = 1 and P3 to P5 = 0.
  The same market with pushes added must be caught. If the code fails either, the results mean nothing.

## Out of scope

This measures how exposed these markets look. It does not say how to move one: no costs, sizes, targets or timing.

## Changes made before any result was seen

- The replication period is 23 October to 1 November 2026 instead of 1 September to 1 November. Kalshi's bulk price
  endpoint returns nothing older than about 60 days, and the archive endpoint would need more than 40,000 requests.
- "Minutes 7, 8 and 9 after the close" means the 7th, 8th and 9th minute, so that their five following minutes end
  before the next settlement minute starts.

## Follow-up tests

Designed on 2026-12-22 **after** seeing P1 to P6 for November and December, and written down before running them. They
exist because P2 and P3 can only see pushes that are fairly common. Both are reported whatever they show.

- **F1, finishing just across the line.** Someone paying to flip a coin has no reason to push it further than needed.
  So pushes would leave too many coins barely on the wrong side of the line and too few barely on the right side.
  Data: every window since all nine coins existed (1 July to 21 December 2026), official strikes and settlements only.
  For each coin, when at least 6 of the other 8 finished the same way, take its margin (log of settlement over
  strike) in that direction, divided by the median absolute margin of its previous 96 windows. Exact ties are dropped.
  With h = 0.25, count margins in (0, h), (-h, 0), (h, 2h) and (-2h, -h). If margins are spread smoothly, the first
  count minus the second equals a third of the third minus the fourth. The gap from that, divided by the first two
  counts together, is the statistic: 0 if smooth, **negative if coins are pushed across**. Repeated with h = 0.1
  and 0.5, for July to September and October to December, after hours and business hours, and by coin.
- **F2, spikes that fade.** Own moves of 4 standard deviations or more in one minute, at least half given back within 5
  minutes. The rate in the final minute of a window over the average rate in minutes 6 to 13. The thesis predicts more
  than 1. Data: Coinbase, 2 November to 21 December.

Both are first run on simulated markets with and without pushes.

- **F3, overpaying for the straggler.** Written down after F1 and F2 were run and before F3 was. If people are fooled
  into thinking the coins will finish together, they overpay for the coin that is still undecided. With 3 minutes left,
  at least 6 of the other 8 coins at 70¢ or more on one side and this coin between 30¢ and 70¢: how often it finishes
  with the group, minus the price of that. 0 if fair, **negative if people overpay**. November and December, together
  and apart, thin and after-hours windows.
- **Descriptive, not a test:** contracts traded, spread and share of lone flips, after hours and in business hours.

## Fresh data for F3

F3 came out negative but not clearly so (-2.4 points, 95% interval -5.1 to +0.4, November and December), so it gets one
more test on data nobody has looked at: **1 September to 1 November 2026**, run once, two-sided at 5%. It counts as
confirmed only if that interval is entirely below 0. The archive endpoint is slow, so quotes before 23 October are only
fetched for windows where Coinbase prices at 3 minutes left suggest a straggler: at least 6 of the other 8 coins more
than 0.4 typical moves away from their starting price on the same side, and one coin within 0.5 of its own. "Typical
move" is the coin's 1-minute standard deviation over the previous day, times the square root of 3. In November this
picks 38% of windows and keeps 67% of the stragglers. It uses nothing that happens after the quote, so it cannot tilt
the result.

Corrected before running it: the bulk quotes turned out to start on 24 October, not 23 October, so 23 October was
fetched from the archive with the same filter. The primary tests for 23 October to 1 November never had quotes for that
first day and still do not use them. On 12 markets available from both sources, all 60 quotes checked were identical.
