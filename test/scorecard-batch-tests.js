/**
 * Concurrent College Scorecard batch fetch tests.
 */
const {createHarness, TestSuite} = require('./support');

const harness = createHarness(['config.js', 'utils.js', 'scorecard.js']);
const {CollegeTools, mockSpreadsheet} = harness;
const suite = new TestSuite();

function response(results, statusCode, metadata) {
  return {
    getResponseCode() {
      return statusCode || 200;
    },
    getContentText() {
      const body = {results};
      if (metadata) body.metadata = metadata;
      return JSON.stringify(body);
    },
  };
}

suite.test('fetchCollegeDataBatch runs exact and fallback requests in concurrent waves', () => {
  const keySheet = mockSpreadsheet.insertSheet(CollegeTools.Config.SHEET_NAMES.API_KEY);
  keySheet.getRange('A1').setValue('valid-api-key-123');
  const waves = [];

  global.UrlFetchApp = {
    fetch() {
      throw new Error('Healthy batch should not use serial fetch');
    },
    fetchAll(requests) {
      waves.push(requests);
      return requests.map((request) => {
        const url = decodeURIComponent(request.url);
        if (url.includes('Alpha College')) {
          return response([{'school.name': 'Alpha College'}]);
        }
        if (url.includes('~.*Beta College.*')) {
          return response([{'school.name': 'Beta College'}]);
        }
        if (url.includes('school.search=MIT')) {
          return response([{'school.name': 'Massachusetts Institute of Technology'}]);
        }
        return response([]);
      });
    },
  };

  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(
    ['Alpha College', 'Beta College', 'MIT'],
    {executionBudget: {canContinue() { return true; }}},
  );

  suite.assertEqual(waves.length, 3, 'Exact, regex, and fuzzy fallback waves should run');
  suite.assertEqual(waves[0].length, 3, 'Exact wave should contain every college');
  suite.assertEqual(waves[1].length, 2, 'Regex wave should contain only exact misses');
  suite.assertEqual(waves[2].length, 1, 'Fuzzy wave should contain only regex misses');
  suite.assertEqual(results[0].data['school.name'], 'Alpha College', 'Exact result should be retained');
  suite.assertEqual(results[1].data['school.name'], 'Beta College', 'Fallback result should be retained');
  suite.assertEqual(results[2].data['school.name'], 'Massachusetts Institute of Technology',
    'Fuzzy fallback should resolve a common abbreviation');
});

suite.test('fetchCollegeDataBatch limits each concurrent wave to the configured safe size', () => {
  const keySheet = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.API_KEY);
  keySheet.getRange('A1').setValue('valid-api-key-123');
  const waveSizes = [];
  const originalSize = CollegeTools.Config.API_CONFIG.BATCH_FETCH_SIZE;
  CollegeTools.Config.API_CONFIG.BATCH_FETCH_SIZE = 2;

  global.UrlFetchApp = {
    fetch() {
      throw new Error('Healthy batch should not use serial fetch');
    },
    fetchAll(requests) {
      waveSizes.push(requests.length);
      return requests.map((request) => response([{
        'school.name': decodeURIComponent(request.url),
      }]));
    },
  };

  CollegeTools.Scorecard.fetchCollegeDataBatch(
    ['One', 'Two', 'Three', 'Four', 'Five'],
    {executionBudget: {canContinue() { return true; }}},
  );
  CollegeTools.Config.API_CONFIG.BATCH_FETCH_SIZE = originalSize;

  suite.assert(waveSizes.every((size) => size <= 2),
    'No fetchAll wave should exceed the configured concurrency limit');
});

function ensureApiKey() {
  let keySheet = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.API_KEY);
  if (!keySheet) keySheet = mockSpreadsheet.insertSheet(CollegeTools.Config.SHEET_NAMES.API_KEY);
  keySheet.getRange('A1').setValue('valid-api-key-123');
}

suite.test('fetchCollegeData selects an exact name ahead of an earlier substring match', () => {
  ensureApiKey();
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      if (decoded.includes('school.name=york college') && !decoded.includes('school.name=~')) {
        return response([
          {'school.name': 'York College of Pennsylvania'},
          {'school.name': 'York College'},
        ]);
      }
      throw new Error(`Unexpected fetch ${decoded}`);
    },
  };

  const result = CollegeTools.Scorecard.fetchCollegeData('york college', {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(result.ok, true, 'Name query should succeed');
  suite.assertEqual(result.data['school.name'], 'York College',
    'Case-insensitive exact name should win over an earlier substring match');
});

