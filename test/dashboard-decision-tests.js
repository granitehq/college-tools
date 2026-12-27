/**
 * Dashboard decision-view and deadline aggregation tests.
 */

const {createHarness, TestSuite} = require('./support');

const harness = createHarness([
  'config.js',
  'utils.js',
  'formulas.js',
  'schema.js',
  'dashboard.js',
]);
const {CollegeTools, mockSpreadsheet, setupWorkbook} = harness;
const suite = new TestSuite();

function col(sheet, header, headerRow) {
  const headers = sheet.getRange(headerRow, 1, 1, sheet.getLastColumn()).getValues()[0];
  return headers.indexOf(header) + 1;
}

function findRow(sheet, label, maxRows = 120) {
  for (let row = 1; row <= maxRows; row++) {
    if (sheet.getRange(row, 1).getValue() === label) return row;
  }
  return 0;
}

suite.test('dashboard aggregates dated tracker items due in the next 60 days', () => {
  setupWorkbook();
  const timeline = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.APPLICATION_TIMELINE);
  const financial = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);
  const scholarship = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.SCHOLARSHIP_TRACKER);

  timeline.getRange(2, col(timeline, 'College Name', 1)).setValue('Alpha University');
  timeline.getRange(2, col(timeline, 'Application Deadline', 1)).setValue(new Date('2026-07-20T00:00:00'));
  timeline.getRange(2, col(timeline, 'Completion Status (%)', 1)).setValue(80);
  timeline.getRange(3, col(timeline, 'College Name', 1)).setValue('Beta College');
  timeline.getRange(3, col(timeline, 'Enrollment Deposit Deadline', 1)).setValue(new Date('2026-09-20T00:00:00'));

  financial.getRange(2, col(financial, 'College Name', 1)).setValue('Alpha University');
  financial.getRange(2, col(financial, 'FAFSA Deadline', 1)).setValue(new Date('2026-07-12T00:00:00'));
  financial.getRange(2, col(financial, 'FAFSA Submitted (Y/N)', 1)).setValue('Y');

  scholarship.getRange(2, col(scholarship, 'Scholarship Name', 1)).setValue('Local STEM Grant');
  scholarship.getRange(2, col(scholarship, 'Deadline', 1)).setValue(new Date('2026-07-10T00:00:00'));
  scholarship.getRange(2, col(scholarship, 'Award Status (Pending/Awarded/Declined)', 1)).setValue('Pending');

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-07-05T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  const dueRow = findRow(dashboard, "What's Due Next");
  suite.assert(dueRow > 0, 'Dashboard should include a due-next section');
  suite.assertEqual(dashboard.getRange(dueRow + 2, 1).getValue(), 'College/Source',
    'Due-next table should expose the source college or scholarship');
  suite.assertEqual(dashboard.getRange(dueRow + 3, 1).getValue(), 'Local STEM Grant',
    'Due-next table should sort the soonest dated item first');
  suite.assertEqual(dashboard.getRange(dueRow + 3, 2).getValue(), 'Scholarship Tracker: Deadline',
    'Due-next rows should name the source tracker and date field');
  suite.assertEqual(dashboard.getRange(dueRow + 4, 2).getValue(), 'Application Timeline: Application Deadline',
    'The submitted FAFSA should be left out, so the application deadline comes next');
  suite.assertEqual(dashboard.getRange(dueRow + 4, 4).getValue(), 15,
    'Days-left column should be computed from the dashboard refresh date');
  suite.assertEqual(dashboard.getRange(dueRow + 5, 1).getValue(), '',
    'Dates outside the next 60 days should be excluded');
});

