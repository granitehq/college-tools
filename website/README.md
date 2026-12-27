# College Tools Website

This directory contains the static public website for College Tools, deployed on Cloudflare Pages at `college-tools.granite-hq.com`. It explains the Google Sheets application, links to the copyable template, documents setup, and hosts the privacy and terms pages.

## Quick Start

Run these commands from the repository root:

```bash
npm run build
npm run dev
node website/validate-website.mjs
```

Then visit http://localhost:8080.

`npm run build` stamps the current git hash into website footer text. `npm run dev` serves the site through `scripts/dev-server.js`. Cloudflare Pages and the local dev server both serve HTML files at clean URLs like `/features`. The Pages Function handles legacy redirects.

## Structure

```text
website/
├── index.html              # Landing page
├── getting-started.html    # Setup instructions
├── features.html           # Feature gallery
├── privacy.html            # Privacy policy
├── terms.html              # Terms of service
├── _headers                # Cloudflare Pages response headers
├── _redirects              # Legacy redirects
├── validate-website.mjs    # Dependency-free static validation
└── assets/
    ├── css/style.css       # Main stylesheet
    ├── favicon/            # Manifest and browser icons
    └── images/             # Logo and feature screenshots
```

## Design System

- Colors: Google Material inspired palette
- Typography: Inter font family loaded from Google Fonts
- CSS: Vanilla CSS with Grid/Flexbox
- Responsive: Mobile-first layout
- Analytics: Cloudflare Web Analytics beacon

## Alumni Network App

The app is off: `/alumni-network` returns 404 unless `ALUMNI_NETWORK_ENABLED` is
`true` on this Pages project. When enabled:

`/alumni-network/*` is served by a separate Cloudflare Pages project built from
`alumni-network/` in this repo. The Pages Function reverse-proxies those paths
to `https://alumni-network-4mt.pages.dev` (override with the `ALUMNI_NETWORK_ORIGIN`
environment variable), rewrites upstream redirects to stay under the prefix, and
redirects the bare `/alumni-network` to `/alumni-network/`. Responses keep the
alumni app's own `_headers`, because this site's `_headers` never apply to Function
responses. `scripts/dev-server.js` serves `alumni-network/public/` at the same
path locally. Tests: `test/website-proxy-tests.js`.

## URL Model

Canonical public URLs are clean URLs:

- `/`
- `/getting-started`
- `/features`
- `/privacy`
- `/terms`

Add new `.html` files to `website/` and link to their clean URLs. Cloudflare Pages serves the matching file automatically. The local preview derives its clean URLs from the HTML files in the same directory.

## Validation

Run the website-specific validation before deploying:

```bash
node website/validate-website.mjs
```

The validation checks third-party-compatible headers, manifest icon references, clean internal URLs, safe new-tab links, supported structured data, and stale maintenance notes.

## Deployment

Keep `functions/[[path]].js` at the repository root so Pages discovers the proxy. Cloudflare Pages should serve `website/` as the project output directory. Keep `_headers`, `_redirects`, `manifest.json`, `robots.txt`, and `sitemap.xml` in this folder because they are deployment inputs.
