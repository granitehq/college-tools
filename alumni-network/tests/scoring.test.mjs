/* Scoring tests: MVP parity, current/stale/undated handling, the not-ranked rule. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { ROOT, S, readJson } from '../scripts/lib.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const plain = clone;
const MVP_HTML = readFileSync(join(ROOT, 'reference', 'alumni-network-mvp.html'), 'utf8');
const MVP_SCORING = /<script>(\/\* Alumni network scoring[\s\S]*?)<\/script>/.exec(MVP_HTML)[1];
const MVP_SEED = JSON.parse(/<script id="seed" type="application\/json">([\s\S]*?)<\/script>/.exec(MVP_HTML)[1]);
const dataset = readJson(join(ROOT, 'public', 'data', 'schools.json'));

/** The MVP's own scoring module, run from the original HTML. */
function mvpScoring() {
  const sandbox = { window: {} };
  vm.runInNewContext(MVP_SCORING, sandbox);
  return sandbox.window.AlumniScore;
}

// Scores the MVP produced for the 10 pilot schools at the default weights.
const GOLDEN = {
  williams: 79.84536,
  princeton: 78.837354,
  'notre-dame': 78.009249,
  'penn-state': 76.728694,
  michigan: 74.630313,
  'texas-am': 74.287564,
  dartmouth: 67.78418,
  usc: 61.727712,
  'georgia-tech': 61.687518,
  'uc-san-diego': 55.707625, // provisional: not ranked
};

test('scoring.js is the MVP scoring module, byte for byte', () => {
  assert.equal(readFileSync(join(ROOT, 'public', 'scoring.js'), 'utf8'), MVP_SCORING);
});

test('published dataset holds the MVP pilot schools and method unchanged', () => {
  for (const s of MVP_SEED.schools) {
    assert.deepEqual(dataset.schools.find((x) => x.id === s.id), s, s.id);
  }
  assert.deepEqual(dataset.method, MVP_SEED.method);
});

test('the 10 pilot schools score as in the MVP', () => {
  const rows = S.rankAll(dataset);
  const pilots = rows.filter((r) => r.school.id in GOLDEN);
  assert.equal(pilots.length, 10);
  for (const r of pilots) {
    assert.ok(Math.abs(r.result.score - GOLDEN[r.school.id]) < 1e-6, `${r.school.id}: ${r.result.score}`);
  }
  assert.deepEqual(
    rows.filter((r) => r.result.ranked).map((r) => r.school.id),
    ['williams', 'princeton', 'notre-dame', 'penn-state', 'michigan', 'texas-am', 'dartmouth', 'usc', 'georgia-tech'],
  );
});

test('scores match the MVP module under other weight settings', () => {
  const mvp = mvpScoring();
  const weightSets = [
    { size: 20, clubs: 20, giving: 20, career: 20, engagement: 20 },
    { size: 40, clubs: 0, giving: 10, career: 5, engagement: 33 },
    { size: 0, clubs: 0, giving: 0, career: 0, engagement: 0 },
    { size: 0, clubs: 40, giving: 40, career: 0, engagement: 0 },
  ];
  for (const weights of weightSets) {
    const data = clone(dataset);
    data.method.weights = weights;
    for (const s of data.schools) {
      // JSON round-trip: the MVP module runs in its own vm context, so prototypes differ.
      assert.deepEqual(plain(S.scoreSchool(s, data.method)), plain(mvp.scoreSchool(s, data.method)), `${s.id} ${JSON.stringify(weights)}`);
    }
  }
});

/* ---------- metric status ---------- */
const method = clone(dataset.method);
const metric = (value, year, extra = {}) => ({ value, year, year_label: String(year), source: 'test', url: 'https://example.edu', ...extra });
function school(metrics, ratings = { career: { value: 5, max: 5, evidence: 'x' }, engagement: { value: 5, max: 5, evidence: 'x' } }) {
  return {
    id: 'test', name: 'Test U', short_name: 'Test', control: 'private', kind: 'national university',
    rankings: { usnews_2027: 1, forbes_2027: null },
    metrics: { living_alumni: metric(null, null), clubs: metric(null, null), giving_rate_pct: metric(null, null), ...metrics },
    ratings, confidence: 'high', researched_at: '2026-11-13', researched_by: 'test',
  };
}

