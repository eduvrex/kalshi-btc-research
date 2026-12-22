'use strict';

// Runs every test on every period and writes the numbers, tables and figure used in the report.
//   reports/cross-crypto-results.json   all estimates with intervals
//   docs/cross-crypto.svg               the two late-flip tests, by period and group
// Prints the Markdown tables. Usage: node src/research/cross-crypto/report.js

const fs = require('fs');
const path = require('path');
const { PERIODS, runPeriod } = require('./run');
const { secondary } = require('./secondary');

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
  return { periods, pooled: { flips: all(flips), fades: all(fades), volume: keep(volume) } };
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
    ['September and October', periods.replication[key]],
    ['November', periods.development[key]],
    ['December', periods.confirmation[key]],
    ['Everything together', group[Object.keys(group)[0]]],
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
    ...panel(520, 'Final-minute moves that faded', 'Blue line: no more than ordinary moves', rowsFor('P3', pooled.fades), 0, [-0.3, 0.3], [-0.3, -0.15, 0, 0.15, 0.3], (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`),
    text(32, 470, 'Dots are estimates and bars are 95% intervals. The thesis predicts dots clearly to the right of both blue lines.')
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 496" width="1000" height="496" role="img" aria-label="Estimates and 95% intervals for the lone-flip and push-and-fade tests, by period and group." font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">\n<rect width="1000" height="496" fill="${GROUND}"/>\n${body.join('\n')}\n</svg>\n`;
}

module.exports = { tables, figure };

if (require.main === module) {
  const results = collect();
  fs.writeFileSync(path.join(ROOT, 'reports', 'cross-crypto-results.json'), `${JSON.stringify(results, null, 1)}\n`);
  fs.writeFileSync(path.join(ROOT, 'docs', 'cross-crypto.svg'), figure(results));
  console.log(tables(results));
}
