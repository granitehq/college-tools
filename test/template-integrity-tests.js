/**
 * Template/sample replacement integrity tests.
 */

const {createHarness, TestSuite} = require('./support');

const harness = createHarness([
  'config.js',
  'utils.js',
  'schema.js',
  'execution-budget.js',
  'formatting.js',
  'trackers.js',
  'colleges.js',
]);
const {CollegeTools, mockSpreadsheet, mockUi, setupWorkbook, getCollegeColumn} = harness;

const observedBudgets = [];
let individualFetchCount = 0;
let batchFetchCount = 0;

function resultForName(name) {
  const state = name === 'Second' ? 'NY' : 'CA';
  const locale = name === 'Second' ? 41 : 21;
  return {
    ok: true,
    data: {
      // Names already ending in "University" are official; others get a suffix,
      // which models a looser (non-exact) Scorecard match.
      'school.name': name.endsWith(' University') ? name : `${name} University`,
      'school.city': `${name} City`,
      'school.state': state,
      'school.locale': locale,
      'school.school_url': `${name.toLowerCase()}.edu`,
      'school.ownership': 1,
      'latest.admissions.admission_rate.overall': 0.4,
      'latest.student.retention_rate.four_year.full_time': 0.85,
      'latest.completion.rate_suppressed.overall': 0.75,
      'latest.earnings.10_yrs_after_entry.median': 70000,
      'latest.cost.attendance.academic_year': 40000,
      'latest.cost.avg_net_price.overall': 25000,
      'latest.admissions.sat_scores.25th_percentile.math': 600,
      'latest.admissions.sat_scores.25th_percentile.critical_reading': 610,
      'latest.admissions.sat_scores.75th_percentile.math': 700,
      'latest.admissions.sat_scores.75th_percentile.critical_reading': 710,
      'latest.admissions.act_scores.25th_percentile.cumulative': 27,
      'latest.admissions.act_scores.75th_percentile.cumulative': 32,
    },
  };
}

CollegeTools.Scorecard = {
  fetchCollegeData(name, options) {
    individualFetchCount++;
    observedBudgets.push(options && options.executionBudget);
    return resultForName(name);
  },
  fetchCollegeDataBatch(names, options) {
    batchFetchCount++;
    observedBudgets.push(options && options.executionBudget);
    return names.map(resultForName);
  },
  typeFromOwnership(code) {
    return code === 1 ? 'Public' : '';
  },
};

const suite = new TestSuite();

suite.test('filling the same row twice replaces canonical tracker college names', () => {
  const {colleges} = setupWorkbook({includeCampusSetting: true});
  const campusSettingCol = getCollegeColumn('Campus Setting', colleges);

  colleges.getRange(3, 1).setValue('First');
  CollegeTools.Colleges.fillCollegeRow();

  const fa = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);
  suite.assertEqual(fa.getRange(2, 1).getValue(), 'First',
    'First fill should seed tracker row with the name kept in Colleges!A');
  suite.assertEqual(colleges.getRange(3, campusSettingCol).getValue(), 'Suburban',
    'First fill should compute Campus Setting');

  colleges.getRange(3, 1).setValue('Second');
  CollegeTools.Colleges.fillCollegeRow();

  suite.assertEqual(fa.getRange(2, 1).getValue(), 'Second',
    'Second fill should replace tracker name in the same row');
  suite.assertEqual(colleges.getRange(3, campusSettingCol).getValue(), 'Rural',
    'Second fill should replace Campus Setting instead of leaving stale data');
});

suite.test('an exact match keeps the official name; a loose match keeps the typed name', () => {
  const {colleges} = setupWorkbook();
  const fa = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);
  const cv = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.CAMPUS_VISIT);

  // Same name as Scorecard's: Colleges!A holds the official name.
  colleges.getRange(3, 1).setValue('First University');
  CollegeTools.Colleges.fillCollegeRow();
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'First University',
    'An exact match takes the official name');
  suite.assertEqual(fa.getRange(2, 1).getValue(), colleges.getRange(3, 1).getValue(),
    'Financial Aid must equal Colleges!A so its dropdown accepts it');

  // A different school than the one typed: the typed text stays in both places.
  colleges.getRange(3, 1).setValue('MIT');
  CollegeTools.Colleges.fillCollegeRow();
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'MIT', 'A loose match keeps what the user typed');
  [fa, cv].forEach((sheet) => {
    suite.assertEqual(sheet.getRange(2, 1).getValue(), 'MIT',
      'Trackers use the same name as Colleges!A so the dropdown validation accepts it');
  });
  const notesCol = getCollegeColumn('Notes', colleges);
  suite.assertEqual(colleges.getRange(3, notesCol).getValue(),
    `${CollegeTools.Config.VERSION} | MIT University (matched from "MIT")`,
    'Notes records which school was matched');
});

