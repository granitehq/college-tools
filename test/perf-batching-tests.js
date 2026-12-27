/**
 * Performance-batching regression tests.
 *
 * Guards the bulk-write refactors that replaced per-row/per-cell round-trips:
 *   - repairCollegeSync bulk tracker rebuild (trackers.js)
 *   - enhanceFormatsDropdowns / applyStandardValidations batched formats+validations (formatting.js)
 *   - dashboard stat-row batched writes (dashboard.js)
 *
 * These assert both behavior preservation and the round-trip reduction
 * (setFormula/setValue call counts) that the optimizations depend on.
 */
const {createHarness, TestSuite} = require('./support');

const harness = createHarness([
  'config.js', 'utils.js', 'schema.js', 'formulas.js',
  'formatting.js', 'trackers.js', 'colleges.js', 'dashboard.js',
  'task-catalog.js', 'task-planner.js', 'task-management.js',
]);
const {CollegeTools, mockSpreadsheet, setupWorkbook, getCollegeColumn} = harness;
const suite = new TestSuite();
const C = CollegeTools.Config;

function sheet(name) { return mockSpreadsheet.getSheetByName(name); }
function col(sh, h) { return CollegeTools.Utils.colIndex(sh, h); }

/* ---- items 1-2: repairCollegeSync bulk rebuild ---- */

suite.test('repairCollegeSync repositions rows, preserves formulas, syncs names/COA in bulk', () => {
  const {colleges} = setupWorkbook({});
  const coaCol = getCollegeColumn('Total Cost of Attendance', colleges);
  colleges.getRange(3, 1).setValue('Beta');
  colleges.getRange(3, coaCol).setValue(20000);
  colleges.getRange(4, 1).setValue('Gamma');
  colleges.getRange(4, coaCol).setValue(30000);
  colleges.getRange(5, 1).setValue('Delta');
  colleges.getRange(5, coaCol).setValue(0);

  const fa = sheet(C.SHEET_NAMES.FINANCIAL_AID);
  const faName = col(fa, 'College Name');
  const faNet = col(fa, 'Net Price After Aid');
  const faNote = col(fa, 'Merit Scholarships');
  fa.getRange(2, faName).setValue('Gamma');
  fa.getRange(2, faNet).setFormula('=A2+1');
  fa.getRange(2, faNote).setValue('gamma-note');
  fa.getRange(3, faName).setValue('Beta');
  fa.getRange(3, faNote).setValue('beta-note');
  // Row 4 belonged to a removed college (Zeta): a stale entered value plus a
  // structural formula. Delta (new) reuses this row.
  fa.getRange(4, faName).setValue('Zeta');
  fa.getRange(4, faNote).setValue('zeta-note');
  fa.getRange(4, faNet).setFormula('=A4+2');

  fa.resetCallCounts();
  const result = CollegeTools.Trackers.repairCollegeSync({suppressAlert: true});

  suite.assertEqual(result.count, 3, 'three colleges processed');
  suite.assertEqual(fa.getRange(2, faName).getValue(), 'Beta', 'Beta canonical @row2');
  suite.assertEqual(fa.getRange(3, faName).getValue(), 'Gamma', 'Gamma canonical @row3');
  suite.assertEqual(fa.getRange(4, faName).getValue(), 'Delta', 'Delta canonical @row4');
  suite.assertEqual(fa.getRange(2, faNote).getValue(), 'beta-note', 'Beta data repositioned');
  suite.assertEqual(fa.getRange(3, faNote).getValue(), 'gamma-note', 'Gamma data repositioned');
  suite.assertEqual(fa.getRange(3, faNet).getFormula(), '=A2+1', 'formula preserved on move');
  suite.assertEqual(fa.getRange(2, col(fa, 'Total Cost of Attendance')).getValue(), 20000, 'Beta COA synced');
  suite.assertEqual(fa.getRange(4, col(fa, 'Total Cost of Attendance')).getValue(), '', 'Delta COA 0 -> empty');
  // Item 3: new college on a reused row starts clean (stale value cleared)...
  suite.assertEqual(fa.getRange(4, faNote).getValue(), '', 'Delta does not inherit removed college value');
  // ...but the row's structural formula column survives.
  suite.assertEqual(fa.getRange(4, faNet).getFormula(), '=A4+2', 'formula on reused row preserved');
  suite.assertEqual(fa.callCounts.setFormula, 0, 'no per-cell setFormula');
  suite.assert(fa.callCounts.setValues <= 2, 'bulk block write (got ' + fa.callCounts.setValues + ')');
});

suite.test('repairCollegeSync skips restore for duplicate tracker names but sets canonical name', () => {
  const {colleges} = setupWorkbook({});
  colleges.getRange(3, 1).setValue('Echo');
  const st = sheet(C.SHEET_NAMES.STATUS_TRACKER);
  const stName = col(st, 'College Name');
  const stStatus = col(st, 'Application Status');
  st.getRange(2, stName).setValue('Echo');
  st.getRange(2, stStatus).setValue('Submitted');
  st.getRange(3, stName).setValue('Echo');

  const result = CollegeTools.Trackers.repairCollegeSync({suppressAlert: true});
  suite.assert(result.warnings.some(function(w) {
    return w.code === 'duplicate_tracker_name' && w.collegeName === 'Echo';
  }), 'duplicate warning emitted');
  suite.assertEqual(st.getRange(2, stName).getValue(), 'Echo', 'canonical name kept');
  suite.assertEqual(st.getRange(2, stStatus).getValue(), 'Submitted', 'ambiguous data not moved');
});

