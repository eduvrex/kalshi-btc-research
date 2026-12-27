'use strict';

// Draws the two README figures from the published reports and the fair-market demo.
//   docs/calibration.svg    quoted price against how often it came true
//   docs/phantom-edge.svg   the pricing gap that disappears at a tradable price
// Usage: npm run figures

const fs = require('fs');
const path = require('path');
const { makeRandom, repeatExperiment, REAL } = require('../src/research/phantom-edge');

const ROOT = path.join(__dirname, '..');
const INK = '#1b1e23';
const SOFT = '#5b6470';
const LINE = '#d3d7dd';
const GROUND = '#f3f4f6';
const ANSWER = '#2f6496';
const FONT = 'font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif"';

// Pools the report's KXBTC15M grid over time to expiry: one row per price range.
function poolCalibration(report) {
  const section = report.split('### KXBTC15M')[1].split('###')[0];
  const ranges = new Map();
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((s) => s.trim());
    if (!/^\d\.\d\d–\d\.\d\d$/.test(cells[1] || '')) continue;
    const [n, quoted, realized] = [cells[3], cells[4], cells[5]].map(Number);
    const range = ranges.get(cells[1]) || { range: cells[1], n: 0, quoted: 0, realized: 0 };
    range.n += n;
    range.quoted += quoted * n;
    range.realized += realized * n;
    ranges.set(cells[1], range);
  }
  return [...ranges.values()].map((r) => ({ range: r.range, n: r.n, quoted: r.quoted / r.n, realized: r.realized / r.n }));
}

const text = (x, y, content, { size = 16, fill = SOFT, anchor = 'start', weight = 400 } = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${content}</text>`;
const frame = (width, height, label, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}" ${FONT}>\n` +
  `<rect width="${width}" height="${height}" fill="${GROUND}"/>\n${body.join('\n')}\n</svg>\n`;

function calibrationFigure(points) {
  const [left, top, size] = [84, 92, 500];
  const x = (v) => left + v * size;
  const y = (v) => top + size - v * size;
  const total = points.reduce((sum, p) => sum + p.n, 0);
  const worst = points.reduce((a, b) => (Math.abs(b.realized - b.quoted) > Math.abs(a.realized - a.quoted) ? b : a));
  const body = [text(32, 46, 'In 13 price ranges, the biggest miss was 2.7 points', { size: 24, fill: INK, weight: 600 })];
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    body.push(`<path d="M${left} ${y(v)}H${left + size}" stroke="${LINE}"/>`);
    body.push(text(left - 12, y(v) + 5, `${v * 100}%`, { anchor: 'end' }), text(x(v), top + size + 26, `${v * 100}%`, { anchor: 'middle' }));
  }
  body.push(`<path d="M${x(0)} ${y(0)}L${x(1)} ${y(1)}" stroke="${SOFT}" stroke-width="1.5" stroke-dasharray="6 4"/>`);
  for (const p of points) body.push(`<circle cx="${x(p.quoted).toFixed(1)}" cy="${y(p.realized).toFixed(1)}" r="7" fill="${ANSWER}" stroke="${GROUND}" stroke-width="2"/>`);
  body.push(text(left + 12, top + 22, 'How often it came true'), text(left + size, top + size - 12, 'What the price said', { anchor: 'end' }));
  [
    ['Each dot is one price range,', INK],
    [`from ${total.toLocaleString('en-US')} one-minute quotes`, SOFT],
    ['on 15-minute BTC markets.', SOFT],
    ['On the dashed line, the price', SOFT],
    ['was exactly right.', SOFT],
    ['', SOFT],
    ['Biggest miss: quoted at', INK],
    [`${Math.round(worst.quoted * 100)}%, came true ${Math.round(worst.realized * 100)}%`, INK],
    ['of the time.', INK]
  ].forEach(([line, fill], i) => body.push(text(left + size + 44, top + 22 + i * 25, line, { size: 17, fill })));
  return frame(900, 648, `Quoted price against how often it came true for ${points.length} price ranges. Every dot is within 3 points of the diagonal.`, body);
}

function phantomFigure(sim) {
  const width = 960;
  const panelWidth = 400;
  const rows = [
    ['Average midpoint during the dip', 'averageQuote'],
    ['Midpoint at the first dip quote', 'firstQuote'],
    ['Next ask, plus the fee', 'costAtFill']
  ];
  const cents = (v) => `${(v * 100).toFixed(1)}¢`;
  const body = [
    text(32, 46, 'A pricing gap that was never there', { size: 24, fill: INK, weight: 600 }),
    text(32, 76, 'Contracts that dipped to 15¢ or less, 2 to 5 minutes before the end', { size: 17 })
  ];
  const panels = [
    ['Real Kalshi markets', `${REAL.markets.toLocaleString('en-US')} markets`, REAL, 32],
    ['Simulated markets, every price fair', `Average of ${sim.runs.length} runs of ${REAL.markets.toLocaleString('en-US')}`, sim, width - 32 - panelWidth]
  ];
  for (const [title, detail, data, left] of panels) {
    const x = (v) => left + ((v * 100 - 4) / 4.4) * panelWidth; // 4.0 to 8.4 cents
    const won = x(data.won);
    body.push(text(left, 122, title, { size: 18, fill: INK, weight: 600 }), text(left, 146, detail));
    body.push(`<path d="M${won.toFixed(1)} 186V406" stroke="${ANSWER}" stroke-width="3"/>`);
    body.push(text(won.toFixed(1), 178, `Won ${(data.won * 100).toFixed(1)}% of the time`, { fill: ANSWER, anchor: 'middle', weight: 600 }));
    rows.forEach(([label, key], i) => {
      const y = 220 + i * 82;
      const at = x(data[key]);
      body.push(text(left, y, label, { fill: INK }));
      body.push(`<path d="M${left} ${y + 22}H${left + panelWidth}" stroke="${LINE}"/>`);
      if (Math.abs(at - won) > 14) body.push(`<path d="M${at.toFixed(1)} ${y + 22}H${won.toFixed(1)}" stroke="${INK}" stroke-width="3"/>`);
      body.push(`<circle cx="${at.toFixed(1)}" cy="${y + 22}" r="7" fill="${INK}" stroke="${GROUND}" stroke-width="2"/>`);
      const onLine = Math.abs(at - won) <= 14; // keep the number clear of the blue line
      body.push(text((onLine ? won + 12 : at).toFixed(1), y + 48, cents(data[key]), { fill: INK, weight: 600, anchor: onLine ? 'start' : 'middle' }));
    });
  }
  body.push(text(32, 474, 'Against the average, both look underpriced. At the first quote, neither is. Averaging alone can make the gap,', { size: 16 }));
  body.push(text(32, 497, 'because a contract that recovers leaves the sample and one that keeps falling stays in.', { size: 16 }));
  return frame(width, 524, 'Two panels, real and simulated fair markets. In both, the average quote sits below the win rate and the first tradable quote matches it.', body);
}

function main() {
  const report = fs.readFileSync(path.join(ROOT, 'reports', 'calibration-2026-08-28.md'), 'utf8');
  fs.writeFileSync(path.join(ROOT, 'docs', 'calibration.svg'), calibrationFigure(poolCalibration(report)));
  fs.writeFileSync(path.join(ROOT, 'docs', 'phantom-edge.svg'), phantomFigure(repeatExperiment(REAL.markets, 500, makeRandom(1))));
  console.log('wrote docs/calibration.svg and docs/phantom-edge.svg');
}

module.exports = { poolCalibration, calibrationFigure, phantomFigure };

if (require.main === module) main();