function officialResult(officialName) {
  const result = resultForName('x');
  result.data['school.name'] = officialName;
  return result;
}

suite.test('a case or spacing variant of the official name is rewritten to the official form', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('cornell   UNIVERSITY');
  CollegeTools.Colleges.fillCollegeRowCore(3, {
    suppressAlert: true,
    apiResult: officialResult('Cornell University'),
  });
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'Cornell University', 'Colleges!A takes the official form');
  const fa = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);
  suite.assertEqual(fa.getRange(2, 1).getValue(), 'Cornell University', 'Trackers take the same form');
});

suite.test('an official name with accents counts as exact even though sanitizing drops them', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('University of Puerto Rico-Río Piedras');
  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {
    suppressAlert: true,
    apiResult: officialResult('University of Puerto Rico-Río Piedras'),
  });
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'University of Puerto Rico-Río Piedras',
    'The accented official name is kept, not the sanitized one');
  suite.assertEqual(res.matchedName, '', 'It is not reported as a loose match');
});

suite.test('a loose match is reported to the user and keeps the typed name even when Notes has user text', () => {
  const {colleges} = setupWorkbook();
  const notesCol = getCollegeColumn('Notes', colleges);
  colleges.getRange(3, 1).setValue('Hravard');
  colleges.getRange(3, notesCol).setValue('my own note');
  mockUi.alerts = [];

  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, apiResult: officialResult('Harvard University')});
  suite.assertEqual(res.matchedName, 'Harvard University', 'The result carries the matched school');
  suite.assertEqual(res.typedName, 'Hravard', 'and the typed name');
  suite.assertEqual(colleges.getRange(3, notesCol).getValue(), 'my own note', 'User notes are untouched');
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'Hravard', 'Typed name stays');

  colleges.setActiveRow(3);
  colleges.getRange(3, 1).setValue('Hravard');
  mockSpreadsheet.setActiveSheet(colleges);
  const real = CollegeTools.Scorecard;
  CollegeTools.Scorecard = Object.assign({}, real, {fetchCollegeData: () => officialResult('Harvard University')});
  try {
    CollegeTools.Colleges.fillCollegeRow();
  } finally {
    CollegeTools.Scorecard = real;
  }
  const alert = mockUi.alerts[mockUi.alerts.length - 1];
  suite.assert(alert && /"Hravard" was matched to "Harvard University"/.test(alert.title + ' ' + alert.message),
    `The single-row alert should name the matched school, got: ${JSON.stringify(alert)}`);
});

suite.test('a Notes stamp that records a loose match is refreshed once the name is exact', () => {
  const {colleges} = setupWorkbook();
  const notesCol = getCollegeColumn('Notes', colleges);
  colleges.getRange(3, 1).setValue('Hravard');
  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, apiResult: officialResult('Harvard University')});
  suite.assertEqual(colleges.getRange(3, notesCol).getValue(),
    `${CollegeTools.Config.VERSION} | Harvard University (matched from "Hravard")`, 'Loose match is stamped');

  colleges.getRange(3, 1).setValue('Harvard University');
  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, apiResult: officialResult('Harvard University')});
  suite.assertEqual(colleges.getRange(3, notesCol).getValue(),
    `${CollegeTools.Config.VERSION} | Harvard University`, 'The stamp is refreshed, not kept as user text');
});

suite.test('an official name typed without its accents counts as exact', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('University of Puerto Rico-Rio Piedras');
  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {
    suppressAlert: true,
    apiResult: officialResult('University of Puerto Rico-Río Piedras'),
  });
  suite.assertEqual(res.matchedName, '', 'Not a loose match');
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'University of Puerto Rico-Río Piedras',
    'The official, accented name is written');
});

