# Alumni Network Quality: Cloudflare Pages build spec

Hand this file and `alumni-network.html` (the working MVP) to Claude Code, or any developer, with the prompt below.

## Prompt

> Build the project described in CLOUDFLARE_SPEC.md as a static Cloudflare Pages site. Start from the attached MVP `alumni-network.html`: keep its scoring, look and behavior, and split it into the files listed under "Repository layout". Do not change the scoring math without telling me. Add the schema, validation, merge script and tests. Check current Cloudflare Pages and Wrangler docs before writing deploy steps, since commands change. When done, give me the deploy steps and the URL.

## Goal

A shareable web page that ranks college alumni networks 1–100, with every figure traceable to a dated source. One canonical dataset lives in the repository; anyone can still import and export JSON in their browser for their own what-ifs.

## Non-goals

- No accounts, database or server code. The site is static.
- No scraping at runtime. Research happens offline and lands as JSON in the repository.

## Repository layout

```
alumni-network/
  public/                    # Cloudflare Pages output directory
    index.html               # markup only
    styles.css
    scoring.js               # unchanged module from the MVP (UMD; works in browser and Node)
    app.js                   # rendering, import/export, weights, list setting
    data/schools.json        # canonical dataset (schema_version 1)
    _headers                 # security headers (see below)
  data/
    school-list.json         # merged U.S. News + Forbes list with both ranks
    batches/batch-01.json    # raw research output, one file per batch of 10
  schema/schools.schema.json # JSON Schema for the dataset
  scripts/
    validate.mjs             # validates public/data/schools.json against the schema and scoring.validate()
    merge.mjs                # merges data/batches/*.json into public/data/schools.json by id
    build-list.mjs           # builds data/school-list.json from the two ranking lists
  tests/scoring.test.mjs     # node:test unit tests
  package.json               # scripts: test, validate, merge, build
  README.md
```

`npm run build` runs tests and validation and fails the deploy on any error. Cloudflare Pages settings: build command `npm run build`, output directory `public`.

## Data model (schema_version 1)

Top level: `schema_version`, `title`, `updated_at`, `method`, `schools[]`.

`method` travels with the data so an exported file reproduces the same scores:
- `data_window_start_year` (2016): figures older than this are shown but not scored.
- `min_current_quant_metrics` (2): a school needs current size, clubs or giving figures for at least this many, or it is listed as "Not ranked" with the reason.
- `list_cutoff` (50): show schools ranked within this many places on either list; 0 shows all.
- `weights`: points for size, clubs, giving, career, engagement (default 20 each).
- `scales`: `size_min` 25,000, `size_max` 800,000, `clubs_per_1k_full` 2.0, `giving_full_pct` 50.

Each school stores facts, never scores:
- `id` (stable slug, merge key), `name`, `short_name`, `control` (public/private), `kind`.
- `rankings`: `usnews_2027`, `forbes_2027` (null when not on that list).
- `metrics.living_alumni | clubs | giving_rate_pct`: `value` (number or null), `year` (number or null), `year_label`, `source`, `url`, optional `covers` (who the giving rate counts) and `status_override` ("stale" when the age is known to be old but undated).
- `ratings.career | engagement`: `value` 0–5, `max` 5, `evidence` (plain text).
- `stories[]`: `text`, `source`, `url` (concrete examples of alumni helping each other or the alumni office supporting them).
- `confidence` (high/medium/low), `researched_at`, `researched_by`.

## Scoring (keep identical to the MVP `scoring.js`)

- Size: log scale between `size_min` and `size_max`.
- Clubs: clubs per 1,000 living alumni, square root, capped at `clubs_per_1k_full`.
- Giving: percent, capped at `giving_full_pct`.
- Career and engagement: rating / 5.
- A metric is scored only if it has a value and a year at or after the window start; no year counts but is flagged; older or overridden-stale figures are not scored.
- Score = points earned / points possible from scored parts × 100.
- Unranked schools stay in the list with their reasons and a provisional score.

## Front end

- Same features as the MVP: list setting (top 50 / top 100 / all), weight sliders, cards with evidence and sources, Import (merge by id), Export, Copy, Paste, Reset.
- On load, fetch `/data/schools.json`. Browser edits (imports, weights) are saved in localStorage as a personal layer; the page shows "showing your saved changes" with a one-click Reset to the published data.
- Add: search by name, sort by any part, and a shareable link that encodes list setting and weights in the URL hash (not the data).
- Render all data with textContent; allow only https links.

## Security headers (`public/_headers`)

```
/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
```

This requires moving the MVP's inline script and style into files.

## Deploy

1. Push the repository to GitHub.
2. In Cloudflare, create a Pages project connected to the repository with the build settings above; every push to main redeploys.
3. Alternative without Git: `npx wrangler pages deploy public --project-name alumni-network` (confirm the current syntax).
4. Optional privacy: put the site behind Cloudflare Access with an allow-list of family emails. Check current free-plan limits.

## Research pipeline (cheaper model, batches of 10)

1. `build-list.mjs`: take U.S. News 2027 National Universities and Forbes 2027 America's Top Colleges, keep every school in the top 50 of either list (union, not intersection), and record both ranks. Keep pilot schools outside the cutoff as reference schools.
2. For each batch, run the "Batch research prompt" below on a lighter model and save the output to `data/batches/batch-NN.json`.
3. `npm run merge && npm run validate`, review the diff, commit, deploy.
4. Re-rate the 10 pilot schools with the rubric anchors below so all ratings match.

### Batch research prompt

> Research the alumni networks of these schools: [list of 10 names with ids]. Return only JSON matching schema_version 1 (shape below), one object per school, in a top-level `{"schema_version": 1, "schools": [...]}`.
>
> Rules:
> - Prefer the school's own alumni association, giving and fact pages. Use outside sources only when the school publishes nothing, and name them.
> - Every figure needs `value`, `year` (the year the figure describes, not the page date, when stated), `year_label`, `source` and `url`. If no figure can be found, set `value` to null and say so in `source`. Never estimate or carry a figure from memory.
> - Prefer figures from 2016 or later; if only older figures exist, record the latest one with its year.
> - `giving_rate_pct` is the share of alumni who gave in one year. Say in `covers` whom it counts (all alumni, undergraduate alumni, or donors including friends).
> - `clubs` counts regional clubs or chapters, not affinity groups.
> - Career help rating (0–5): 0 nothing found; 1 career center only; 2 an alumni networking or mentoring platform; 3 platform plus a structured program (mentoring, externships, shadowing); 4 structured programs with published participation, or career services for graduates; 5 both, with strong documented participation or stories.
> - Engagement rating (0–5): 0 nothing found; 1 occasional events; 2 active clubs and reunions; 3 published volunteer, reunion or lifetime-giving figures, or strong traditions; 4 plus outside recognition (for example LinkedIn's strongest alumni networks list); 5 exceptional documented participation. Subtract 1 for documented strain between alumni and the alumni office.
> - Each rating's `evidence` is one to three plain sentences naming what you found.
> - Add up to two `stories` of alumni helping each other or students, each with a URL.
> - Set `confidence` to low if two or more figures are missing or older than 2016.

## Acceptance criteria

- `npm run build` passes; tests cover scoring of the 10 pilot schools (same scores as the MVP), stale and undated handling, the not-ranked rule, merge by id, and validation errors.
- The deployed page matches the MVP on a 390px phone and a desktop browser with no console errors.
- Exported JSON re-imports with no changes.
- Every displayed figure links to its source.
