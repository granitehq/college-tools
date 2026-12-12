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

  const result = CollegeTools.Scorecard.fetchCollegeData('MIT', {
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

process.exit(suite.summary() ? 0 : 1);