suite.test('batch row sync uses at most one block write per tracker', () => {
  setupWorkbook({});
  const trackers = [
    sheet(C.SHEET_NAMES.FINANCIAL_AID),
    sheet(C.SHEET_NAMES.CAMPUS_VISIT),
    sheet(C.SHEET_NAMES.APPLICATION_TIMELINE),
    sheet(C.SHEET_NAMES.STATUS_TRACKER),
  ];
  trackers.forEach((tracker) => tracker.resetCallCounts());

  CollegeTools.Trackers.syncCollegesToTrackersBatch([
    {sourceRow: 3, name: 'Alpha University', id: 'alpha-id', coa: 40000},
    {sourceRow: 4, name: 'Beta University', id: 'beta-id', coa: 50000},
  ]);

  trackers.forEach((tracker) => {
    suite.assert(tracker.callCounts.setValues <= 1,
      `${tracker.getName()} should use at most one block write`);
    suite.assertEqual(tracker.callCounts.setValue, 0,
      `${tracker.getName()} should avoid individual cell writes`);
  });
});

suite.test('row trimming keeps rows that contain data', () => {
  setupWorkbook({});
  const scholarships = sheet(C.SHEET_NAMES.SCHOLARSHIP_TRACKER);
  scholarships.maxRows = 1000;
  scholarships.getRange(130, 1).setValue('Scholarship 129');
  CollegeTools.Utils.trimAllSheets({suppressAlert: true});
  suite.assertEqual(scholarships.getMaxRows(), 130, 'Only empty rows should be removed');
  suite.assertEqual(scholarships.getRange(130, 1).getValue(), 'Scholarship 129', 'The last entry should remain');
});

suite.test('tracker sync expands beyond the 100-row optimized grid', () => {
  const {colleges} = setupWorkbook({});
  CollegeTools.Utils.trimAllSheets({suppressAlert: true});
  colleges.insertRowsAfter(100, 3);

  const trackers = [
    sheet(C.SHEET_NAMES.FINANCIAL_AID),
    sheet(C.SHEET_NAMES.CAMPUS_VISIT),
    sheet(C.SHEET_NAMES.APPLICATION_TIMELINE),
    sheet(C.SHEET_NAMES.STATUS_TRACKER),
  ];
  trackers.forEach((tracker) => {
    suite.assertEqual(tracker.getMaxRows(), 100, 'Optimization should keep a 100-row default');
  });

  const fa = trackers[0];
  const formulaCol = col(fa, 'Net Price After Aid');
  const validationCol = col(fa, 'FAFSA Submitted (Y/N)');
  fa.getRange(100, formulaCol).setFormula('=ROW()');
  fa.getRange(100, validationCol).setDataValidation({expanded: true});

  CollegeTools.Trackers.syncCollegeToTrackers({
    sourceRow: 103,
    name: 'Beyond One Hundred University',
    id: 'beyond-100',
    coa: 42000,
  });

  trackers.forEach((tracker) => {
    suite.assertEqual(tracker.getMaxRows(), 102,
      `${tracker.getName()} should expand to the mapped tracker row`);
    suite.assertEqual(tracker.getRange(102, col(tracker, 'College Name')).getValue(),
      'Beyond One Hundred University', `${tracker.getName()} should sync the added college`);
  });
  suite.assertEqual(fa.getRange(102, formulaCol).getFormula(), '=ROW()',
    'Expanded tracker rows should inherit structural formulas');
  suite.assert(fa.getRange(102, validationCol).getDataValidation().expanded,
    'Expanded tracker rows should inherit validation');
});

/* ---- item 3: batched formats + validations ---- */

suite.test('enhanceFormatsDropdowns batches validations, applies dropdowns, clears stray rules', () => {
  setupWorkbook({includeCampusSetting: true});
  const fa = sheet(C.SHEET_NAMES.FINANCIAL_AID);
  const colleges = sheet(C.SHEET_NAMES.COLLEGES);
  const tuitionCol = col(fa, 'Tuition & Fees');
  fa.getRange(2, tuitionCol).setDataValidation({stray: true});
  fa.resetCallCounts();

  CollegeTools.Formatting.enhanceFormatsDropdowns({suppressAlert: true});

  suite.assert(fa.callCounts.setDataValidations <= 1, 'FA validations in <=1 batch');
  suite.assert(fa.callCounts.setNumberFormats <= 1, 'FA formats in <=1 batch');
  const fafsaCol = col(fa, 'FAFSA Submitted (Y/N)');
  suite.assert(fa.getRange(2, fafsaCol).getDataValidation(), 'Y/N dropdown applied');
  suite.assert(fa.getRange(100, fafsaCol).getDataValidation(), 'dropdown applied through supported height');
  suite.assert(!fa.getRange(2, tuitionCol).getDataValidation(), 'stray validation cleared');
  const ratingCol = getCollegeColumn('Program Fit (1-5)', colleges);
  suite.assert(colleges.getRange(3, ratingCol).getDataValidation(), 'Colleges rating dropdown applied');
});