suite.test('a loose match leaves a cell note that outlives the alert, and refilling an exact match removes it', () => {
  const {colleges} = setupWorkbook();
  const real = CollegeTools.Scorecard;
  const fill = (apiResult) => {
    CollegeTools.Scorecard = Object.assign({}, real, {fetchCollegeData: () => apiResult});
    colleges.setActiveRow(3);
    mockSpreadsheet.setActiveSheet(colleges);
    try {
      CollegeTools.Colleges.fillCollegeRow();
    } finally {
      CollegeTools.Scorecard = real;
    }
  };

  colleges.getRange(3, 1).setValue('Hravard');
  colleges.getRange(3, getCollegeColumn('Notes', colleges)).setValue('my own note');
  fill(officialResult('Harvard University'));
  suite.assert(/matched "Hravard" to "Harvard University"/.test(colleges.getRange(3, 1).getNote()),
    `The name cell should carry the match note, got: ${colleges.getRange(3, 1).getNote()}`);

  colleges.getRange(3, 1).setValue('Harvard University');
  fill(officialResult('Harvard University'));
  suite.assertEqual(colleges.getRange(3, 1).getNote(), '', 'The note is removed once the match is exact');

  colleges.getRange(3, 1).setNote('my own cell note');
  colleges.getRange(3, 1).setValue('Hravard');
  fill(officialResult('Harvard University'));
  suite.assertEqual(colleges.getRange(3, 1).getNote(), 'my own cell note', 'A note the user wrote is never replaced');
});

suite.test('the sanitizer turns accents into plain letters, so a refilled accented name is searched sensibly', () => {
  suite.assertEqual(CollegeTools.Utils.sanitizeCollegeName('University of Puerto Rico-Río Piedras'),
    'University of Puerto Rico-Rio Piedras', 'Accents are folded, not deleted');
  suite.assertEqual(CollegeTools.Utils.sanitizeCollegeName('Café <b>U</b>'), 'Cafe bUb', 'Unsafe characters are still removed');
  suite.assertEqual(CollegeTools.Utils.sanitizeCollegeName('St. John\u2019s University'), 'St. John\'s University',
    'A curly apostrophe becomes a straight one');

  const {colleges} = setupWorkbook();
  const seen = [];
  const real = CollegeTools.Scorecard;
  CollegeTools.Scorecard = Object.assign({}, real, {
    fetchCollegeData: (name) => {
      seen.push(name);
      return officialResult('University of Puerto Rico-Río Piedras');
    },
  });
  try {
    colleges.getRange(3, 1).setValue('University of Puerto Rico-Río Piedras');
    CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true});
    suite.assertEqual(colleges.getRange(3, 1).getValue(), 'University of Puerto Rico-Río Piedras', 'First fill writes the official name');
    CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true});
  } finally {
    CollegeTools.Scorecard = real;
  }
  suite.assertEqual(seen[1], 'University of Puerto Rico-Rio Piedras', 'The refill searches for the folded name, not "Ro Piedras"');
});

suite.test('an en dash in the typed name matches the hyphen in the official name', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('University of Maryland\u2013College Park');
  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {
    suppressAlert: true,
    apiResult: officialResult('University of Maryland-College Park'),
  });
  suite.assertEqual(res.matchedName, '', 'Not reported as a loose match');
});

suite.test('"&" and "and" count as the same name', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('Texas A and M University');
  const res = CollegeTools.Colleges.fillCollegeRowCore(3, {
    suppressAlert: true,
    apiResult: officialResult('Texas A & M University'),
  });
  suite.assertEqual(res.matchedName, '', 'Not a loose match');
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'Texas A & M University', 'The official form is written');
});

suite.test('a user note sharing the match prefix survives loose, exact and unverified fills', () => {
  const {colleges} = setupWorkbook();
  const cell = colleges.getRange(3, 1);
  const warning = 'College Tools: matched "MIT" to "Other". Check that this is the school you meant.';
  colleges.setActiveRow(3);
  for (const note of ['College Tools: ask counselor', warning + ' My addition']) {
    cell.setNote(note);
    for (const name of ['First', 'First University']) {
      cell.setValue(name);
      CollegeTools.Colleges.fillCollegeRow();
      suite.assertEqual(cell.getNote(), note, 'Preserve user text');
    }
  }
  const real = CollegeTools.Scorecard.fetchCollegeData;
  try {
    cell.setNote(warning);
    CollegeTools.Scorecard.fetchCollegeData = () => ({ok: false, unverified: true, error: 'timeout'});
    CollegeTools.Colleges.fillCollegeRow();
    suite.assertEqual(cell.getNote(), warning, 'An incomplete lookup must keep the prior warning');
  } finally {
    CollegeTools.Scorecard.fetchCollegeData = real;
  }
});