suite.test('dashboard compares accepted offers side by side', () => {
  setupWorkbook();
  const colleges = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.COLLEGES);
  const status = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.STATUS_TRACKER);
  const financial = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.FINANCIAL_AID);

  colleges.getRange(3, col(colleges, 'College Name', 2)).setValue('Alpha University');
  colleges.getRange(3, col(colleges, 'Weighted Score', 2)).setValue(4.7);
  colleges.getRange(4, col(colleges, 'College Name', 2)).setValue('Beta College');
  colleges.getRange(4, col(colleges, 'Weighted Score', 2)).setValue(4.1);

  status.getRange(2, col(status, 'College Name', 1)).setValue('Alpha University');
  status.getRange(2, col(status, 'Decision/Result', 1)).setValue('Accepted');
  status.getRange(3, col(status, 'College Name', 1)).setValue('Beta College');
  status.getRange(3, col(status, 'Decision/Result', 1)).setValue('Denied');

  financial.getRange(2, col(financial, 'College Name', 1)).setValue('Alpha University');
  financial.getRange(2, col(financial, 'Out-of-Pocket Cost', 1)).setValue(22000);
  financial.getRange(2, col(financial, '4-Year Projected Cost', 1)).setValue(94000);
  financial.getRange(2, col(financial, 'Subsidized Loans', 1)).setValue(3500);
  financial.getRange(2, col(financial, 'Unsubsidized Loans', 1)).setValue(2000);
  financial.getRange(2, col(financial, 'Parent PLUS Loans', 1)).setValue(4000);

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-07-05T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  const offerRow = findRow(dashboard, 'Accepted Offer Comparison');
  suite.assert(offerRow > 0, 'Dashboard should include an accepted-offer comparison section');
  suite.assertEqual(dashboard.getRange(offerRow + 2, 1).getValue(), 'College',
    'Offer comparison should include a table header');
  suite.assertEqual(dashboard.getRange(offerRow + 3, 1).getValue(), 'Alpha University',
    'Accepted schools should be listed in the offer comparison table');
  suite.assertEqual(dashboard.getRange(offerRow + 3, 2).getValue(), 22000,
    'Offer comparison should show real net annual cost from the award tracker');
  suite.assertEqual(dashboard.getRange(offerRow + 3, 3).getValue(), 94000,
    'Offer comparison should show four-year projected cost');
  suite.assertEqual(dashboard.getRange(offerRow + 3, 4).getValue(), 38000,
    'Offer comparison should project loan burden at graduation from annual offered loans');
  suite.assertEqual(dashboard.getRange(offerRow + 3, 5).getValue(), 4.7,
    'Offer comparison should include the college weighted score');
  suite.assertEqual(dashboard.getRange(offerRow + 4, 1).getValue(), '',
    'Non-accepted schools should not appear in the offer comparison');
});


suite.test('dashboard summarizes decision outcomes and next deposit deadline', () => {
  setupWorkbook();
  const status = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.STATUS_TRACKER);
  const timeline = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.APPLICATION_TIMELINE);

  status.getRange(2, col(status, 'College Name', 1)).setValue('Alpha University');
  status.getRange(2, col(status, 'Decision/Result', 1)).setValue('Accepted');
  status.getRange(3, col(status, 'College Name', 1)).setValue('Beta College');
  status.getRange(3, col(status, 'Decision/Result', 1)).setValue('Waitlisted');
  status.getRange(4, col(status, 'College Name', 1)).setValue('Gamma Institute');
  status.getRange(4, col(status, 'Decision/Result', 1)).setValue('Pending');
  status.getRange(5, col(status, 'College Name', 1)).setValue('Delta State');
  status.getRange(5, col(status, 'Decision/Result', 1)).setValue('Denied');

  timeline.getRange(2, col(timeline, 'College Name', 1)).setValue('Alpha University');
  timeline.getRange(2, col(timeline, 'Enrollment Deposit Deadline', 1)).setValue(new Date('2026-04-20T00:00:00'));
  timeline.getRange(3, col(timeline, 'College Name', 1)).setValue('Epsilon College');
  timeline.getRange(3, col(timeline, 'Enrollment Deposit Deadline', 1)).setValue(new Date('2026-05-01T00:00:00'));

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-04-01T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  const decisionRow = findRow(dashboard, 'Decision Outcomes');
  suite.assert(decisionRow > 0, 'Dashboard should include a decision-outcome rollup section');
  suite.assertEqual(dashboard.getRange(decisionRow + 2, 1).getValue(), 'Accepted',
    'Decision rollup should list accepted count');
  suite.assertEqual(dashboard.getRange(decisionRow + 2, 2).getValue(), 1,
    'Accepted count should include accepted/admitted decisions');
  suite.assertEqual(dashboard.getRange(decisionRow + 3, 1).getValue(), 'Pending',
    'Decision rollup should list pending count');
  suite.assertEqual(dashboard.getRange(decisionRow + 3, 2).getValue(), 1,
    'Pending count should include pending decisions');
  suite.assertEqual(dashboard.getRange(decisionRow + 4, 1).getValue(), 'Waitlisted',
    'Decision rollup should list waitlisted count');
  suite.assertEqual(dashboard.getRange(decisionRow + 4, 2).getValue(), 1,
    'Waitlisted count should include waitlisted decisions');
  suite.assertEqual(dashboard.getRange(decisionRow + 5, 1).getValue(), 'Denied',
    'Decision rollup should list denied count');
  suite.assertEqual(dashboard.getRange(decisionRow + 5, 2).getValue(), 1,
    'Denied count should include denied/rejected decisions');
  suite.assertEqual(dashboard.getRange(decisionRow + 7, 1).getValue(), 'Next Deposit Deadline',
    'Decision rollup should identify the next deposit deadline');
  suite.assertEqual(dashboard.getRange(decisionRow + 7, 2).getValue(), 'Alpha University',
    'Next deposit deadline should use the earliest future deposit date');
  suite.assertEqual(dashboard.getRange(decisionRow + 7, 3).getValue(), 19,
    'Next deposit deadline should include days left');
});