suite.test('fetchCollegeData keeps API order when no returned name is exact', () => {
  ensureApiKey();
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      if (decoded.includes('school.name=MIT')) {
        return response([
          {'school.name': 'Massachusetts Institute of Technology'},
          {'school.name': 'Smith College'},
        ]);
      }
      throw new Error(`Unexpected fetch ${decoded}`);
    },
  };

  const result = CollegeTools.Scorecard.fetchCollegeData('MIT', {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(result.data['school.name'], 'Massachusetts Institute of Technology',
    'A query with no exact name should keep the first API result');
});

suite.test('fetchCollegeDataBatch selects an exact name ahead of an earlier substring match', () => {
  ensureApiKey();
  global.UrlFetchApp = {
    fetch() {
      throw new Error('Healthy batch should not use serial fetch');
    },
    fetchAll(requests) {
      return requests.map(() => response([
        {'school.name': 'York College of Pennsylvania'},
        {'school.name': 'York College'},
      ]));
    },
  };

  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['York College'], {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(results[0].data['school.name'], 'York College',
    'Batch selection should prefer the exact name over the first substring');
});

suite.test('fetchCollegeData selects an exact name from the page after the first', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      calls.push(decoded);
      if (decoded.includes('&page=2') || decoded.includes('school.search=') || decoded.includes('school.name=~')) {
        throw new Error(`Should stop after the exact name on page 1: ${decoded}`);
      }
      if (decoded.includes('&page=1')) {
        return response([
          {'school.name': 'Stony Brook University'},
          {'school.name': 'New York University'},
        ], 200, {total: 12, page: 1, per_page: 5});
      }
      return response([
        {'school.name': 'State University of New York at New Paltz'},
        {'school.name': 'Dominican University New York'},
        {'school.name': 'St. John\'s University-New York'},
        {'school.name': 'University at Buffalo'},
        {'school.name': 'Columbia University in the City of New York'},
      ], 200, {total: 12, page: 0, per_page: 5});
    },
  };

  const result = CollegeTools.Scorecard.fetchCollegeData('New York University', {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(calls.length, 2, 'The name query should read the first two pages');
  suite.assertEqual(result.data['school.name'], 'New York University',
    'An exact name on the second page should be selected');
});

suite.test('fetchCollegeData keeps the first school when later pages have no exact name', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      calls.push(decoded);
      if (decoded.includes('&page=1')) {
        return response([
          {'school.name': 'Paul Mitchell the School-Grand Rapids'},
        ], 200, {total: 6, page: 1, per_page: 5});
      }
      if (decoded.includes('&page=')) {
        throw new Error(`Unexpected extra page: ${decoded}`);
      }
      return response([
        {'school.name': 'Paul Mitchell the School-Dallas'},
        {'school.name': 'Paul Mitchell the School-North Haven'},
        {'school.name': 'Paul Mitchell the School-Murfreesboro'},
        {'school.name': 'Paul Mitchell the School-Tinley Park'},
        {'school.name': 'Paul Mitchell the School-East Hartford'},
      ], 200, {total: 6, page: 0, per_page: 5});
    },
  };

  const result = CollegeTools.Scorecard.fetchCollegeData('Paul Mitchell the School', {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(calls.length, 2, 'Paging should stop when metadata.total is exhausted');
  suite.assertEqual(result.data['school.name'], 'Paul Mitchell the School-Dallas',
    'No exact name should keep the first school from the first page');
});

