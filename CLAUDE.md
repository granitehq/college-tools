# CLAUDE.md

Shared guidance for AI agents in this repo. `AGENTS.md` is the canonical source;
keep this file aligned with it when durable project rules change.

## Project Snapshot

`college-tools` is a Google Apps Script V8 project for a Google Sheets college
research and application tracker. Source lives in `src/`, tests in `test/`,
helper scripts in `scripts/`, static website files in `website/`, and project docs
in `project-docs/`. `alumni-network/` is a separate Cloudflare Pages app (own
`package.json`, tests and build) that the main site proxies at
`/alumni-network/` only when `ALUMNI_NETWORK_ENABLED` is `true` (off by
default); see `alumni-network/README.md`.

Apps Script modules use the global namespace/IIFE pattern:

```js
var CollegeTools = CollegeTools || {};
CollegeTools.ModuleName = (function() {
  return {};
})();
```

Global Sheets menu adapters live in `src/menu.js` and delegate into namespaced
modules.

CI runs on pushes and PRs to `development` and `main`. It checks the root
package, builds and validates the website, and runs the separate Alumni Network
build and tests. Keep the Pages proxy in `functions/[[path]].js` at the repo
root. The static output directory is `website/`.

## Critical Sheet Rules

- `Colleges`: headers on row 2, data starts on row 3.
- Tracker/helper sheets: headers on row 1, data starts on row 2.
- The master template contains no sample colleges or student/profile values.
- `Region` is not part of the Colleges model; use `State`.
- New `Travel Planner` sheets are inserted immediately after
  `Scholarship Tracker`.
- Complete Setup and Repair enforce the workflow-first known-tab order in
  `CollegeTools.Config.SHEET_ORDER`; preserve custom tabs and keep generated
  `Task Templates` hidden.
- `CollegeTools.Utils.colIndex()` reads row 1 only. Do not use it for
  `Colleges`.
- Prefer `CollegeTools.Schema` helpers for new sheet-aware code.

## Critical API Rule

College Scorecard row-fill code uses flattened keys:

```js
r['school.city']
r['latest.admissions.admission_rate.overall']
```

Do not switch `src/colleges.js` to nested object access unless refactoring the
entire data path. Row fill reads up to 5 pages of 5 schools and writes the
school whose name matches the typed name, ignoring case and extra spaces, when
that name appears. The next page is read only when the page just read has a
school whose name holds every word of the typed name, so abbreviations such as
MIT stop after page 1. An exact name past that window can still be missed. When
none of those pages contains an exact name, the first school on the first page
is used. If a later page cannot be read (an API error or the execution budget
ends), the row is not written, because the first-page school would be a guess.

## Current Modules To Know

- Core: `config`, `schema`, `formulas`, `menu`, `utils`, `execution-budget`
- Data: `scorecard`, `colleges`, `lookup`
- Sheets: `trackers`, `formatting`, `scoring`, `setup`, `instructions`
- Analysis: `financial`, `admissions`, `dashboard`, `travel`
- Tasks: `task-catalog`, `task-planner`, `task-management`
- Updates: `registration`

`src/registration.js`, `scripts/registry-webapp.js`, and
`scripts/push-updates.js` support optional direct-push updates. The registry is
low-trust telemetry, not a strong security boundary.

## Task Management Rules

`task-catalog.js` holds 109 templates across 15 workstreams. `task-planner.js`
is the pure planning engine (applicability, deadline anchoring, dependencies,
reconciliation, evidence, views); `task-management.js` is the sheet layer. Keep
planning logic in the planner.

Regeneration must preserve completed tasks, notes, locked dates, locked owners,
manual selections, and hand-authored custom rows. Reliable tracker evidence may
auto-complete a task; ambiguous evidence requires manual confirmation and must
never silently overwrite a manual correction. Optional modules (Testing, CSS
Profile, Athletic Recruiting, Visits, Interviews, Portfolio/Audition) only emit
tasks when enabled in `Task Settings`.

## Preservation Rules

`fillCollegeRowCore()` performs a batched row refresh. It preserves user-owned
rating cells, formula-owned cells, and user notes while refreshing API-owned
fields. Be careful with ownership lists, default row arrays, and note-stamp
logic.

Setup, repair, formatting, dashboard, and tracker paths can touch broad ranges.
Make narrow edits and add focused regression tests for preservation-sensitive
changes.

## Commands

- `npm run test:fast` - run the Node regression harness (same as `npm test`).
- `npm run test:all` - lint, harness, website validation and Alumni Network.
- `npm run test:tasks` - focused task management/planner suite.
- `npm run check` - lint with zero warnings, then run tests.
- `npm run push` - run checks, then `npx clasp push`.
- `npm run build` - stamp website git hashes only; no compilation.
- `npm run dev` - serve `website/` locally.
- `npm run release:prepare` - checks then patch-version update.
- `npm run release:clasp` - checks, clasp push, Apps Script version.
- `npm run release:promote -- <sheet-id>` - update website template link.
- `npm run push:updates` - direct-push update utility.

Node requirement is `>=24.19.0`.

## Testing Limits

The test harness mocks Apps Script globals. It catches wiring, schema, formula,
registration, push-script, and regression issues, but it does not prove live
spreadsheet UI, rendered formulas, OAuth, or live API behavior. Meaningful
setup/repair/formula/deploy changes still need a copied-sheet smoke test.

## Branch And Release Flow

Default flow:

1. Start from latest `development`.
2. Create a feature branch off `development`.
3. Commit on the feature branch.
4. Merge the feature branch back to `development`.
5. Merge `development` to `main`.
6. Version and deploy from `main`.

Do not commit directly to `main` without an explicit user override for that
specific change. Reconcile any approved hotfix back to `development`.

## Current Docs

- Canonical backlog: `project-docs/plans/backlog.md`.
- Release/versioning: `project-docs/version-management.md`.
- Direct-push runbooks:
  - `project-docs/direct-push-registry-provisioning.md`
  - `project-docs/direct-push-release-workflow.md`
- Archived planning/review docs: `project-docs/archive/`.

## Working Rules

- Trust current source over older prose.
- Verify row conventions before lookups/formulas.
- Preserve flattened Scorecard keys.
- Preserve user data unless the requested migration is explicitly destructive.
- Keep setup/formatting/tracker/dashboard edits surgical.
- Add or update focused tests for behavior changes.
- For docs-only changes, run `git diff --check`; for code changes, run the
  relevant tests or `npm run check`.