suite.test('dashboard reports Reach Match Likely balance and warns when lopsided', () => {
  setupWorkbook();
  const colleges = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.COLLEGES);

  colleges.getRange(3, col(colleges, 'College Name', 2)).setValue('Alpha University');
  colleges.getRange(3, col(colleges, 'Admission Fit', 2)).setValue('Reach');
  colleges.getRange(4, col(colleges, 'College Name', 2)).setValue('Beta College');
  colleges.getRange(4, col(colleges, 'Admission Fit', 2)).setValue('Reach');
  colleges.getRange(5, col(colleges, 'College Name', 2)).setValue('Gamma Institute');
  colleges.getRange(5, col(colleges, 'Admission Fit', 2)).setValue('Reach');
  colleges.getRange(6, col(colleges, 'College Name', 2)).setValue('Delta State');
  colleges.getRange(6, col(colleges, 'Admission Fit', 2)).setValue('Likely');

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-04-01T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  const balanceRow = findRow(dashboard, 'Application List Balance');
  suite.assert(balanceRow > 0, 'Dashboard should include a Reach/Match/Likely balance section');
  suite.assertEqual(dashboard.getRange(balanceRow + 2, 1).getValue(), 'Reach',
    'Balance table should include Reach count');
  suite.assertEqual(dashboard.getRange(balanceRow + 2, 2).getValue(), 3,
    'Reach count should include all Reach rows');
  suite.assertEqual(dashboard.getRange(balanceRow + 3, 1).getValue(), 'Match',
    'Balance table should include Match count');
  suite.assertEqual(dashboard.getRange(balanceRow + 3, 2).getValue(), 0,
    'Match count should include zero when no matches exist');
  suite.assertEqual(dashboard.getRange(balanceRow + 4, 1).getValue(), 'Likely',
    'Balance table should include Likely count');
  suite.assertEqual(dashboard.getRange(balanceRow + 4, 2).getValue(), 1,
    'Likely count should include all Likely rows');
  suite.assert(dashboard.getRange(balanceRow + 6, 1).getValue().indexOf('Add more Match schools') !== -1,
    'Balance guardrail should nudge when the list has no Match schools');
});

suite.test('dashboard readiness banner reports overdue items and includes them in What\'s Due Next', () => {
  setupWorkbook();
  const timeline = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.APPLICATION_TIMELINE);

  timeline.getRange(2, col(timeline, 'College Name', 1)).setValue('Alpha University');
  timeline.getRange(2, col(timeline, 'Application Deadline', 1)).setValue(new Date('2026-06-25T00:00:00'));
  timeline.getRange(2, col(timeline, 'Completion Status (%)', 1)).setValue(50);

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-07-05T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  suite.assertEqual(dashboard.getRange(3, 1).getValue(), '⚠️ 1 overdue item needs attention — see What\'s Due Next below',
    'Readiness banner should call out overdue items');

  const dueRow = findRow(dashboard, "What's Due Next");
  suite.assertEqual(dashboard.getRange(dueRow + 3, 1).getValue(), 'Alpha University',
    'Overdue items should now surface in What\'s Due Next instead of disappearing');
  suite.assertEqual(dashboard.getRange(dueRow + 3, 4).getValue(), -10,
    'Overdue items should show a negative Days Left');
});

