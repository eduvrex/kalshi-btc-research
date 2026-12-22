# Linked coins, late flips and thin markets

22 December 2026. Tests and rules: [PLAN.md](../src/research/cross-crypto/PLAN.md), committed before the results.
All estimates: [cross-crypto-results.json](cross-crypto-results.json).

## The thesis

1. The yes/no outcomes of Kalshi's 15-minute crypto markets move together, and sometimes one coin is pushed in the last
   minutes so that it flips while the others don't.
2. When trading is thin, or after hours, prices are less predictable and easier for one person to move to their advantage.

## The answer

| Part of the thesis | Verdict | Why |
| --- | --- | --- |
| Outcomes are linked | **Holds** | All nine coins finished the same way in 33.8% of windows. Unrelated coins would do that in 0.4% |
| One coin gets flipped at the end | **Not found** | Lone coins flipped 1,279 times when their prices implied 1,249. Late moves did not fade afterwards the way a push would |
| Less predictable when thin or after hours | **Not found** | Prices were as accurate after hours as in business hours, and nearly as accurate in thin windows |
| Easier to move after hours | **Holds in part** | Each dollar traded went with a 1.7 to 2.1 times larger move, but only because far less money trades then |
| Used to someone's advantage | **Not found** | Flips and fading moves were no more common in thin or after-hours windows |
| People overpay for the straggler | **Not confirmed** | The undecided coin joined the others about 2 points less often than priced, twice, but the planned test on fresh data could not rule out chance |

"Not found" is not "never happens". These tests would have noticed pushes in roughly 1 of every 200 set-ups or more.
Rarer ones would hide in the noise.

## Part 1: the coins are linked

![All nine coins finished the same way in 33.8% of windows, against 0.4% if they were unrelated](../docs/cross-crypto-links.svg)

Over 16,495 windows from 1 July to 21 December, the average correlation between two coins' results was 0.48. Bitcoin and
Ethereum were closest (0.66); BNB and NEAR were furthest apart (0.37).

Two checks that this is real:

- Pairing each coin with a different window's results removes the link completely (0.00).
- It isn't only Bitcoin pulling everything. Among windows where Bitcoin rose, the other eight still agreed with each
  other (0.28), and the same when it fell (0.29).

## Part 1: nobody seems to flip the odd one out

![Estimates for the lone-flip and fading tests sit on the fair line in every period and group](../docs/cross-crypto.svg)

**Flips against prices.** With 3 minutes left, take every coin priced at 70¢ or more on the same side as at least 6 of the
other 8. In 26,708 such cases, the coin finished the other way 1,279 times. Their own prices implied 1,249. The ratio is
1.02 (95% interval 0.94 to 1.11), where 1 means exactly as often as priced. Checking at 1, 2, 4 or 5 minutes
left gives 1.04 to 1.08, price cut-offs from 60¢ to 90¢ give 0.85 to 1.04, and single coins give 0.91 to 1.09. Every one of
those intervals includes 1. Late October came out at 1.17, which is within chance
(interval 1.00 to 1.36), and November (1.01) and December (0.98) did not repeat it.

**Fading.** A push with no news behind it should come back once the market has settled. Among 3,656 markets that were still
undecided with a minute left, the coin's own final-minute move faded no more than its ordinary moves did (-3 points,
interval -13 to +7).

**Two sharper tests**, added after seeing those results and written down before being run:

- *Finishing just across the line.* Someone paying to flip a coin would stop once it was across. That would leave too many
  official settlements barely on the wrong side. Among 111,851 markets there were slightly too **few** (+0.028, interval
  +0.008 to +0.048), the opposite of the prediction. Simulated fair markets lean the same way by about +0.01, so
  this is not evidence of anything on its own.
- *Spikes that fade.* Sudden one-minute moves that quickly reverse were no more common in the final minute than in ordinary
  minutes: 0.93 times as common (interval 0.72 to 1.20). In simulated markets this test catches pushes in 1 market in 500.

Trading volume before a lone flip was also normal: no sign of someone buying the cheap side early.

**Before and after a launch.** Zcash and NEAR only got these markets on 30 June. If traders pushed prices to win them,
final-minute moves on Coinbase should fade more after that date than before. They faded slightly less (change -0.11,
interval -0.38 to +0.17), and coins that already had markets did not change (-0.01). This test is weak on its own, but it
gives the thesis no support.

## Part 2: thin and after-hours markets

"After hours" means any time outside Monday to Friday, 9:00 to 17:00 in New York. Two things were surprising.

**Kalshi is not quieter after hours.** The typical market outside Bitcoin traded 78,419 contracts after hours and 68,858 in
business hours, with the same half-cent spread. The coins themselves are quieter: on Coinbase, a typical after-hours minute
sees 34% to 68% of the business-hours money.