suite.test('fetchCollegeDataBatch selects an exact name from the page after the first', () => {
  ensureApiKey();
  const waves = [];
  global.UrlFetchApp = {
    fetch() {
      throw new Error('Healthy batch should not use serial fetch');
    },
    fetchAll(requests) {
      waves.push(requests.map((request) => decodeURIComponent(request.url)));
      return requests.map((request) => {
        const url = decodeURIComponent(request.url);
        if (url.includes('&page=1')) {
          return response([
            {'school.name': 'Stony Brook University'},
            {'school.name': 'New York University'},
          ], 200, {total: 12, page: 1, per_page: 5});
        }
        return response([
          {'school.name': 'State University of New York at New Paltz'},
          {'school.name': 'Dominican University New York'},
          {'school.name': 'St. John\'s University-New York'},
          {'school.name': 'University at Buffalo'},
          {'school.name': 'Columbia University in the City of New York'},
        ], 200, {total: 12, page: 0, per_page: 5});
      });
    },
  };

  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['New York University'], {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(waves.length, 2, 'Batch fill should request the second page');
  suite.assert(waves[1][0].includes('&page=1'), 'The second wave should be page 1');
  suite.assertEqual(results[0].data['school.name'], 'New York University',
    'Batch selection should use an exact name from the second page');
});

suite.test('fetchCollegeData does not page for an abbreviation that no school name contains', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      calls.push(decodeURIComponent(url));
      return response([
        {'school.name': 'Paul Mitchell the School-Dallas'},
      ], 200, {total: 40, page: 0, per_page: 5});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('MIT', {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(calls.length, 1, 'An abbreviation should not trigger extra pages');
  suite.assertEqual(result.data['school.name'], 'Paul Mitchell the School-Dallas', 'First school is kept');
});

suite.test('fetchCollegeData stops at the page cap', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      calls.push(decodeURIComponent(url));
      return response([
        {'school.name': 'Acme College North'},
      ], 200, {total: 500, page: 0, per_page: 5});
    },
  };
  CollegeTools.Scorecard.fetchCollegeData('Acme College', {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(calls.length, 5, 'Name paging should stop at 5 pages');
});

suite.test('fetchCollegeData stops paging when the execution budget ends', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      calls.push(decodeURIComponent(url));
      return response([
        {'school.name': 'Acme College North'},
      ], 200, {total: 500, page: 0, per_page: 5});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('Acme College', {
    executionBudget: {
      canContinue() {
        return calls.length < 1;
      },
    },
  });
  suite.assertEqual(calls.length, 1, 'No extra page should be read after the budget ends');
  suite.assertEqual(result.ok, false, 'An unfinished page search must not write a guessed school');
  suite.assertEqual(result.error, 'Execution time limit approaching', 'The error should say the budget ended');
});

suite.test('fetchCollegeDataBatch retries a name serially when a later page fails', () => {
  ensureApiKey();
  let serialCalls = 0;
  global.UrlFetchApp = {
    fetch(url) {
      serialCalls += 1;
      const decoded = decodeURIComponent(url);
      if (decoded.includes('&page=1')) {
        return response([{'school.name': 'New York University'}], 200, {total: 12, page: 1, per_page: 5});
      }
      return response([{'school.name': 'Stony Brook University New York'}], 200, {total: 12, page: 0, per_page: 5});
    },
    fetchAll(requests) {
      return requests.map((request) => {
        const url = decodeURIComponent(request.url);
        if (url.includes('&page=1')) return response([], 429, {});
        return response([{'school.name': 'Stony Brook University New York'}], 200, {total: 12, page: 0, per_page: 5});
      });
    },
  };
  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['New York University'], {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assert(serialCalls > 0, 'A failed page should fall back to the serial path');
  suite.assertEqual(results[0].data['school.name'], 'New York University',
    'The serial retry should find the exact school');
});

// ---- Paging logic -------------------------------------------------------

function pageOf(url) {
  const match = /[?&]page=(\d+)/.exec(url);
  return match ? Number(match[1]) : 0;
}

function nameOf(url) {
  const match = /school\.name=([^&]*)/.exec(url);
  return match ? match[1] : '';
}

function isFallbackUrl(url) {
  return url.includes('school.name=~') || url.includes('school.search=');
}

// A school-name fixture: names on page 0 and the total, with an optional
// exact name on a given page.
function pagedFixture(options) {
  return (url) => {
    const page = pageOf(url);
    const names = [];
    for (let i = 0; i < 5; i++) names.push(`${options.base} Campus ${page}-${i}`);
    if (options.exactPage === page) names[2] = options.exact;
    const metadata = options.omitTotal ? undefined : {total: options.total, page, per_page: 5};
    return response(names.map((n) => ({'school.name': n})), 200, metadata);
  };
}

function mountSerial(fixture, calls) {
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      calls.push(decoded);
      return fixture(decoded);
    },
  };
}

function runSingle(typed, fixture) {
  ensureApiKey();
  const calls = [];
  mountSerial(fixture, calls);
  const result = CollegeTools.Scorecard.fetchCollegeData(typed, {
    executionBudget: {canContinue() { return true; }},
  });
  return {result, calls};
}

