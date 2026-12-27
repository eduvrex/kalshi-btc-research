# The Bitcoin finding on later data

27 December 2026. Code: [`replicate.js`](../src/research/replicate.js).

This reruns the August study on windows after its sample ended. **It was not planned before looking at other results from
the same period**: the nine-coin study had already used these dates. It was done after an outside review.

## Data

5,600 KXBTC15M windows closing after 24 October 2026, up to 22 December 2026 00:00 UTC, with 76,949 quoted minutes
(1,451 crossed or degenerate ones skipped). These are the quotes downloaded for the nine-coin study. Quotes between the
August sample and 24 October were downloaded only for selected windows, so they are not used.

The bucketing, dip rule and statistics are the original code. One thing could not be repeated: the original bought at the
**next minute's opening ask**, and these downloads hold closing quotes only. The cost is shown with two stand-ins, and
neither is the original fill.

## Does the averaging gap come back?

Yes, and it goes away again at the first quote.

| | August sample | 24 October to 21 December |
| --- | --- | --- |
| Markets that dipped to 15¢ or less with 2 to 5 minutes left | 2,830 | 2,495 |
| Average midpoint during the dip | 4.8% | 4.9% |
| Came true | 6.7% | 7.2% (Wilson 95%: 6.3 to 8.3) |
| Gap against the average midpoint | +1.9 points (z 4.7) | +2.3 points (z 5.2; 95% by day +1.3 to +3.2) |
| Midpoint at the first qualifying quote | 6.8% | 6.8% |
| Gap against the first quote | -0.1 points | +0.4 points (95% by day -0.6 to +1.4) |

| Buying, with the exchange fee | Cost | Return on cost (95% by day) |
| --- | --- | --- |
| August: next minute's opening ask | 7.4¢ | -10.3% |
| Now: signal minute's closing ask | 7.5¢ | -3.4% (-16.6 to +9.8) |
| Now: next minute's closing ask | 7.1¢ | +1.0% (-11.4 to +13.2) |

All 2,495 signals have both stand-in prices. Both intervals include zero, so this sample shows neither a profit nor a
clear loss. The August result of -10.3% was not repeated as a number.

## Calibration, 13 price ranges

All times to expiry together. The gap is how often it came true minus the quoted midpoint. Quotes within a market share
one result, so the intervals resample whole days.

| quoted | quotes | markets | mean quoted % | came true % | gap, points | 95% interval |
| --- | --- | --- | --- | --- | --- | --- |
| 0.00-0.05 | 8539 | 2480 | 1.5 | 1.3 | -0.1 | -0.5 to +0.3 |
| 0.05-0.10 | 3350 | 1895 | 7.4 | 6.9 | -0.5 | -1.7 to +0.7 |
| 0.10-0.15 | 2903 | 1808 | 12.5 | 12.3 | -0.2 | -1.9 to +1.5 |
| 0.15-0.25 | 6245 | 2733 | 20.1 | 18.8 | -1.3 | -3.0 to +0.4 |
| 0.25-0.35 | 7047 | 3131 | 30.2 | 29.1 | -1.1 | -2.9 to +0.8 |
| 0.35-0.45 | 8183 | 3545 | 40.0 | 39.7 | -0.3 | -2.5 to +1.9 |
| 0.45-0.55 | 8592 | 3725 | 50.0 | 48.2 | -1.8 | -3.9 to +0.2 |
| 0.55-0.65 | 7827 | 3457 | 59.9 | 58.0 | -1.9 | -4.0 to +0.1 |
| 0.65-0.75 | 6715 | 2980 | 69.8 | 67.1 | -2.8 | -4.7 to -0.8 |
| 0.75-0.85 | 5603 | 2492 | 79.9 | 78.6 | -1.3 | -3.1 to +0.5 |
| 0.85-0.90 | 2571 | 1606 | 87.5 | 86.6 | -0.9 | -2.7 to +0.9 |
| 0.90-0.95 | 2974 | 1685 | 92.6 | 92.9 | +0.3 | -0.9 to +1.6 |
| 0.95-1.00 | 6400 | 2170 | 98.3 | 98.9 | +0.6 | +0.2 to +1.0 |

The largest gap is -2.8 points (quoted 65 to 75¢). In August the largest was +2.7 points (75 to 85¢), in the other
direction. All 13 ranges are again within 3 points.

## Calibration, every cell

All 52 cells, including the 8 with fewer than 100 quotes. z is the original statistic, which treats every quote as
independent and so overstates certainty.

