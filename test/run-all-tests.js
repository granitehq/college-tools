/**
 * Runs the maintained test suites in a fixed order.
 */

const path = require('path');
const {spawnSync} = require('child_process');

const tests = [
  'regression-tests.js',
  'template-integrity-tests.js',
  'workbook-repair-tests.js',
  'setup-registry-tests.js',
  'sheet-order-tests.js',
  'task-management-tests.js',
  'college-identity-tests.js',
  'perf-batching-tests.js',
  'tracker-column-migration-tests.js',
  'config-schema-tests.js',
  'schema-metadata-tests.js',
  'formulas-tests.js',
  'execution-budget-tests.js',
  'financial-profile-tests.js',
  'travel-tests.js',
  'scoring-tests.js',
  'instructions-tests.js',
  'college-scorecard-fields-tests.js',
  'scorecard-batch-tests.js',
  'scorecard-row-fill-tests.js',
  'dashboard-decision-tests.js',
  'formatting-schema-integration-tests.js',
  'menu-wiring-tests.js',
  'validation-coverage-tests.js',
  'update-template-link-tests.js',
  'website-proxy-tests.js',
  'push-updates-tests.js',
  'registration-tests.js',
  'syntax-tests.js',
];

let hasFailure = false;

tests.forEach((testFile) => {
  console.log(`\n=== ${testFile} ===`);
  const result = spawnSync(process.execPath, [path.join(__dirname, testFile)], {
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    hasFailure = true;
  }
});

process.exit(hasFailure ? 1 : 0);
