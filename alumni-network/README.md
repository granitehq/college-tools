# Alumni Network Quality

**Status: off.** This is an unfinished pilot with 10 schools. The main site returns
404 for `/alumni-network` unless `ALUMNI_NETWORK_ENABLED` is `true`. The research
and source checks in `CLOUDFLARE_SPEC.md` should be finished before enabling it.

A static page that ranks college alumni networks 1–100, with every figure linked
to a dated source. It is its own Cloudflare Pages project, served (when enabled) at
<https://college-tools.granite-hq.com/alumni-network/> through a reverse proxy
in the main site's Pages Function (`functions/[[path]].js`).

`CLOUDFLARE_SPEC.md` is the build spec. `reference/alumni-network-mvp.html` is
the original single-file MVP; the tests use it to prove scoring parity.

## Layout

```text
alumni-network/
  public/                     Pages output directory
    index.html                markup only
    styles.css
    scoring.js                the MVP scoring module, byte for byte (UMD: browser + Node)
    app.js                    loading, personal layer, rendering, import/export
    data/schools.json         canonical dataset (schema_version 1)
    _headers                  CSP and other security headers
  data/
    rankings/                 ranking CSVs you add (see its README) + aliases.json
    school-list.json          output of build-list
    batches/batch-NN.json     raw research output, 10 schools per file
  schema/schools.schema.json  JSON Schema (dataset, plus $defs/batch)
  scripts/                    validate.mjs, merge.mjs, build-list.mjs, lib.mjs
  tests/                      node:test suites
  reference/                  MVP kept for parity tests (not deployed)
```

## Commands

Run from `alumni-network/` (Node 22 or later):

| Command | What it does |
| --- | --- |
| `npm install` | installs `ajv` (the only dependency) |
| `npm test` | scoring parity with the MVP, stale/undated/not-ranked rules, schema errors, merge, build-list |
| `npm run validate` | checks `public/data/schools.json`; pass file paths to check batches |
| `npm run merge` | merges `data/batches/*.json` into the dataset by `id` (`-- --dry-run` to preview) |
| `npm run build-list` | builds `data/school-list.json` from the ranking CSVs (`-- --cutoff 100`) |
| `npm run build` | tests, then validation; any failure stops the deploy |
| `npm run dev` | `wrangler pages dev public`, which applies `_headers` |

From the repo root, `npm run dev` also serves the app at
<http://localhost:8080/alumni-network/>, mirroring the production proxy.

## How the page works

- On load it fetches `data/schools.json`. The URL is relative so the same files
  work at the pages.dev root and under `/alumni-network/`.
- Imports and weight or list changes are saved in `localStorage` as a personal
  layer on top of the published data. Only differences are stored, so schools
  you didn't import still pick up new published data. The page then says
  "showing your saved changes" and offers Reset.
- The URL hash (`#list=100&w=20.20.20.20.20&sort=giving`) carries the list
  setting, weights and sort, never data. "Copy share link" copies it.
- All data is rendered with `textContent`; links are kept only if `https:`.
- Export writes the dataset as shown (published plus your layer, with your
  weights). Importing a full export restores the weights and list cutoff, even
  over a shared link. School-only batches keep the current view. Files from a
  different scoring method must use compatible scales and thresholds.

## Research pipeline

1. Add `data/rankings/usnews-2027.csv` and `forbes-2027.csv` (see
   `data/rankings/README.md`), then `npm run build-list`. Schools within the
   cutoff on either list that aren't researched yet are assigned `batch-NN`.
2. For each batch, run the batch research prompt in `CLOUDFLARE_SPEC.md` and
   save the output as `data/batches/batch-NN.json`.
3. `npm run validate -- data/batches/batch-NN.json`, then `npm run merge`,
   `npm run validate`, review the diff and commit. `batch-01.json` holds the
   10 pilot schools.

Scoring lives in `public/scoring.js` and is identical to the MVP. A test fails if
it changes, so any change to the math is deliberate.

## Deploy

This project and the main website are two Pages projects connected to the same
repository. The main site proxies `/alumni-network/*` to this project's
`*.pages.dev` hostname.

### 1. Create the alumni-network Pages project (Git integration)

Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
**Connect to Git** → `granitehq/college-tools`, then:

| Setting | Value |
| --- | --- |
| Project name | `alumni-network` (assigned `alumni-network-4mt.pages.dev`) |
| Production branch | `main` |
| Framework preset | None |
| Root directory (advanced) | `alumni-network` |
| Build command | `npm run build` |
| Build output directory | `public` |
| Build watch paths → Include | `alumni-network/*` |

Set `NODE_VERSION=24` for preview and production to match CI. If the name
`alumni-network` is taken on pages.dev, Cloudflare adds a suffix; note the
hostname it gives you for step 2.

### 2. Point the main site at it

The `/alumni-network` proxy is in `functions/[[path]].js`. To turn it on, set
`ALUMNI_NETWORK_ENABLED` to `true` in the main project's **Settings → Variables
and secrets** for Production, then redeploy it. The proxy defaults to
`https://alumni-network-4mt.pages.dev`. If step 1 gave a different hostname, set
`ALUMNI_NETWORK_ORIGIN` (for example `https://alumni-network-abc.pages.dev`) in
the main project's **Settings → Variables and secrets** for Production, then
redeploy it.

Optional: add `alumni-network/*` to the main project's **Exclude** build watch
paths so data-only commits don't rebuild the main site.

### 3. Check

- <https://alumni-network-4mt.pages.dev/>: the app directly
- <https://college-tools.granite-hq.com/alumni-network/>: the app through the proxy
- `/alumni-network` (no slash) should 301 to `/alumni-network/`

### Direct upload instead of Git

```bash
npx wrangler pages project create alumni-network --production-branch main
npm run build && npx wrangler pages deploy public --project-name alumni-network --branch main
```

Pick one approach: a Direct Upload project can't be switched to Git integration
later.

### Restricting access

To limit it to family, create a Cloudflare Access application for
`college-tools.granite-hq.com/alumni-network` with an email allow-list. Don't
put Access on the pages.dev hostname alone: the proxy's server-side fetch would
receive the Access login page. That means `alumni-network-4mt.pages.dev` itself
stays reachable directly; closing it too would need the proxy to send an Access
service token, which it doesn't do yet. Check Access's current free-plan seat
limit before relying on it.
