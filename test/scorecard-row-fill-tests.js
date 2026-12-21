/**
 * Row fill with a school found on a later Scorecard page: user-owned cells survive.
 */
const {createHarness, TestSuite} = require('./support');

const harness = createHarness([
  'config.js', 'execution-budget.js', 'utils.js', 'schema.js', 'formatting.js', 'formulas.js',
  'travel.js', 'financial.js', 'admissions.js', 'trackers.js', 'scorecard.js', 'colleges.js',
]);
const {CollegeTools, mockSpreadsheet, setupWorkbook, getCollegeColumn} = harness;
const suite = new TestSuite();

function response(results, metadata) {
  return {
    getResponseCode() {
      return 200;
    },
    getContentText() {
      return JSON.stringify({results, metadata});
    },
  };
}

function mountPagedScorecard() {
  global.UrlFetchApp = {
    fetch(url) {
      const decoded = decodeURIComponent(url);
      if (/[?&]page=1(&|$)/.test(decoded)) {
        return response([
          {'school.name': 'Stony Brook University'},
          {'school.name': 'New York University', 'school.city': 'New York', 'school.state': 'NY'},
        ], {total: 12, page: 1, per_page: 5});
      }
      return response([
        {'school.name': 'Dominican University New York', 'school.city': 'Orangeburg', 'school.state': 'NY'},
        {'school.name': 'Columbia University in the City of New York'},
      ], {total: 12, page: 0, per_page: 5});
    },
  };
}

function setup() {
  const {colleges} = setupWorkbook({});
  mockSpreadsheet.insertSheet(CollegeTools.Config.SHEET_NAMES.API_KEY).getRange('A1').setValue('valid-api-key-123');
  return colleges;
}

suite.test('row fill from a later page keeps user ratings and user notes', () => {
  const colleges = setup();
  mountPagedScorecard();
  const col = (h) => getCollegeColumn(h, colleges);
  colleges.getRange(3, 1).setValue('New York University');
  colleges.getRange(3, col('Program Fit (1-5)')).setValue(4);
  colleges.getRange(3, col('Notes')).setValue('Toured in May - loved it');

  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, skipTrackerSetup: true});

  suite.assert(res.ok !== false, 'Fill should succeed');
  suite.assertEqual(colleges.getRange(3, col('City')).getValue(), 'New York', 'API fields come from the page-1 school');
  suite.assertEqual(colleges.getRange(3, col('State')).getValue(), 'NY', 'State comes from the page-1 school');
  suite.assertEqual(colleges.getRange(3, col('Program Fit (1-5)')).getValue(), 4, 'User rating preserved');
  suite.assertEqual(colleges.getRange(3, col('Notes')).getValue(), 'Toured in May - loved it', 'User note preserved');
});

suite.test('row fill from a later page stamps the auto note with version and school, not paging notes', () => {
  const colleges = setup();
  mountPagedScorecard();
  const col = (h) => getCollegeColumn(h, colleges);
  colleges.getRange(3, 1).setValue('New York University');

  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, skipTrackerSetup: true});

  const note = String(colleges.getRange(3, col('Notes')).getValue());
  suite.assertEqual(note, `${CollegeTools.Config.VERSION} | New York University`,
    `Auto-stamp should stay in the "version | school" form, got: ${note}`);
  suite.assert(!/exact:/.test(note), 'Paging notes must not leak into the Notes cell');
});

suite.test('an unreadable later page leaves an already-filled row exactly as it was', () => {
  const colleges = setup();
  mountPagedScorecard();
  const col = (h) => getCollegeColumn(h, colleges);
  colleges.getRange(3, 1).setValue('New York University');
  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, skipTrackerSetup: true});
  colleges.getRange(3, col('Program Fit (1-5)')).setValue(4);
  const before = colleges.getRange(3, 1, 1, colleges.getLastColumn()).getValues()[0];
  suite.assertEqual(colleges.getRange(3, col('City')).getValue(), 'New York', 'Precondition: the row is filled');

  const real = CollegeTools.Scorecard.fetchCollegeData;
  CollegeTools.Scorecard.fetchCollegeData = () => ({ok: false, unverified: true, error: 'could not read page 2'});
  harness.mockUi.alerts = [];
  try {
    const res = CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: false});
    suite.assertEqual(res.ok, false, 'The refill reports failure');
    suite.assertEqual(res.msg, 'unverified', 'as unverified, not as no match');
    suite.assert(!res.trackerInfo, 'No tracker sync is requested');
    const after = colleges.getRange(3, 1, 1, colleges.getLastColumn()).getValues()[0];
    suite.assertEqual(JSON.stringify(after), JSON.stringify(before), 'Every cell, including API-owned ones, is unchanged');
    const alert = harness.mockUi.alerts[harness.mockUi.alerts.length - 1];
    suite.assert(alert && /Details: could not read page 2/.test(alert.title + alert.message), 'The alert shows the real error');
    suite.assert(alert && /Try again/.test(alert.title + alert.message) && !/No match/.test(alert.title + alert.message),
      `The alert should ask for a retry, got: ${JSON.stringify(alert)}`);
  } finally {
    CollegeTools.Scorecard.fetchCollegeData = real;
  }
});

