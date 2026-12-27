/* Data pipeline tests: validation, merge by id, the ranking list, round-trips. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BATCH_DIR, ROOT, S, checkData, detectKind, readJson } from '../scripts/lib.mjs';
import { mergeBatches } from '../scripts/merge.mjs';
import { buildList, parseCsv, readRanking, slugify } from '../scripts/build-list.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const published = readJson(join(ROOT, 'public', 'data', 'schools.json'));
const dataset = { ...published, schools: readJson(join(BATCH_DIR, 'batch-01.json')).schools };
const pilot = (id) => clone(dataset.schools.find((s) => s.id === id));

/* ---------- validation ---------- */
test('published dataset and batch-01 are valid', () => {
  assert.deepEqual(checkData(published, 'dataset'), []);
  assert.deepEqual(checkData(readJson(join(BATCH_DIR, 'batch-01.json')), 'batch'), []);
});

test('validation catches the errors research batches are likely to have', () => {
  const cases = [
    ['wrong schema_version', (d) => { d.schema_version = 2; }, /schema_version/],
    ['bad id', (d) => { d.schools[0].id = 'Princeton U'; }, /id/],
    ['duplicate id', (d) => { d.schools[1].id = d.schools[0].id; }, /appears twice/],
    ['string value', (d) => { d.schools[0].metrics.clubs.value = '150'; }, /clubs\.value must be a number/],
    ['rating over 5', (d) => { d.schools[0].ratings.career.value = 6; }, /career rating/],
    ['figure without url', (d) => { delete d.schools[0].metrics.living_alumni.url; }, /living_alumni must have required property 'url'/],
    ['http url', (d) => { d.schools[0].metrics.clubs.url = 'http://example.edu'; }, /clubs\/url/],
    ['typo field', (d) => { d.schools[0].metrics.giving_rate_pct.cover = 'all'; }, /additional properties \(cover\)/],
    ['giving over 100', (d) => { d.schools[0].metrics.giving_rate_pct.value = 120; }, /giving_rate_pct\/value/],
    ['unknown control', (d) => { d.schools[0].control = 'state'; }, /control/],
    ['story without url', (d) => { d.schools[0].stories = [{ text: 'x', source: 'y' }]; }, /stories/],
    ['missing method', (d) => { delete d.method; }, /method/],
  ];
  for (const [label, mutate, pattern] of cases) {
    const d = clone(dataset);
    mutate(d);
    const errors = checkData(d, 'dataset');
    assert.ok(errors.some((e) => pattern.test(e)), `${label}: ${JSON.stringify(errors)}`);
  }
});

test('missing figures may omit url, and errors name the school', () => {
  const d = clone(dataset);
  delete d.schools.find((s) => s.id === 'uc-san-diego').metrics.giving_rate_pct.url;
  assert.deepEqual(checkData(d, 'dataset'), []);
  d.schools[0].confidence = 'certain';
  assert.ok(checkData(d, 'dataset').some((e) => e.includes('school "princeton"/confidence')));
});

test('a batch must not carry a method; a dataset must', () => {
  const batch = { schema_version: 1, schools: [pilot('usc')] };
  assert.deepEqual(checkData(batch, 'batch'), []);
  assert.ok(checkData(batch, 'dataset').length > 0);
  assert.ok(checkData({ ...batch, method: dataset.method }, 'batch').some((e) => /method/.test(e)));
});

/* ---------- merge ---------- */
test('merge by id: adds new, replaces existing, keeps the rest and the method', () => {
  const changed = pilot('usc');
  changed.ratings.engagement.value = 3.5;
  const fresh = { ...pilot('williams'), id: 'amherst', name: 'Amherst College', short_name: 'Amherst' };
  const res = mergeBatches(dataset, [{ name: 'b.json', data: { schema_version: 1, schools: [changed, fresh, pilot('princeton')] } }], '2027-01-01');
  assert.deepEqual(res.added, ['amherst']);
  assert.deepEqual(res.updated, ['usc']);
  assert.deepEqual(res.unchanged, ['princeton']);
  assert.equal(res.data.schools.length, dataset.schools.length + 1);
  assert.equal(res.data.schools.find((s) => s.id === 'usc').ratings.engagement.value, 3.5);
  assert.deepEqual(res.data.method, dataset.method);
  assert.equal(res.data.updated_at, '2027-01-01');
  // order: existing schools keep their place, new ones are appended
  assert.deepEqual(res.data.schools.map((s) => s.id), dataset.schools.map((s) => s.id).concat('amherst'));
  assert.deepEqual(checkData(res.data, 'dataset'), []);
});

test('merge: later batches win, and a no-op merge keeps updated_at', () => {
  const a = pilot('usc'); a.confidence = 'medium';
  const b = pilot('usc'); b.confidence = 'high';
  const res = mergeBatches(dataset, [{ name: '1', data: { schools: [a] } }, { name: '2', data: { schools: [b] } }], '2027-01-01');
  assert.equal(res.data.schools.find((s) => s.id === 'usc').confidence, 'high');
  const noop = mergeBatches(dataset, [{ name: 'batch-01.json', data: readJson(join(BATCH_DIR, 'batch-01.json')) }], '2027-01-01');
  assert.equal(noop.added.length + noop.updated.length, 0);
  assert.equal(noop.data.updated_at, dataset.updated_at);
  assert.deepEqual(noop.data, dataset);
});