| quoted | mins left | n | mean quoted % | came true % | gap, points | z |
| --- | --- | --- | --- | --- | --- | --- |
| 0.00-0.05 | 0-2 | 2363 | 0.5 | 0.4 | -0.1 | -0.48 |
| 0.00-0.05 | 2-5 | 4206 | 1.4 | 1.5 | +0.1 | 0.68 |
| 0.00-0.05 | 5-10 | 1911 | 2.7 | 1.9 | -0.8 | -2.17 |
| 0.00-0.05 | 10-16 | 59 | 3.7 | 6.8 | +3.1 | 1.27 |
| 0.05-0.10 | 0-2 | 143 | 7.2 | 8.4 | +1.2 | 0.56 |
| 0.05-0.10 | 2-5 | 1088 | 7.2 | 7.0 | -0.3 | -0.32 |
| 0.05-0.10 | 5-10 | 1793 | 7.4 | 7.1 | -0.4 | -0.59 |
| 0.05-0.10 | 10-16 | 326 | 7.8 | 4.6 | -3.2 | -2.15 |
| 0.10-0.15 | 0-2 | 100 | 12.6 | 9.0 | -3.6 | -1.10 |
| 0.10-0.15 | 2-5 | 686 | 12.4 | 14.0 | +1.6 | 1.30 |
| 0.10-0.15 | 5-10 | 1540 | 12.5 | 12.1 | -0.3 | -0.40 |
| 0.10-0.15 | 10-16 | 577 | 12.7 | 11.3 | -1.4 | -1.04 |
| 0.15-0.25 | 0-2 | 138 | 19.4 | 22.5 | +3.1 | 0.92 |
| 0.15-0.25 | 2-5 | 981 | 19.7 | 21.3 | +1.6 | 1.29 |
| 0.15-0.25 | 5-10 | 2975 | 19.9 | 17.7 | -2.3 | -3.08 |
| 0.15-0.25 | 10-16 | 2151 | 20.5 | 19.1 | -1.5 | -1.69 |
| 0.25-0.35 | 0-2 | 93 | 29.7 | 35.5 | +5.8 | 1.21 |
| 0.25-0.35 | 2-5 | 766 | 29.7 | 31.2 | +1.5 | 0.89 |
| 0.25-0.35 | 5-10 | 2555 | 29.9 | 28.3 | -1.7 | -1.84 |
| 0.25-0.35 | 10-16 | 3633 | 30.4 | 29.1 | -1.3 | -1.76 |
| 0.35-0.45 | 0-2 | 71 | 39.1 | 33.8 | -5.3 | -0.92 |
| 0.35-0.45 | 2-5 | 751 | 40.1 | 40.6 | +0.5 | 0.26 |
| 0.35-0.45 | 5-10 | 2438 | 39.9 | 41.3 | +1.4 | 1.42 |
| 0.35-0.45 | 10-16 | 4923 | 40.1 | 38.9 | -1.2 | -1.71 |
| 0.45-0.55 | 0-2 | 64 | 50.6 | 56.3 | +5.7 | 0.91 |
| 0.45-0.55 | 2-5 | 685 | 50.0 | 45.7 | -4.3 | -2.24 |
| 0.45-0.55 | 5-10 | 2415 | 49.9 | 48.5 | -1.4 | -1.38 |
| 0.45-0.55 | 10-16 | 5428 | 50.0 | 48.2 | -1.8 | -2.60 |
| 0.55-0.65 | 0-2 | 71 | 60.5 | 56.3 | -4.2 | -0.72 |
| 0.55-0.65 | 2-5 | 682 | 59.9 | 57.0 | -2.9 | -1.55 |
| 0.55-0.65 | 5-10 | 2360 | 60.0 | 56.9 | -3.0 | -2.99 |
| 0.55-0.65 | 10-16 | 4714 | 59.8 | 58.7 | -1.2 | -1.63 |
| 0.65-0.75 | 0-2 | 94 | 70.7 | 74.5 | +3.8 | 0.81 |
| 0.65-0.75 | 2-5 | 776 | 70.0 | 69.1 | -1.0 | -0.59 |
| 0.65-0.75 | 5-10 | 2554 | 70.0 | 67.3 | -2.7 | -2.97 |
| 0.65-0.75 | 10-16 | 3291 | 69.6 | 66.2 | -3.5 | -4.31 |
| 0.75-0.85 | 0-2 | 124 | 80.0 | 83.9 | +3.9 | 1.08 |
| 0.75-0.85 | 2-5 | 913 | 80.2 | 79.1 | -1.1 | -0.84 |
| 0.75-0.85 | 5-10 | 2625 | 80.1 | 78.9 | -1.2 | -1.49 |
| 0.75-0.85 | 10-16 | 1941 | 79.6 | 77.7 | -1.9 | -2.05 |
| 0.85-0.90 | 0-2 | 78 | 87.8 | 85.9 | -1.9 | -0.50 |
| 0.85-0.90 | 2-5 | 615 | 87.6 | 86.5 | -1.1 | -0.79 |
| 0.85-0.90 | 5-10 | 1345 | 87.5 | 86.1 | -1.4 | -1.56 |
| 0.85-0.90 | 10-16 | 533 | 87.4 | 88.2 | +0.8 | 0.55 |
| 0.90-0.95 | 0-2 | 142 | 92.7 | 93.7 | +1.0 | 0.45 |
| 0.90-0.95 | 2-5 | 886 | 92.7 | 93.9 | +1.2 | 1.42 |
| 0.90-0.95 | 5-10 | 1600 | 92.6 | 92.3 | -0.3 | -0.50 |
| 0.90-0.95 | 10-16 | 346 | 92.2 | 93.1 | +0.8 | 0.58 |
| 0.95-1.00 | 0-2 | 964 | 98.9 | 99.3 | +0.4 | 1.07 |
| 0.95-1.00 | 2-5 | 3469 | 98.6 | 99.0 | +0.4 | 2.13 |
| 0.95-1.00 | 5-10 | 1889 | 97.4 | 98.5 | +1.0 | 2.82 |
| 0.95-1.00 | 10-16 | 78 | 96.6 | 98.7 | +2.2 | 1.05 |

- Among the 44 cells with 100 quotes or more, the largest gap is -4.3 points (45 to 55¢, 2 to 5 minutes, 685 quotes).
- Among all 52, the largest is +5.8 points (25 to 35¢, 0 to 2 minutes, 93 quotes).
- One cell passes the original multiple-comparison threshold (|z| above 3.25 here): 65 to 75¢ with 10 to 16 minutes
  left, -3.5 points (z -4.31).

## Run it

```bash
npm ci
node src/research/cross-crypto/fetch.js markets
node src/research/cross-crypto/fetch.js candles --from 2026-10-24
node src/research/replicate.js
```

Kalshi's bulk prices only go back about 60 days, so a later download covers less of this period.
