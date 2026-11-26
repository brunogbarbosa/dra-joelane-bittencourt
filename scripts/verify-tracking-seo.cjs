const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const ts = require('typescript');
const { NextRequest } = require('next/server');

// Transpile in memory; real Meta requests are replaced with a controlled mock.
function load(file, overrides = {}) {
  const exports = {};
  const sandbox = {
    exports, module: { exports }, URL, AbortSignal,
    process: { env: {} }, console: { error() {} },
    require: (name) => name.startsWith('@/')
      ? load(`${name.slice(2)}.ts`).exports : require(name),
    ...overrides,
  };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, sandbox, { filename: file });
  return sandbox;
}

async function checkTracking() {
  const canonical = `${load('data/site.ts').exports.site.seo.url}/`;
  const robots = load('app/robots.ts').exports.default();
  assert.equal(robots.rules.allow, '/');
  assert.equal(robots.rules.userAgent, '*');
  assert.deepEqual(Array.from(robots.rules.disallow), ['/api/', '/api/meta/events/']);
  assert.equal(robots.sitemap, `${canonical}sitemap.xml`);
  const sitemap = load('app/sitemap.ts').exports.default();
  assert.equal(sitemap.length, 1);
  assert.equal(sitemap[0].url, canonical);

  const page = load('components/meta-pixel.tsx').exports.MetaPixel();
  const calls = [];
  const browser = {
    crypto: { randomUUID }, URLSearchParams, Date,
    location: { search: '?fbclid=test_ad_123&private=never-forward-this' },
    document: {
      createElement: () => ({}),
      getElementsByTagName: () => [{ parentNode: { insertBefore: (script) => {
        assert.equal(script.src, 'https://connect.facebook.net/en_US/fbevents.js');
      } } }],
    },
    fetch: (url, options) => { calls.push({ url, ...options }); return Promise.resolve(); },
  };
  browser.window = browser;
  vm.runInNewContext(page.props.children[0].props.children, browser);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/meta/events/');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].keepalive, true);
  const event = JSON.parse(calls[0].body);
  assert.equal(browser.fbq.queue[2][1], 'PageView');
  assert.equal(browser.fbq.queue[2][3].eventID, event.eventId);
  assert.equal(browser.fbq.queue[1][1], '1308660791288601');
  assert.ok(page.props.children[1].props.children.props.src.includes('id=1308660791288601&ev=PageView&noscript=1'));
  assert.ok(!calls[0].body.includes('never-forward-this'));

  const sent = [];
  const server = load('app/api/meta/events/route.ts', {
    process: { env: { META_CONVERSIONS_API_TOKEN: 'mock-private-token' } },
    fetch: async (url, options) => {
      sent.push({ url, ...options });
      return Response.json({ events_received: 1 });
    },
  });
  assert.equal(typeof server.exports.POST, 'function');
  assert.equal(server.exports.GET, undefined);
  assert.equal(server.exports.HEAD, undefined);
  function request(body = event, headers = {}) {
    return new NextRequest('https://example.com/api/meta/events/', {
      method: 'POST',
      headers: { origin: 'https://example.com', host: 'example.com',
        'content-type': 'application/json', 'user-agent': 'Test browser',
        'x-forwarded-for': '203.0.113.7, 10.0.0.1',
        cookie: '_fbp=fb.1.1790000000000.123; _fbc=fb.1.1790000000000.cookie_ad', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }
  const post = server.exports.POST;
  assert.equal((await post(request())).status, 200);
  const payload = JSON.parse(sent[0].body);
  assert.equal(sent[0].url, 'https://graph.facebook.com/v26.0/1308660791288601/events');
  assert.equal(sent[0].headers.Authorization, 'Bearer mock-private-token');
  assert.equal(sent[0].cache, 'no-store');
  assert.equal(payload.data[0].event_id, event.eventId);
  assert.equal(payload.data[0].event_name, 'PageView');
  assert.equal(payload.data[0].event_source_url, canonical);
  assert.equal(payload.data[0].action_source, 'website');
  assert.ok(Math.abs(payload.data[0].event_time - Date.now() / 1000) < 5);
  assert.equal(payload.data[0].user_data.client_user_agent, 'Test browser');
  assert.equal(payload.data[0].user_data.client_ip_address, '203.0.113.7');
  assert.equal(payload.data[0].user_data.fbp, 'fb.1.1790000000000.123');
  assert.equal(payload.data[0].user_data.fbc, event.fbc);
  for (const [req, status] of [
    [request(event, { origin: 'https://offsite.example' }), 403],
    [request(event, { origin: '' }), 403],
    [request(event, { 'content-type': 'text/plain' }), 403],
    [request({ eventId: 'invalid' }), 400],
    [request('null'), 400], [request('[]'), 400], [request('{'), 400],
    [request('x'.repeat(2049)), 413], [request(event, { 'user-agent': '' }), 400],
  ]) assert.equal((await post(req)).status, status);
  assert.equal(sent.length, 1, 'Rejected requests must never reach Meta');
  server.process.env.META_TEST_EVENT_CODE = 'TEST_MOCK';
  await post(request({ eventId: event.eventId }));
  const testPayload = JSON.parse(sent[1].body);
  assert.equal(testPayload.test_event_code, 'TEST_MOCK');
  assert.equal(testPayload.data[0].user_data.fbc, 'fb.1.1790000000000.cookie_ad');
  delete server.process.env.META_CONVERSIONS_API_TOKEN;
  assert.equal((await post(request())).status, 503);
  server.process.env.META_CONVERSIONS_API_TOKEN = 'mock-private-token';
  server.fetch = async () => Response.json({ error: { code: 190 } }, { status: 400 });
  assert.equal((await post(request())).status, 502);
  server.fetch = async () => { throw new Error('mock-private-token'); };
  const failed = await post(request());
  assert.equal(failed.status, 502);
  assert.ok(!(await failed.text()).includes('mock-private-token'));
  console.log('PASS: robots, sitemap, Pixel, noscript, CAPI parameters, shared event ID, attribution, origin/body validation, test mode, missing token and safe failures. No real Meta events sent.');
}

async function checkHttp() {
  const origin = 'http://127.0.0.1:43121';
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(origin)).status === 200) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(ready, 'Production server must start');
  const homeResponse = await fetch(origin);
  assert.equal(homeResponse.status, 200);
  const html = await homeResponse.text();
  const canonical = 'https://drajoelanebittencourt.com.br/';
  assert.ok(html.includes(`rel="canonical" href="${canonical}"`));
  assert.ok(!/<(?:a|link|form)\b[^>]*(?:href|action)="[^"]*\/api\//i.test(html));
  assert.ok(!/<meta[^>]*name="robots"[^>]*content="[^"]*noindex/i.test(html));
  const robots = await fetch(`${origin}/robots.txt`);
  assert.equal(robots.status, 200);
  const rules = await robots.text();
  assert.match(rules, /^Allow: \/$/m);
  assert.match(rules, /^Disallow: \/api\/$/m);
  assert.match(rules, /^Disallow: \/api\/meta\/events\/$/m);
  assert.match(rules, /^Sitemap: https:\/\/drajoelanebittencourt\.com\.br\/sitemap\.xml$/m);
  const sitemap = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  assert.deepEqual(Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]), [canonical]);
  const endpoint = `${origin}/api/meta/events/`;
  for (const method of ['GET', 'HEAD', 'PUT']) assert.equal((await fetch(endpoint, { method })).status, 405);
  const options = await fetch(endpoint, { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.match(options.headers.get('allow'), /POST/);
  const withoutSlash = await fetch(endpoint.slice(0, -1), { redirect: 'manual' });
  assert.equal(withoutSlash.status, 308);
  assert.equal(withoutSlash.headers.get('location'), '/api/meta/events/');
  for (const [requestOrigin, body, status] of [
    ['https://offsite.example', '{}', 403],
    [origin, '{"eventId":"invalid"}', 400],
    [origin, JSON.stringify({ eventId: randomUUID() }), 503],
  ]) {
    const response = await fetch(endpoint, { method: 'POST', headers: {
      origin: requestOrigin, 'content-type': 'application/json', 'user-agent': 'CI test',
    }, body });
    assert.equal(response.status, status);
  }
  const assets = new Set(Array.from(html.matchAll(/<(?:link|script)\b[^>]*(?:href|src)="([^" ]+)"/g), m => m[1])
    .filter(url => url.startsWith('/_next/static/')));
  assets.add('/images/joelane-retrato-ensaio.webp');
  assert.ok(assets.size > 2);
  for (const path of assets) assert.equal((await fetch(`${origin}${path}`)).status, 200, path);
  console.log(`PASS: production HTML/canonical, robots, sitemap, GET/HEAD/PUT 405, OPTIONS 204, slash 308, POST security, ${assets.size} render assets. No real Meta events sent.`);
}
(process.argv.includes('--http') ? checkHttp() : checkTracking()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