suite.test('a failed fill removes our own stale match note', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('Zzzz');
  colleges.getRange(3, 1).setNote('College Tools: matched "Hravard" to "Harvard University". Check that this is the school you meant.');
  const real = CollegeTools.Scorecard;
  CollegeTools.Scorecard = Object.assign({}, real, {fetchCollegeData: () => ({ok: false, error: 'no match'})});
  try {
    colleges.setActiveRow(3);
    mockSpreadsheet.setActiveSheet(colleges);
    CollegeTools.Colleges.fillCollegeRow();
  } finally {
    CollegeTools.Scorecard = real;
  }
  suite.assertEqual(colleges.getRange(3, 1).getNote(), '', 'Our stale note is cleared when the fill fails');
});

suite.test('a no-match row keeps the typed name in the trackers too', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('Zzzz Nonexistent College');
  CollegeTools.Colleges.fillCollegeRowCore(3, {suppressAlert: true, apiResult: {ok: false, error: 'no match'}});
  const fa = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'Zzzz Nonexistent College', 'Colleges!A keeps the typed name');
  suite.assertEqual(fa.getRange(2, 1).getValue(), 'Zzzz Nonexistent College', 'Trackers use the same typed name');
});

suite.test('batch fill lists rows matched to a different name', () => {
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('First University');
  colleges.getRange(4, 1).setValue('Second');
  colleges.getActiveRangeList = function() {
    return {
      getRanges: function() {
        return [{getRow: function() { return 3; }, getNumRows: function() { return 2; }}];
      },
    };
  };
  mockUi.alerts = [];
  CollegeTools.Colleges.fillSelectedRows();
  const alert = mockUi.alerts[mockUi.alerts.length - 1];
  const text = alert ? (alert.title + ' ' + alert.message) : '';
  suite.assert(/Matched to a different name/.test(text) && /Row 4: "Second" -> Second University/.test(text),
    `The batch summary should list the loose row, got: ${text}`);
  suite.assert(!/Row 3:/.test(text), 'An exact row is not listed');
  suite.assert(/matched "Second" to "Second University"/.test(colleges.getRange(4, 1).getNote()),
    'A batch-filled loose row also gets the cell note');
  suite.assertEqual(colleges.getRange(3, 1).getNote(), '', 'An exact row gets no note');
});

suite.test('batch fill keeps tracker sync enabled', () => {
  individualFetchCount = 0;
  batchFetchCount = 0;
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('First');
  colleges.getRange(4, 1).setValue('Second');

  colleges.getActiveRangeList = function() {
    return {
      getRanges: function() {
        return [{
          getRow: function() { return 3; },
          getNumRows: function() { return 2; },
        }];
      },
    };
  };
  colleges.resetCallCounts();

  CollegeTools.Colleges.fillSelectedRows();

  const cv = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.CAMPUS_VISIT);
  suite.assertEqual(cv.getRange(2, 1).getValue(), 'First',
    'Batch fill should sync the first tracker row');
  suite.assertEqual(cv.getRange(3, 1).getValue(), 'Second',
    'Batch fill should sync the second tracker row');
  suite.assertEqual(colleges.getRange(3, 1).getValue(), 'First',
    'A loose match must not overwrite the typed name');
  suite.assertEqual(colleges.getRange(4, 1).getValue(), 'Second',
    'A loose match must not overwrite the typed name for any row');
  suite.assertEqual(batchFetchCount, 1, 'Batch fill should use one concurrent Scorecard batch');
  suite.assertEqual(individualFetchCount, 0, 'Healthy batch fill should not issue serial Scorecard fetches');
  suite.assertEqual(colleges.callCounts.setValues, 1,
    'Selected College rows should be written in one spreadsheet batch');
});

