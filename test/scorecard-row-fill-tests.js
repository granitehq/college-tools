/**
 * Row fill with a school found on a later Scorecard page: user-owned cells survive.
 */
const {createHarness, TestSuite} = require('./support');

const harness = createHarness([
  'config.js', 'utils.js', 'schema.js', 'formatting.js', 'formulas.js',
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

suite.test('an unreadable later page tells the user to try again, not that there is no match', () => {
  const colleges = setup();
  const real = CollegeTools.Scorecard.fetchCollegeData;
  CollegeTools.Scorecard.fetchCollegeData = () => ({ok: false, unverified: true, error: 'could not read page 2'});
  harness.mockUi.alerts = [];
  try {
    colleges.getRange(3, 1).setValue('New York University');
    const res = CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: false, skipTrackerSetup: true});
    suite.assertEqual(res.ok, false, 'The row is not filled');
    suite.assertEqual(res.msg, 'unverified', 'It is reported as unverified, not as no match');
    const alert = harness.mockUi.alerts[harness.mockUi.alerts.length - 1];
    suite.assert(alert && /Try again/.test(alert.title + alert.message) && !/No match/.test(alert.title + alert.message),
      `The alert should ask for a retry, got: ${JSON.stringify(alert)}`);
    suite.assertEqual(colleges.getRange(3, 1).getValue(), 'New York University', 'The typed name is kept');
  } finally {
    CollegeTools.Scorecard.fetchCollegeData = real;
  }
});

process.exit(suite.summary() ? 0 : 1);