suite.test('batch names still paging when the budget ends are marked unverified', () => {
  setup();
  let wave = 0;
  global.UrlFetchApp = {
    fetch() {
      throw new Error('no serial fetch expected');
    },
    fetchAll(requests) {
      wave += 1;
      return requests.map(() => response([{'school.name': 'Acme College North'}], {total: 50, page: 0, per_page: 5}));
    },
  };
  const res = CollegeTools.Scorecard.fetchCollegeDataBatch(['Acme College'], {
    executionBudget: {canContinue() { return wave < 1; }},
  });
  suite.assertEqual(res[0].ok, false, 'Not written as a guess');
  suite.assertEqual(res[0].unverified, true, 'and flagged unverified like the single-row path');
});

suite.test('a batch skips an unverified row between verified rows, even during edits', () => {
  const colleges = setup();
  const names = ['First', 'MIT', 'Third'];
  names.forEach((name, i) => colleges.getRange(3 + i, 1).setValue(name));
  const warning = 'College Tools: matched "MIT" to "Other". Check that this is the school you meant.';
  colleges.getRange(4, 1).setNote(warning);
  const formula = colleges.getRange(4, getCollegeColumn('Weighted Score', colleges));
  formula.setFormula('=1+1');
  const notes = colleges.getRange(4, getCollegeColumn('Notes', colleges));
  notes.setValue('before');
  colleges.getActiveRangeList = () => ({getRanges: () => [colleges.getRange(3, 1, 3, 1)]});
  const real = CollegeTools.Scorecard.fetchCollegeDataBatch;
  CollegeTools.Scorecard.fetchCollegeDataBatch = () => {
    notes.setValue('edited during lookup');
    return names.map((name, i) => i === 1 ? {ok: false, unverified: true, error: 'timeout'} :
      {ok: true, data: {'school.name': name, 'school.city': name + ' City'}});
  };
  try {
    colleges.resetCallCounts();
    CollegeTools.Colleges.fillSelectedRows();
    suite.assertEqual(notes.getValue(), 'edited during lookup', 'Do not restore a stale snapshot');
    suite.assertEqual(formula.getFormula(), '=1+1', 'Formula preserved');
    suite.assertEqual(colleges.getRange(4, 1).getNote(), warning, 'Keep warning for existing match');
    suite.assertEqual(colleges.callCounts.setValues, 2, 'Write only the verified runs');
    for (const r of [3, 5]) {
      suite.assertEqual(colleges.getRange(r, getCollegeColumn('City', colleges)).getValue(), names[r - 3] + ' City', 'Verified neighbor refreshed');
    }
  } finally {
    CollegeTools.Scorecard.fetchCollegeDataBatch = real;
  }
});

suite.test('a shared name comparison selects an equivalent official name ahead of substring hits', () => {
  const colleges = setup();
  colleges.getRange(3, 1).setValue('Example Arts and Sciences–West');
  let url;
  global.UrlFetchApp = {fetch(request) {
    url = decodeURIComponent(request);
    return response([{'school.name': 'Example Arts and Sciences-West Extension'},
      {'school.name': 'Example Arts & Sciences-West'}]);
  }};
  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, skipTrackerSetup: true});
  suite.assert(url.includes('Sciences-West'), 'Preserve the dash in the query');
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'Example Arts & Sciences-West', 'Prefer equivalent name');
});

process.exit(suite.summary() ? 0 : 1);