suite.test('batch fill backfills College ID on older Colleges sheets', () => {
  const {colleges} = setupWorkbook();
  const headers = colleges.getRange(2, 1, 1, colleges.getLastColumn()).getValues()[0]
    .filter((header) => header !== 'College ID');
  colleges.getRange(2, 1, 1, colleges.getLastColumn()).clearContent();
  colleges.getRange(2, 1, 1, headers.length).setValues([headers]);
  colleges.getRange(3, 1).setValue('First');
  colleges.getRange(4, 1).setValue('Second');

  colleges.getActiveRangeList = function() {
    return {
      getRanges: function() {
        return [{
          getRow: function() { return 3; },
          getNumRows: function() { return 2; },
        }];
      },
    };
  };

  CollegeTools.Colleges.fillSelectedRows();

  const idCol = getCollegeColumn('College ID', colleges);
  suite.assert(idCol, 'Batch fill should auto-append College ID on older sheets');
  suite.assert(colleges.getRange(3, idCol).getValue(), 'Batch fill should stamp the first row College ID');
  suite.assert(colleges.getRange(4, idCol).getValue(), 'Batch fill should stamp the second row College ID');
});

suite.test('discontiguous batch fill does not rewrite unselected rows', () => {
  const {colleges} = setupWorkbook();
  const notesColumn = getCollegeColumn('Notes', colleges);
  colleges.getRange(3, 1).setValue('First');
  colleges.getRange(4, notesColumn).setFormula('=1+1');
  colleges.getRange(5, 1).setValue('Second');
  colleges.getActiveRangeList = function() {
    return {
      getRanges: function() {
        return [
          {getRow: function() { return 3; }, getNumRows: function() { return 1; }},
          {getRow: function() { return 5; }, getNumRows: function() { return 1; }},
        ];
      },
    };
  };
  colleges.resetCallCounts();

  CollegeTools.Colleges.fillSelectedRows();

  suite.assertEqual(colleges.getRange(4, notesColumn).getFormula(), '=1+1',
    'Unselected row formulas should remain untouched');
  suite.assertEqual(colleges.callCounts.setValues, 2,
    'Each contiguous selected block should receive one write');
});

suite.test('batch fill passes one shared execution budget through row fetches', () => {
  observedBudgets.length = 0;
  const {colleges} = setupWorkbook();
  colleges.getRange(3, 1).setValue('First');
  colleges.getRange(4, 1).setValue('Second');

  colleges.getActiveRangeList = function() {
    return {
      getRanges: function() {
        return [{
          getRow: function() { return 3; },
          getNumRows: function() { return 2; },
        }];
      },
    };
  };

  CollegeTools.Colleges.fillSelectedRows();

  suite.assertEqual(observedBudgets.length, 1, 'Concurrent batch should receive one shared budget');
  suite.assert(observedBudgets[0], 'Batch fetch should receive an execution budget');
  suite.assertEqual(typeof observedBudgets[0].canContinue, 'function', 'Budget should expose canContinue');
});

suite.test('fills preserve legacy and family columns from a wider published template', () => {
  const {colleges} = setupWorkbook();
  const first = colleges.getLastColumn() + 1;
  colleges.getRange(2, first, 1, 3).setValues([['Decision Plan', 'Application Deadline', 'Family formula']]);
  colleges.getRange(3, 1).setValue('First');
  colleges.getRange(3, first).setValue('Early action');
  colleges.getRange(3, first + 1).setValue('November 1');
  colleges.getRange(3, first + 2).setFormula('=1+1');
  for (const apiResult of [resultForName('First'), {ok: false, error: 'no match'}]) {
    CollegeTools.Colleges.fillCollegeRowCore(3, {apiResult, suppressAlert: true});
    // College ID moves back to the end when a family adds columns.
    const col = (label) => getCollegeColumn(label, colleges);
    suite.assertEqual(colleges.getRange(3, col('Decision Plan')).getValue(), 'Early action', 'Decision preserved');
    suite.assertEqual(colleges.getRange(3, col('Application Deadline')).getValue(), 'November 1', 'Deadline preserved');
    suite.assertEqual(colleges.getRange(3, col('Family formula')).getFormula(), '=1+1', 'Custom formula preserved');
  }
});

const success = suite.summary();
process.exit(success ? 0 : 1);