suite.test('setHeaders skips writes and resizing when headers are already current', () => {
  setupWorkbook({});
  const fa = sheet(C.SHEET_NAMES.FINANCIAL_AID);
  fa.resetCallCounts();

  const changed = CollegeTools.Utils.setHeaders(fa, C.HEADERS.FINANCIAL_AID);

  suite.assertEqual(changed, false, 'Current headers should be recognized as a no-op');
  suite.assertEqual(fa.callCounts.setValues, 0, 'Current headers should not be rewritten');
});

suite.test('applyStandardValidations preserves validations on untargeted columns', () => {
  setupWorkbook({});
  const fa = sheet(C.SHEET_NAMES.FINANCIAL_AID);
  const efcCol = col(fa, 'EFC (Expected Family Contribution)');
  fa.getRange(2, efcCol).setDataValidation({manual: true});

  CollegeTools.Formatting.applyStandardValidations(fa);

  suite.assert(fa.getRange(2, col(fa, 'FAFSA Submitted (Y/N)')).getDataValidation(), 'standard rule applied');
  const preserved = fa.getRange(2, efcCol).getDataValidation();
  suite.assert(preserved && preserved.manual === true, 'untargeted manual rule preserved');
});

/* ---- item 5: dashboard stat-row batching ---- */

suite.test('dashboard stat sections keep exact rows and formulas without per-cell setFormula', () => {
  setupWorkbook({});
  const sk = mockSpreadsheet.getSheetByName(C.SHEET_NAMES.SCHOLARSHIP_TRACKER);
  C.HEADERS.SCHOLARSHIP_TRACKER.forEach(function(h, i) {
    sk.getRange(2, i + 1).setValue(i === 0 ? 'Some Scholarship' : '');
  });
  const dash = mockSpreadsheet.insertSheet(C.SHEET_NAMES.DASHBOARD);
  dash.resetCallCounts();

  CollegeTools.Dashboard.refreshDashboard({suppressAlert: true});

  const label = function(row) { return dash.getRange(row, 1).getValue(); };
  suite.assertEqual(label(7), 'Total Colleges:', 'stat @7');
  suite.assertEqual(label(13), '💰 Cost Analysis', 'Section2 header @13');
  suite.assertEqual(label(20), '🏆 Top Performers', 'Section3 header @20');
  suite.assertEqual(label(25), '📋 Progress Tracking', 'Section4 header @25');
  suite.assertEqual(label(32), '🎓 Scholarship Summary', 'Section5 header @32');
  suite.assertEqual(label(34), 'Total Applied:', 'stat @34');
  suite.assertEqual(label(38), 'Potential Amount (Pending):', 'stat @38');
  suite.assert(String(dash.getRange(7, 2).getFormula()).charAt(0) === '=', 'stat B-cell is a formula');
  suite.assertEqual(dash.callCounts.setFormula, 0, 'no per-cell setFormula on dashboard');
});

/* ---- item 6: readTasks manual-default backfill batching ---- */

suite.test('readTasks batches the manual-task default backfill instead of per-cell writes', () => {
  setupWorkbook({});
  CollegeTools.TaskManagement.setupTaskManagement();
  const tasks = sheet(C.SHEET_NAMES.TASKS);
  tasks.getRange(2, col(tasks, 'Task')).setValue('Track a custom family task');
  tasks.getRange(3, col(tasks, 'Task')).setValue('Track a second custom family task');

  tasks.resetCallCounts();
  const result = CollegeTools.TaskManagement.readTasks();

  suite.assertEqual(tasks.callCounts.setValue, 0,
    'Manual-default backfill should not issue per-cell setValue calls');
  suite.assert(tasks.callCounts.setValues <= 2,
    'Manual-default backfill should batch each row into a single setValues call (got ' +
      tasks.callCounts.setValues + ')');
  const custom1 = result.find((task) => task.task === 'Track a custom family task');
  const custom2 = result.find((task) => task.task === 'Track a second custom family task');
  suite.assert(custom1 && /^MANUAL::/.test(custom1.taskId),
    'First custom row should get a stable manual ID');
  suite.assert(custom2 && /^MANUAL::/.test(custom2.taskId),
    'Second custom row should get a stable manual ID');
  suite.assertEqual(tasks.getRange(2, col(tasks, 'Status')).getValue(), 'Ready',
    'Backfilled defaults should still be persisted to the sheet');
  suite.assertEqual(tasks.getRange(3, col(tasks, 'Owner')).getValue(), 'Unassigned',
    'Backfilled defaults should still be persisted for every affected row');
});

process.exit(suite.summary() ? 0 : 1);