**Prices stay accurate.** Squared surprise at 3 minutes left, where 1.00 means the prices were exactly as uncertain as
they should be, was 0.98 after hours and 1.06 in business hours in November, and 0.99 against 1.05 in December. If
anything, after hours was the more predictable time. Thin windows looked a little less predictable than busy ones in
November (+0.08) but not reliably in December (+0.03), and the difference does not survive the correction for running six tests.

**Easier to move, but for a plain reason.** Per dollar traded, coins moved 1.7 to 2.1 times as much after hours, in all three
periods. But when only minutes with the *same* amount of trading are compared, after-hours moves are slightly smaller
(0.89 to 0.98 times). So the market is thinner after hours because less money is there, not because each dollar counts for
more. That is a real exposure, and nothing here shows anyone using it.

## One lead: overpaying for the straggler

If people are fooled into thinking the coins will finish together, they should overpay for the one that is still undecided.
So with 3 minutes left, take each coin between 30¢ and 70¢ while at least 6 of the other 8 agree, and compare how
often it joined them with what the market charged for that.

| Data | Joined | Priced | Gap in points (95% interval) | Markets |
| --- | --- | --- | --- | --- |
| November and December, where the idea was first tested | 51.0% | 53.4% | -2.4 (-5.1 to +0.4) | 2,382 |
| 1 September to 1 November, fresh data, run once | 50.5% | 52.6% | -2.1 (-4.7 to +0.5) | 2,022 |

The plan said this would count only if the fresh interval was entirely below zero. It wasn't, so it is **not confirmed**.

It is still the one result that leans the way the thesis predicts, and by nearly the same amount both times
(though inside the first period it was uneven: -0.8 in November, -4.5 in December). All four months together give -2.3 points (-4.2 to -0.3). That combination was not planned, and half of it is the data that
suggested the idea, so it is a reason to test again and not a finding. Settling it would take four to five months of new
data. Even if it is real, the gap is smaller than half the spread plus Kalshi's fee on such a trade (about 2.7¢), and it would show
people paying too much for a pattern, not someone creating one.

## All six planned tests

| Test | Fair | November | December | 23 Oct to 1 Nov |
| --- | --- | --- | --- | --- |
| P1 Correlation of outcomes | 0 | **0.551** (0.526 to 0.573) | **0.480** (0.447 to 0.518) | **0.519** (0.465 to 0.569) |
| P2 Lone flips over priced flips | 1 | 1.011 (0.899 to 1.127) | 0.976 (0.835 to 1.123) | 1.175 (0.999 to 1.355) |
| P3 Extra fade of the final-minute move | 0 | 0.022 (-0.134 to 0.184) | -0.126 (-0.266 to 0.031) | 0.111 (-0.195 to 0.376) |
| P4 Surprise, after hours minus business hours | 0 | -0.080 (-0.161 to 0.000) | -0.066 (-0.165 to 0.047) | -0.044 (-0.229 to 0.099) |
| P5 Surprise, thin minus busy windows | 0 | 0.079 (0.015 to 0.143) | 0.031 (-0.057 to 0.118) | 0.057 (-0.129 to 0.269) |
| P6 Move per dollar, after hours over business hours | 1 | **1.93** (1.65 to 2.22) | **1.72** (1.38 to 2.10) | **2.06** (1.56 to 2.68) |

Bold passes a Holm correction at 5%. Intervals come from resampling whole days. Settings were fitted on November only
and frozen before December was run; December and October were each run once. In the last column, prices start on 24 October,
where Kalshi's bulk data begins.

## What this can't show

- **Rare or careful manipulation.** Up to about 1 push in 200 set-ups would fit the flip test. One person doing it a few
  times a month would not be visible here.
- **Intent, or who traded.** Public data has no names. Only Kalshi or the exchanges could look at that.
- **Where a push happens.** The fading tests use Coinbase, one of the exchanges behind the settlement index. A push on another
  one shows up in the flip and finish-line tests, but not in those two.
- **Moves shorter than a minute.** Kalshi settles on a 60-second average, which already blunts them.

This report measures how exposed these markets look. It leaves out what a push would cost or when it would work best.

## Run it yourself

```bash
node src/research/cross-crypto/fetch.js markets
node src/research/cross-crypto/fetch.js candles --from 2026-10-24
node src/research/cross-crypto/fetch.js spot --from 2026-08-31
node src/research/cross-crypto/run.js development    # then confirmation, replication
```

Kalshi's bulk prices only go back about 60 days, so `candles` returns less as time passes. The straggler and launch tests
need two more downloads. The first takes about an hour:

```bash
node src/research/cross-crypto/fetch.js archive --from 2026-09-01 --to 2026-10-24
node src/research/cross-crypto/fetch.js spot --from 2026-05-31 --to 2026-08-02 --coins BTC,DOGE,HYPE,ZEC,NEAR
node src/research/cross-crypto/report.js             # every number and both charts
```

No API key, database or install is needed. `node test/run.js cross-crypto` checks the method on simulated markets: fair
ones must come out clean, and ones with planted pushes must be caught.
