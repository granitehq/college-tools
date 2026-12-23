/**
 * Tests for the /alumni-network reverse proxy in functions/[[path]].js.
 * The alumni app is a separate Cloudflare Pages project; the main site's Pages
 * Function forwards /alumni-network/* to it and keeps redirects in the prefix.
 */

const path = require('path');
const {pathToFileURL} = require('url');
const {TestSuite} = require('./support');

const FUNCTION_FILE = path.join(__dirname, '..', 'functions', '[[path]].js');
const BASE = 'https://college-tools.granite-hq.com';

function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({url, init});
    return respond(url, init);
  };
  return {calls, impl};
}

async function main() {
  const fn = await import(pathToFileURL(FUNCTION_FILE).href);
  const suite = new TestSuite();
  const r = {};

  // Asset request forwards path and query to the default origin, without cookies.
  const asset = fakeFetch(() => new Response('{}', {status: 200, headers: {'content-type': 'application/json'}}));
  r.asset = await fn.proxyAlumniNetwork(
    new Request(BASE + '/alumni-network/data/schools.json?v=2', {headers: {cookie: 'secret=1', accept: 'application/json'}}),
    {}, asset.impl,
  );

  // A double-slash path must not replace the upstream host
  const dbl = fakeFetch(() => new Response('x', {status: 200}));
  await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network//evil.example/x?q=1'), {}, dbl.impl);
  await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/\\evil.example/x'), {}, dbl.impl);

  // Env override and root path
  const root = fakeFetch(() => new Response('<html>', {status: 200}));
  await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/'), {ALUMNI_NETWORK_ORIGIN: 'https://alumni-network-abc.pages.dev'}, root.impl);

  // Upstream redirect stays inside the prefix
  const redir = fakeFetch(() => new Response(null, {status: 308, headers: {location: '/'}}));
  r.redirect = await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/index.html'), {}, redir.impl);

  // Redirect to another host is left alone
  const offsite = fakeFetch(() => new Response(null, {status: 302, headers: {location: 'https://example.com/x'}}));
  r.offsite = await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/go'), {}, offsite.impl);

  // Upstream headers (the alumni app's CSP) pass through
  const csp = fakeFetch(() => new Response('x', {status: 200, headers: {'content-security-policy': "default-src 'self'"}}));
  r.csp = await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/'), {}, csp.impl);

  // Non-GET is refused without calling upstream
  const post = fakeFetch(() => new Response('should not be called'));
  r.post = await fn.proxyAlumniNetwork(new Request(BASE + '/alumni-network/', {method: 'POST', body: 'x'}), {}, post.impl);

  // onRequest: the app is off unless explicitly enabled, and never calls upstream
  const realFetch = globalThis.fetch;
  const live = fakeFetch(() => new Response('upstream'));
  globalThis.fetch = live.impl;
  r.off = [];
  for (const env of [{}, {ALUMNI_NETWORK_ENABLED: 'false'}, {ALUMNI_NETWORK_ORIGIN: 'https://alumni-network-abc.pages.dev'}]) {
    for (const p of ['/alumni-network', '/alumni-network/', '/alumni-network/data/schools.json']) {
      r.off.push(await fn.onRequest({request: new Request(BASE + p), env, next: async () => new Response('next')}));
    }
  }
  const callsWhileOff = live.calls.length;
  r.on = await fn.onRequest({request: new Request(BASE + '/alumni-network/'), env: {ALUMNI_NETWORK_ENABLED: 'true'}, next: async () => new Response('next')});
  globalThis.fetch = realFetch;

  // onRequest: bare prefix redirects to the trailing-slash form; other paths are untouched
  r.bare = await fn.onRequest({request: new Request(BASE + '/alumni-network?list=0'), env: {ALUMNI_NETWORK_ENABLED: 'true'}, next: async () => new Response('next')});
  r.lookalike = await fn.onRequest({request: new Request(BASE + '/alumni-networking'), env: {}, next: async () => new Response('next')});
  r.features = await fn.onRequest({
    request: new Request(BASE + '/features'),
    env: {ASSETS: {fetch: async (req) => new Response('asset:' + new URL(req.url).pathname)}},
    next: async () => new Response('next'),
  });

  suite.test('the alumni app returns 404 unless ALUMNI_NETWORK_ENABLED is true', () => {
    r.off.forEach((response) => suite.assertEqual(response.status, 404, 'status while off'));
    suite.assertEqual(callsWhileOff, 0, 'upstream not called while off');
    suite.assertEqual(r.on.status, 200, 'status while on');
    suite.assertEqual(live.calls.length, 1, 'upstream called while on');
  });

  suite.test('forwards path and query to the default alumni origin', () => {
    suite.assertEqual(asset.calls[0].url, 'https://alumni-network-4mt.pages.dev/data/schools.json?v=2', 'upstream URL');
    suite.assertEqual(r.asset.status, 200, 'status');
    suite.assertEqual(asset.calls[0].init.redirect, 'manual', 'redirects are not followed');
  });

  suite.test('a double-slash path cannot redirect the proxy to another host', () => {
    dbl.calls.forEach((call) => {
      suite.assertEqual(new URL(call.url).origin, 'https://alumni-network-4mt.pages.dev', `origin for ${call.url}`);
    });
    suite.assertEqual(dbl.calls[0].url, 'https://alumni-network-4mt.pages.dev//evil.example/x?q=1', 'path is kept as a path');
  });

  suite.test('forwards safe headers only, never cookies', () => {
    const headers = asset.calls[0].init.headers;
    suite.assertEqual(headers.get('accept'), 'application/json', 'accept forwarded');
    suite.assertEqual(headers.get('cookie'), null, 'cookie dropped');
  });

  suite.test('ALUMNI_NETWORK_ORIGIN overrides the default origin', () => {
    suite.assertEqual(root.calls[0].url, 'https://alumni-network-abc.pages.dev/', 'upstream URL');
  });

  suite.test('upstream redirects are rewritten into the /alumni-network prefix', () => {
    suite.assertEqual(r.redirect.status, 308, 'status');
    suite.assertEqual(r.redirect.headers.get('location'), '/alumni-network/', 'location');
    suite.assertEqual(r.offsite.headers.get('location'), 'https://example.com/x', 'off-site location untouched');
  });

  suite.test("the alumni app's own security headers pass through", () => {
    suite.assertEqual(r.csp.headers.get('content-security-policy'), "default-src 'self'", 'CSP');
  });

  suite.test('only GET and HEAD are proxied', () => {
    suite.assertEqual(r.post.status, 405, 'status');
    suite.assertEqual(post.calls.length, 0, 'upstream not called');
  });

  suite.test('bare /alumni-network redirects to /alumni-network/ keeping the query', () => {
    suite.assertEqual(r.bare.status, 301, 'status');
    suite.assertEqual(r.bare.headers.get('location'), BASE + '/alumni-network/?list=0', 'location');
  });

  const lookalikeText = await r.lookalike.text();
  const featuresText = await r.features.text();
  // Cloudflare Pages serves clean HTML URLs natively, so the Function must not
  // rewrite /features to /features.html (that rewrite caused a redirect loop).
  suite.test('lookalike paths and clean URLs fall through to Pages', () => {
    suite.assertEqual(lookalikeText, 'next', '/alumni-networking falls through');
    suite.assertEqual(featuresText, 'next', '/features is left to Pages');
  });

  process.exit(suite.summary() ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