suite.test('name paging gate and boundaries are table-driven', () => {
  const cases = [
    // [label, typed, base, total, omitTotal, expectedCalls]
    ['punctuation in typed name still pages', 'St. John\'s University', 'St. John\'s University-New York', 12, false, 3],
    ['whole-word gate rejects partial words', 'Penn State', 'Pennsylvania State University', 12, false, 1],
    ['case and extra spaces still page', 'new  york UNIVERSITY', 'Stony Brook New York University', 12, false, 3],
    ['total 5 is one page', 'Acme College', 'Acme College', 5, false, 1],
    ['total 6 is two pages', 'Acme College', 'Acme College', 6, false, 2],
    ['total 25 is five pages', 'Acme College', 'Acme College', 25, false, 5],
    ['total 26 stops at the cap', 'Acme College', 'Acme College', 26, false, 5],
    ['missing total stops at page 0', 'Acme College', 'Acme College', 0, true, 1],
  ];
  cases.forEach(([label, typed, base, total, omitTotal, expected]) => {
    const {result, calls} = runSingle(typed, pagedFixture({base, total, omitTotal}));
    suite.assertEqual(calls.length, expected, `${label}: request count`);
    suite.assert(!calls.some(isFallbackUrl), `${label}: no regex or search fallback after a non-empty page`);
    suite.assert(result.ok, `${label}: first school kept as a result`);
    suite.assertEqual(result.data['school.name'], `${base} Campus 0-0`, `${label}: first-page school kept`);
  });
});

suite.test('an exact name on the last allowed page is found and page 5 is never read', () => {
  const {result, calls} = runSingle('Acme College', pagedFixture({
    base: 'Acme College', total: 500, exactPage: 4, exact: 'Acme College',
  }));
  suite.assertEqual(result.data['school.name'], 'Acme College', 'Exact school on page 4 should win');
  suite.assertEqual(calls.length, 5, 'Pages 0-4 should be read');
  suite.assert(!calls.some((c) => pageOf(c) >= 5), 'Page 5 must never be requested');
  suite.assert(result.notes.includes('exact:page4'), 'Notes should record the page');
});

suite.test('an empty first page still reaches the regex and search fallbacks', () => {
  const {result, calls} = runSingle('Zeta Institute', (url) => {
    if (url.includes('school.search=')) return response([{'school.name': 'Zeta Institute of Arts'}]);
    return response([], 200, {total: 0, page: 0, per_page: 5});
  });
  suite.assertEqual(calls.length, 3, 'Exact, regex, then search should run');
  suite.assertEqual(result.data['school.name'], 'Zeta Institute of Arts', 'Search result should be used');
});

suite.test('a failed later page in the single path fails the row instead of guessing a school', () => {
  const {result, calls} = runSingle('Acme College', (url) => {
    if (pageOf(url) === 1) return response([], 429, {});
    return response([{'school.name': 'Acme College North'}], 200, {total: 12, page: 0, per_page: 5});
  });
  suite.assertEqual(result.ok, false, 'The first-page school is a guess, so nothing should be written');
  suite.assert(/page 2 of "Acme College"/.test(result.error) && /exact:page1:429/.test(result.error),
    `The error should name the failed page, got: ${result.error}`);
  suite.assert(calls.some((c) => pageOf(c) === 1), 'Page 1 should have been attempted');
  suite.assert(!calls.some(isFallbackUrl), 'No regex or search fallback should replace the unverified result');
});

// ---- Batch logic ---------------------------------------------------------

function mixedFixture(url) {
  const name = nameOf(url);
  const page = pageOf(url);
  if (name === 'Alpha College') {
    return response([{'school.name': 'Alpha College'}], 200, {total: 1, page: 0, per_page: 5});
  }
  if (name === 'Beta University') {
    const list = [{'school.name': `Beta University Campus ${page}`}];
    if (page === 2) list.push({'school.name': 'Beta University'});
    return response(list, 200, {total: 12, page, per_page: 5});
  }
  if (name === 'MIT') {
    return response([{'school.name': 'Massachusetts Institute of Technology'}], 200, {total: 40, page: 0, per_page: 5});
  }
  if (name === 'Gamma College') {
    if (page === 1) return response([{'school.name': 'Gamma College'}], 200, {total: 12, page: 1, per_page: 5});
    return response([{'school.name': 'Gamma College East'}], 200, {total: 12, page: 0, per_page: 5});
  }
  return response([]);
}

