'use strict';

// Runs every test on every period and writes the numbers, tables and figures used in the report.
// Needs every download, including fetch.js archive and the launch prices (see launch.js).
//   reports/cross-crypto-results.json   all estimates with intervals
//   docs/cross-crypto.svg               the two late-flip tests, by period and group
//   docs/cross-crypto-links.svg         how often all nine coins finish the same way
// Prints the Markdown tables. Usage: node src/research/cross-crypto/report.js

const fs = require('fs');
const path = require('path');
const { PERIODS, runPeriod } = require('./run');
const { secondary } = require('./secondary');
const { followup, confirmStraggler, combinedStraggler } = require('./followup');
const { stress } = require('./stress');
const { launchCheck } = require('./launch');

const ROOT = path.join(__dirname, '..', '..', '..');
const NAMES = {
  P1: 'Outcomes move together (mean correlation)',
  P2: 'Lone flips over priced flips',
  P3: 'Extra fade of the final-minute move',
  P4: 'Surprise after hours minus business hours',
  P5: 'Surprise in thin minus busy windows',
  P6: 'Ease of moving, after hours over business hours'
};

const keep = (r) => r && Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v !== 'function').map(([k, v]) => [k, typeof v === 'number' ? Number(v.toPrecision(6)) : v]));

function collect() {
  const periods = {};
  for (const name of Object.keys(PERIODS)) {
    const { results } = runPeriod(name);
    periods[name] = Object.fromEntries(Object.entries(results).map(([k, r]) => [k, keep(r)]));
  }
  const { flips, fades, volume } = secondary(Object.keys(PERIODS));
  const all = (group) => Object.fromEntries(Object.entries(group).map(([k, r]) => [k, keep(r)]));
  const { line, spikes, straggler, hours } = followup();
  const { linked, mismatched, withoutBitcoin, ease } = stress();
  return {
    periods,
    pooled: { flips: all(flips), fades: all(fades), volume: keep(volume) },
    followup: { line: all(line), spikes: all(spikes), straggler: all(straggler), stragglerConfirmation: keep(confirmStraggler()), stragglerAllMonths: keep(combinedStraggler()), hours },
    links: { halfYear: keep(linked), mismatched: keep(mismatched), withoutBitcoin: all(withoutBitcoin) },
    ease,
    launch: launchCheck()
  };
}

const number = (v) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3));
const interval = (r) => `${number(r.value)} (${number(r.low)} to ${number(r.high)})`;

function tables({ periods }) {
  const names = Object.keys(periods);
  const lines = [`| Test | Fair | ${names.map((n) => n[0].toUpperCase() + n.slice(1)).join(' | ')} |`, `| --- | --- | ${names.map(() => '---').join(' | ')} |`];
  for (const [key, label] of Object.entries(NAMES)) {
    lines.push(`| ${key} ${label} | ${periods[names[0]][key].expected} | ${names.map((n) => `${interval(periods[n][key])}${periods[n][key].adjusted < 0.05 ? ' **' : ''}`).join(' | ')} |`);
  }
  return lines.join('\n');
}