suite.test('dashboard readiness banner reports due-soon items when nothing is overdue', () => {
  setupWorkbook();
  const timeline = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.APPLICATION_TIMELINE);

  timeline.getRange(2, col(timeline, 'College Name', 1)).setValue('Alpha University');
  timeline.getRange(2, col(timeline, 'Application Deadline', 1)).setValue(new Date('2026-07-10T00:00:00'));

  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-07-05T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  suite.assertEqual(dashboard.getRange(3, 1).getValue(), '🕐 1 item due in the next 7 days',
    'Readiness banner should call out due-soon items when nothing is overdue');
});

suite.test('dashboard readiness banner reports on track when nothing is overdue or due soon', () => {
  setupWorkbook();
  CollegeTools.Dashboard.refreshDashboard({today: new Date('2026-07-05T00:00:00'), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);

  suite.assertEqual(dashboard.getRange(3, 1).getValue(), '✅ On track — nothing overdue or due in the next 7 days',
    'Readiness banner should reassure the family when there is nothing urgent');
});

suite.test('dashboard does not report finished items or past events as overdue', () => {
  setupWorkbook();
  const names = CollegeTools.Config.SHEET_NAMES;
  const past = new Date('2026-06-01T00:00:00');
  const set = (name, row, values) => {
    const sheet = mockSpreadsheet.getSheetByName(name);
    Object.keys(values).forEach((header) => sheet.getRange(row, col(sheet, header, 1)).setValue(values[header]));
  };
  set(names.FINANCIAL_AID, 2, {'College Name': 'Alpha University', 'Priority Deadline': past,
    'Aid Requirements Complete': '✅ Complete', 'CSS Deadline': past, 'CSS Profile Status': 'Not Required'});
  set(names.CAMPUS_VISIT, 2, {'College Name': 'Alpha University', 'Visit Date': past});
  set(names.STATUS_TRACKER, 2, {'College Name': 'Alpha University', 'Interview Date': past, 'Campus Visit Date': past});
  set(names.APPLICATION_TIMELINE, 2, {'College Name': 'Alpha University', 'Application Opens': past,
    'Decision Release Date': past});
  set(names.SCHOLARSHIP_TRACKER, 2, {'Scholarship Name': 'Grant', 'Deadline': past,
    'Application Started Date': past, 'Application Submitted Date': past});

  const today = new Date('2026-07-05T00:00:00');
  CollegeTools.Dashboard.refreshDashboard({today, suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(names.DASHBOARD);
  suite.assertEqual(dashboard.getRange(3, 1).getValue(), '✅ On track — nothing overdue or due in the next 7 days',
    'Finished items and past events should not count as overdue');

  set(names.FINANCIAL_AID, 2, {'Aid Requirements Complete': '⚠️ Pending'});
  CollegeTools.Dashboard.refreshDashboard({today, suppressAlert: true});
  suite.assert(dashboard.getRange(3, 1).getValue().indexOf('1 overdue item') !== -1,
    'Unfinished aid requirements should still count as overdue');
});

suite.test('old overdue items do not crowd upcoming ones out of What\'s Due Next', () => {
  setupWorkbook();
  const timeline = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.APPLICATION_TIMELINE);
  for (let i = 0; i < 20; i++) {
    timeline.getRange(2 + i, col(timeline, 'College Name', 1)).setValue('Old ' + i);
    timeline.getRange(2 + i, col(timeline, 'Application Deadline', 1)).setValue(new Date(2026, 4, 1 + i));
  }
  for (let i = 0; i < 3; i++) {
    timeline.getRange(22 + i, col(timeline, 'College Name', 1)).setValue('Next ' + i);
    timeline.getRange(22 + i, col(timeline, 'Application Deadline', 1)).setValue(new Date(2026, 6, 10 + i));
  }
  CollegeTools.Dashboard.refreshDashboard({today: new Date(2026, 6, 5), suppressAlert: true});
  const dashboard = mockSpreadsheet.getSheetByName(CollegeTools.Config.SHEET_NAMES.DASHBOARD);
  const first = findRow(dashboard, "What's Due Next") + 3;
  const listed = [];
  for (let i = 0; i < 15; i++) listed.push(dashboard.getRange(first + i, 1).getValue());
  suite.assertEqual(listed[0], 'Old 8', 'The most recent overdue items should be kept');
  suite.assertEqual(listed.slice(12).join(','), 'Next 0,Next 1,Next 2', 'Upcoming items should be listed');
});

const success = suite.summary();
process.exit(success ? 0 : 1);