suite.test('a mixed batch resolves each row independently, in input order, with narrowing waves', () => {
  ensureApiKey();
  const waves = [];
  const serial = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      serial.push(decoded);
      return mixedFixture(decoded);
    },
    fetchAll(requests) {
      waves.push(requests.map((r) => decodeURIComponent(r.url)));
      return requests.map((r) => {
        const url = decodeURIComponent(r.url);
        // Gamma's page-1 request is rate limited in the batch; the serial retry succeeds.
        if (nameOf(url) === 'Gamma College' && pageOf(url) === 1) return response([], 429, {});
        return mixedFixture(url);
      });
    },
  };

  const names = ['Alpha College', 'Beta University', 'MIT', 'Gamma College', 'Alpha College'];
  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(names, {
    executionBudget: {canContinue() { return true; }},
  });

  suite.assertEqual(results.length, 5, 'One result per input name, duplicates included');
  suite.assertEqual(results[0].data['school.name'], 'Alpha College', 'Exact page-0 name');
  suite.assertEqual(results[1].data['school.name'], 'Beta University', 'Exact name on page 2');
  suite.assertEqual(results[2].data['school.name'], 'Massachusetts Institute of Technology',
    'Abbreviation keeps the first school');
  suite.assertEqual(results[3].data['school.name'], 'Gamma College', 'Failed page falls back to the serial retry');
  suite.assertEqual(results[4].data['school.name'], 'Alpha College', 'Duplicate name maps to the same result');

  suite.assertEqual(waves.length, 3, 'Exact wave plus two paging waves');
  suite.assertEqual(waves[0].length, 4, 'Wave 1 holds each unique name once');
  suite.assertEqual(waves[1].length, 2, 'Wave 2 holds only Beta and Gamma');
  suite.assertEqual(waves[2].length, 1, 'Wave 3 holds only Beta (Gamma failed and left the waves)');
  suite.assert(waves[1].concat(waves[2]).every((u) => nameOf(u) !== 'MIT' && nameOf(u) !== 'Alpha College'),
    'Resolved and gated names never reappear in paging waves');
  suite.assert(serial.length > 0 && serial.every((u) => nameOf(u) === 'Gamma College'),
    'Only the failed name is retried serially');
});

suite.test('a fetchAll exception mid-paging retries only unresolved names serially', () => {
  ensureApiKey();
  let wave = 0;
  const serial = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      serial.push(decoded);
      return response([{'school.name': nameOf(decoded)}]);
    },
    fetchAll(requests) {
      wave += 1;
      if (wave === 2) throw new Error('quota');
      return requests.map((r) => mixedFixture(decodeURIComponent(r.url)));
    },
  };
  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['Alpha College', 'Beta University'], {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(results[0].data['school.name'], 'Alpha College', 'Resolved name keeps its batch result');
  suite.assertEqual(results[1].data['school.name'], 'Beta University', 'Unresolved name is retried');
  suite.assert(serial.length > 0 && serial.every((u) => nameOf(u) === 'Beta University'),
    'Alpha College must not be re-fetched serially');
});

suite.test('single and batch paths choose the same school for the same fixtures', () => {
  const names = ['Alpha College', 'Beta University', 'MIT', 'Gamma College'];
  const gammaFixture = (url) => (pageOf(url) === 1 && nameOf(url) === 'Gamma College' ?
    response([], 429, {}) :
    mixedFixture(url));
  const single = names.map((n) => runSingle(n, gammaFixture).result);

  ensureApiKey();
  global.UrlFetchApp = {
    fetch(url) {
      return gammaFixture(decodeURIComponent(url));
    },
    fetchAll(requests) {
      return requests.map((r) => gammaFixture(decodeURIComponent(r.url)));
    },
  };
  const batch = CollegeTools.Scorecard.fetchCollegeDataBatch(names, {
    executionBudget: {canContinue() { return true; }},
  });
  names.forEach((n, i) => {
    suite.assertEqual(batch[i].ok, single[i].ok, `Parity of ok for ${n}`);
    suite.assertEqual(batch[i].ok ? batch[i].data['school.name'] : '', single[i].ok ? single[i].data['school.name'] : '',
      `Parity for ${n}`);
  });
  suite.assertEqual(single[3].ok, false, 'Gamma fails in both paths when page 1 keeps failing');
});