test('scoring.merge also merges by id and ignores the method unless asked', () => {
  const other = clone(dataset);
  other.method.weights.size = 0;
  const res = S.merge(dataset, { schema_version: 1, schools: [pilot('usc')], method: other.method }, false);
  assert.equal(res.updated, 1);
  assert.equal(res.added, 0);
  assert.deepEqual(res.data.method, dataset.method);
  assert.deepEqual(S.merge(dataset, other, true).data.method, other.method);
});

test('exported JSON re-imports with no changes', () => {
  const exported = JSON.parse(JSON.stringify(dataset, null, 2));
  assert.deepEqual(S.validate(exported), []);
  const res = mergeBatches(dataset, [{ name: 'export', data: exported }], '2027-01-01');
  assert.equal(res.added.length + res.updated.length, 0);
  assert.deepEqual(res.data, dataset);
  assert.deepEqual(S.rankAll(exported).map((r) => [r.school.id, r.result.score]), S.rankAll(dataset).map((r) => [r.school.id, r.result.score]));
});

test('the published dataset is always checked as a dataset, even without method', () => {
  const dataset = readJson(join(ROOT, 'public', 'data', 'schools.json'));
  const { method, ...broken } = dataset;
  assert.equal(detectKind(broken, true), 'dataset');
  const errors = checkData(broken, detectKind(broken, true));
  assert.ok(errors.some((e) => /method/.test(e)), `expected a method error, got: ${errors.join(' | ')}`);
  assert.equal(detectKind(broken, false), 'batch', 'other files are still auto-detected');
  assert.equal(detectKind(dataset, false), 'dataset');
});

/* ---------- ranking list ---------- */
test('parseCsv handles quotes, ties and blank lines', () => {
  const rows = readRanking(parseCsv('rank,name,state\r\n1,Princeton University,NJ\n"T-12","University of California, San Diego",CA\n\n=20,"Say ""Hi"" U",\n'), 't');
  assert.deepEqual(rows, [
    { rank: 1, name: 'Princeton University' },
    { rank: 12, name: 'University of California, San Diego' },
    { rank: 20, name: 'Say "Hi" U' },
  ]);
  assert.throws(() => readRanking([{ rank: 'NR', name: 'X' }], 'usnews'), /usnews row 2/);
  // Ranges and decimals are rejected, not concatenated into 1215 or 125.
  assert.throws(() => readRanking([{ rank: '12-15', name: 'X' }], 'usnews'), /usnews row 2: rank "12-15" has more than one number/);
  assert.throws(() => readRanking([{ rank: '12.5', name: 'X' }], 'forbes'), /forbes row 2/);
  // A thousands separator is one number.
  assert.equal(readRanking([{ rank: '1,200', name: 'X' }], 't')[0].rank, 1200);
  assert.throws(() => readRanking([{ rank: '1,2', name: 'X' }], 't'), /t row 2/);
});

test('slugify makes valid ids', () => {
  assert.equal(slugify('Texas A&M University'), 'texas-a-and-m-university');
  assert.equal(slugify('Université de Montréal'), 'universite-de-montreal');
  assert.match(slugify('x'.repeat(100)), /^[a-z0-9-]{1,64}$/);
});

test('buildList: union of both top-N lists, both ranks, reference pilots, batches of 10', () => {
  const usnews = [{ rank: 2, name: 'Princeton University' }, { rank: 25, name: 'University of Michigan--Ann Arbor' }, { rank: 59, name: 'Texas A&M University' }];
  const forbes = [{ rank: 2, name: 'Princeton University' }, { rank: 19, name: 'Williams College' }, { rank: 21, name: 'University of Michigan' }];
  for (let i = 0; i < 12; i += 1) forbes.push({ rank: 60 + i, name: `New College ${i}` });
  usnews.push({ rank: 70, name: 'Far Away U' });
  const { schools, warnings } = buildList({
    usnews, forbes, dataset, cutoff: 80, firstBatch: 2,
    aliases: { 'University of Michigan--Ann Arbor': 'michigan' },
  });
  const byId = Object.fromEntries(schools.map((s) => [s.id, s]));
  assert.deepEqual([byId.michigan.usnews_2027, byId.michigan.forbes_2027], [25, 21]);
  assert.equal(byId['texas-am'].in_cutoff, true);
  assert.equal(byId['williams'].usnews_2027, null);
  // unresearched schools inside the cutoff get batches of 10, best rank first
  const todo = schools.filter((s) => s.batch);
  assert.equal(todo.length, 13);
  assert.deepEqual([...new Set(todo.map((s) => s.batch))], ['batch-02', 'batch-03']);
  assert.equal(todo[0].id, 'new-college-0');
  // pilots not on either list are kept as reference schools, with a warning
  assert.equal(byId.usc.reference, true);
  assert.ok(warnings.some((w) => w.startsWith('usc:')));

  const top50 = buildList({ usnews, forbes, dataset, cutoff: 50, aliases: { 'University of Michigan--Ann Arbor': 'michigan' } });
  const ids = top50.schools.map((s) => s.id);
  assert.ok(!ids.includes('far-away-u'));
  assert.ok(!ids.includes('new-college-0'));
  assert.equal(top50.schools.find((s) => s.id === 'texas-am').reference, true); // researched, outside 50
});