// Dots with 95% intervals against a "fair" line, one panel per test.
function figure({ periods, pooled }) {
  const [INK, SOFT, LINE, GROUND, ANSWER] = ['#1b1e23', '#5b6470', '#d3d7dd', '#f3f4f6', '#2f6496'];
  const text = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size || 16}" fill="${o.fill || SOFT}" text-anchor="${o.anchor || 'start'}" font-weight="${o.weight || 400}">${s}</text>`;
  const rowsFor = (key, group) => [
    ['Late October', periods.replication[key]],
    ['November', periods.development[key]],
    ['December', periods.confirmation[key]],
    ['All three together', group[Object.keys(group)[0]]],
    ['After hours', group['after hours']],
    ['Thin windows', group['thin windows']]
  ];
  const panel = (left, title, note, rows, fair, [min, max], ticks, format) => {
    const [plot, width, top, step] = [left + 190, 250, 150, 44];
    const x = (v) => plot + ((Math.max(min, Math.min(max, v)) - min) / (max - min)) * width;
    const bottom = top + rows.length * step;
    const out = [text(left, 96, title, { size: 18, fill: INK, weight: 600 }), text(left, 120, note)];
    for (const t of ticks) out.push(`<path d="M${x(t)} ${top - 8}V${bottom - 14}" stroke="${LINE}"/>`, text(x(t), bottom + 8, format(t), { anchor: 'middle', size: 15 }));
    out.push(`<path d="M${x(fair)} ${top - 8}V${bottom - 14}" stroke="${ANSWER}" stroke-width="3"/>`);
    rows.forEach(([label, r], i) => {
      const y = top + i * step + 12;
      out.push(text(left, y + 5, label, { fill: INK, weight: i === 3 ? 600 : 400 }));
      out.push(`<path d="M${x(r.low).toFixed(1)} ${y}H${x(r.high).toFixed(1)}" stroke="${INK}" stroke-width="3"/><circle cx="${x(r.value).toFixed(1)}" cy="${y}" r="6" fill="${INK}" stroke="${GROUND}" stroke-width="2"/>`);
    });
    return out;
  };
  const body = [
    text(32, 46, 'Do lone coins get flipped at the last minute?', { size: 24, fill: INK, weight: 600 }),
    ...panel(32, 'Flips compared with the price', 'Blue line: exactly as often as priced', rowsFor('P2', pooled.flips), 1, [0.5, 1.5], [0.5, 0.75, 1, 1.25, 1.5], (v) => `${v}×`),
    ...panel(520, 'Final-minute moves that faded', 'Blue line: no more than ordinary moves', rowsFor('P3', pooled.fades), 0, [-0.45, 0.45], [-0.4, -0.2, 0, 0.2, 0.4], (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`),
    text(32, 470, 'Dots are estimates and bars are 95% intervals. The thesis predicts dots clearly to the right of both blue lines.')
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 496" width="1000" height="496" role="img" aria-label="Estimates and 95% intervals for the lone-flip and push-and-fade tests, by period and group." font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">\n<rect width="1000" height="496" fill="${GROUND}"/>\n${body.join('\n')}\n</svg>\n`;
}

// Three bars: what happened, what unrelated coins would do, and coins paired with the wrong windows.
function linksFigure({ links }) {
  const [INK, SOFT, GROUND, ANSWER] = ['#1b1e23', '#5b6470', '#f3f4f6', '#2f6496'];
  const text = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size || 17}" fill="${o.fill || SOFT}" font-weight="${o.weight || 400}">${s}</text>`;
  const rows = [
    ['What happened', links.halfYear.allSame, ANSWER],
    ['If the coins were unrelated', links.halfYear.allSameIfUnrelated, SOFT],
    ['Same results, windows mixed up', links.mismatched.allSame, SOFT]
  ];
  const body = [
    text(32, 46, 'How often all nine coins finish the same way', { size: 24, fill: INK, weight: 600 }),
    text(32, 76, `${links.halfYear.windows.toLocaleString('en-US')} fifteen-minute windows, 1 July to 21 December 2026`)
  ];
  rows.forEach(([label, share, color], i) => {
    const y = 108 + i * 52;
    const width = Math.max(3, share * 1350);
    body.push(text(32, y + 23, label, { fill: INK }), `<rect x="310" y="${y}" width="${width.toFixed(1)}" height="32" fill="${color}"/>`, text(310 + width + 12, y + 23, `${(share * 100).toFixed(1)}%`, { fill: INK, weight: 600 }));
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 276" width="900" height="276" role="img" aria-label="All nine coins finished the same way in ${(rows[0][1] * 100).toFixed(1)}% of windows, against ${(rows[1][1] * 100).toFixed(1)}% if they were unrelated." font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">\n<rect width="900" height="276" fill="${GROUND}"/>\n${body.join('\n')}\n</svg>\n`;
}

module.exports = { tables, figure, linksFigure };

if (require.main === module) {
  const results = collect();
  fs.writeFileSync(path.join(ROOT, 'reports', 'cross-crypto-results.json'), `${JSON.stringify(results, null, 1)}\n`);
  fs.writeFileSync(path.join(ROOT, 'docs', 'cross-crypto.svg'), figure(results));
  fs.writeFileSync(path.join(ROOT, 'docs', 'cross-crypto-links.svg'), linksFigure(results));
  console.log(tables(results));
}