suite.test('batch paging stops with unresolved rows, not guessed schools, when the budget ends', () => {
  ensureApiKey();
  let waveCount = 0;
  global.UrlFetchApp = {
    fetch() {
      throw new Error('No serial fetch expected');
    },
    fetchAll(requests) {
      waveCount += 1;
      return requests.map((r) => mixedFixture(decodeURIComponent(r.url)));
    },
  };
  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['Alpha College', 'Beta University'], {
    executionBudget: {canContinue() { return waveCount < 1; }},
  });
  suite.assertEqual(waveCount, 1, 'Only the first wave runs');
  suite.assertEqual(results[0].data['school.name'], 'Alpha College', 'A resolved name keeps its result');
  suite.assertEqual(results[1].ok, false, 'A name still paging is not written with the first-page school');
  suite.assertEqual(results[1].error, 'Execution time limit approaching', 'It reports the time limit');
});

suite.test('running out of time before the fallbacks is unverified, not a no-match', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      calls.push(decodeURIComponent(url));
      return response([], 200, {total: 0, page: 0, per_page: 5});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('Zeta Institute', {
    executionBudget: {canContinue() { return calls.length < 1; }},
  });
  suite.assertEqual(result.ok, false, 'No school is written');
  suite.assertEqual(result.unverified, true, 'and the row is not treated as a no-match');
});

suite.test('batch names never reached before the budget ends are unverified', () => {
  ensureApiKey();
  global.UrlFetchApp = {
    fetch() {
      throw new Error('No serial fetch expected');
    },
    fetchAll(requests) {
      return requests.map(() => response([]));
    },
  };
  let waves = 0;
  const results = CollegeTools.Scorecard.fetchCollegeDataBatch(['Zeta Institute'], {
    executionBudget: {canContinue() { return waves++ < 1; }},
  });
  suite.assertEqual(results[0].ok, false, 'Not written');
  suite.assertEqual(results[0].unverified, true, 'Flagged unverified');
});

suite.test('a failed first query is unverified and does not fall through to a substring school', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      calls.push(decoded);
      if (decoded.includes('school.name=~') || decoded.includes('school.search=')) {
        return response([{'school.name': 'State University of New York at New Paltz'}], 200, {total: 1});
      }
      return response([], 503, {});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('New York University', {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(result.ok, false, 'Nothing is written');
  suite.assertEqual(result.unverified, true, 'The row is left unchanged');
  suite.assert(!calls.some(isFallbackUrl), 'The regex and search fallbacks must not replace a failed exact query');
});

suite.test('an exact name matches when the typed name lacks accents', () => {
  const {result} = runSingle('University of Puerto Rico-Rio Piedras', (url) => response([
    {'school.name': 'University of Puerto Rico-Mayaguez'},
    {'school.name': 'University of Puerto Rico-Rio Piedras'.replace('Rio', 'R\u00edo')},
  ], 200, {total: 2, page: 0, per_page: 5}));
  suite.assertEqual(result.data['school.name'], 'University of Puerto Rico-R\u00edo Piedras',
    'Accents are ignored when choosing the exact school');
});

suite.test('a failed regex or search lookup is unverified, not a no-match', () => {
  ensureApiKey();
  const calls = [];
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      calls.push(decoded);
      if (isFallbackUrl(decoded)) return response([], 429, {});
      return response([], 200, {total: 0, page: 0, per_page: 5});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('Zeta Institute', {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(result.ok, false, 'Nothing is written');
  suite.assertEqual(result.unverified, true, 'A rate-limited fallback is not a real no-match');
  suite.assert(/regex:429/.test(result.error), `The error should keep the status, got: ${result.error}`);
});

suite.test('a curly apostrophe in the typed name still finds the exact school', () => {
  const {result} = runSingle('St. John\u2019s University', () => response([
    {'school.name': 'St. John\'s University-New York'.replace('-New York', ' Other')},
    {'school.name': 'St. John\'s University'},
  ], 200, {total: 2, page: 0, per_page: 5}));
  suite.assertEqual(result.data['school.name'], 'St. John\'s University', 'Apostrophe style is ignored');
});

suite.test('a permanent first-query error is not unverified and keeps its status', () => {
  ensureApiKey();
  global.UrlFetchApp = {
    fetch() {
      return response([], 403, {});
    },
  };
  const result = CollegeTools.Scorecard.fetchCollegeData('New York University', {
    executionBudget: {canContinue() { return true; }},
  });
  suite.assertEqual(result.ok, false, 'No school is written');
  suite.assert(!result.unverified, 'A revoked key is not something to retry');
  suite.assert(/exact:403/.test(result.error), `The status should reach the error, got: ${result.error}`);
});

process.exit(suite.summary() ? 0 : 1);