test('metricStatus: current, stale, undated, missing, override', () => {
  assert.equal(S.metricStatus(metric(10, 2016), 2016), 'current');
  assert.equal(S.metricStatus(metric(10, 2015), 2016), 'stale');
  assert.equal(S.metricStatus(metric(10, null), 2016), 'undated');
  assert.equal(S.metricStatus(metric(null, 2024), 2016), 'missing');
  assert.equal(S.metricStatus(undefined, 2016), 'missing');
  assert.equal(S.metricStatus(metric(10, null, { status_override: 'stale' }), 2016), 'stale');
  assert.equal(S.metricStatus(metric(10, 2025, { status_override: 'stale' }), 2016), 'stale');
});

test('stale figures are shown but not scored', () => {
  const r = S.scoreSchool(school({ living_alumni: metric(100000, 2025), giving_rate_pct: metric(40, 2014) }), method);
  assert.equal(r.status.giving_rate_pct, 'stale');
  assert.equal(r.points.giving, null);
  assert.ok(r.notes.some((n) => n.includes('Giving rate') && n.includes('latest is 2014')));
});

test('undated figures are scored but flagged', () => {
  const r = S.scoreSchool(school({ living_alumni: metric(100000, 2025), giving_rate_pct: metric(25, null) }), method);
  assert.equal(r.status.giving_rate_pct, 'undated');
  assert.equal(r.points.giving, 10); // 25% of a 50% full scale, times 20 points
  assert.ok(r.notes.some((n) => n.includes('no year')));
});

test('size uses a log scale clamped to the size range', () => {
  const at = (n) => S.scoreSchool(school({ living_alumni: metric(n, 2025) }), method).frac.size;
  assert.equal(at(25000), 0);
  assert.equal(at(800000), 1);
  assert.equal(at(10000), 0);
  assert.equal(at(2000000), 1);
  assert.ok(Math.abs(at(Math.sqrt(25000 * 800000)) - 0.5) < 1e-12);
});

test('clubs use sqrt of per-1k density, capped, and need a current alumni count', () => {
  const r = S.scoreSchool(school({ living_alumni: metric(100000, 2025), clubs: metric(50, 2025) }), method);
  assert.equal(r.clubsPer1k, 0.5);
  assert.equal(r.frac.clubs, 0.5); // sqrt(0.5 / 2)
  const capped = S.scoreSchool(school({ living_alumni: metric(10000, 2025), clubs: metric(500, 2025) }), method);
  assert.equal(capped.frac.clubs, 1);
  const noCount = S.scoreSchool(school({ living_alumni: metric(100000, 2010), clubs: metric(50, 2025) }), method);
  assert.equal(noCount.frac.clubs, null);
  assert.ok(noCount.notes.includes('Clubs per 1,000 alumni needs a current alumni count'));
});

test('score is points earned over points possible from scored parts', () => {
  const r = S.scoreSchool(school({ giving_rate_pct: metric(25, 2025) }), method);
  // giving 10/20, career 20/20, engagement 20/20 -> 50/60
  assert.ok(Math.abs(r.score - (50 / 60) * 100) < 1e-12);
  assert.equal(r.partsScored, 3);
});

test('not-ranked rule: needs current figures for min_current_quant_metrics of size, clubs, giving', () => {
  const one = S.scoreSchool(school({ living_alumni: metric(100000, 2025) }), method);
  assert.equal(one.quantScored, 1);
  assert.equal(one.ranked, false);
  assert.notEqual(one.score, null); // provisional score still computed
  const two = S.scoreSchool(school({ living_alumni: metric(100000, 2025), giving_rate_pct: metric(30, 2024) }), method);
  assert.equal(two.ranked, true);
  const strict = { ...method, min_current_quant_metrics: 3 };
  assert.equal(S.scoreSchool(school({ living_alumni: metric(100000, 2025), giving_rate_pct: metric(30, 2024) }), strict).ranked, false);
});

test('UC San Diego pilot is listed unranked with its reasons', () => {
  const rows = S.rankAll(dataset);
  const ucsd = rows.find((r) => r.school.id === 'uc-san-diego');
  assert.equal(ucsd.result.ranked, false);
  assert.equal(ucsd.rank, null);
  assert.equal(rows[rows.length - 1], ucsd); // unranked schools come last
  assert.equal(ucsd.result.status.clubs, 'stale');
  assert.equal(ucsd.result.status.giving_rate_pct, 'missing');
  assert.ok(ucsd.result.notes.some((n) => n.includes('older and undated')));
});

test('inList: union of the two lists within the cutoff; 0 shows all', () => {
  const s = (us, fb) => ({ rankings: { usnews_2027: us, forbes_2027: fb } });
  assert.equal(S.inList(s(59, null), 50), false);
  assert.equal(S.inList(s(59, null), 100), true);
  assert.equal(S.inList(s(null, 19), 50), true);
  assert.equal(S.inList(s(null, null), 0), true);
});
