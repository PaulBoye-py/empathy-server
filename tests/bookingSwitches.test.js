// Booking switches: pause all bookings / international / Nigerian.
// Real route + real permission check; settings stored in memory. Run: npm test
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const SRV = path.resolve(__dirname, '..');
const srvRequire = Module.createRequire(path.join(SRV, 'app.js'));
const r = (p) => require.resolve(path.join(SRV, p));
function stub(p, exports) { const m = new Module(r(p)); m.exports = exports; m.loaded = true; m.filename = r(p); require.cache[r(p)] = m; }

const express = srvRequire('express');

// ── In-memory AppSettings ────────────────────────────────────────────────────
let rows = [];
let failReads = false;
const FakeAppSettings = {
  find: async () => { if (failReads) throw new Error('db down'); return rows.map((x) => ({ ...x })); },
  findOneAndUpdate: async ({ key }, update, opts) => {
    let row = rows.find((x) => x.key === key);
    if (!row) { assert.ok(opts.upsert, 'must upsert'); row = { key }; rows.push(row); }
    Object.assign(row, update);
    return { ...row, toJSON() { return { ...row }; } };
  },
};
stub('models/appSettings.js', () => FakeAppSettings);
// Route-level extractor: the real one is tested elsewhere; here it just passes through.
stub('middleware/middleware.js', () => ({ userExtractor: (req, res, next) => next() }));

const { requirePermission } = require(path.join(SRV, 'middleware/access.js'));
const appSettingsRoute = require(path.join(SRV, 'routes/appSettingsRoute.js'));
const { bookingAllowed, switchesFromSettings } = require(path.join(SRV, 'utils/bookingSwitches.js'));

// ── App wired like app.js ────────────────────────────────────────────────────
// x-user header = signed in; x-perms = their permissions.
const app = express();
app.use(express.json());
const fakeUser = (req, res, next) => {
  if (!req.get('x-user')) return res.status(401).json({ error: 'token missing' });
  req.user = { email: req.get('x-user') };
  req.permissions = (req.get('x-perms') || '').split(',').filter(Boolean);
  next();
};
const allow = (perm) => [fakeUser, requirePermission(perm)];
app.put('/api/v1/config/settings/:key', allow('settings.edit'));
app.put('/api/v1/config/bookings/:scope', allow('settings.edit'));
app.use('/api/v1/config', appSettingsRoute({}, {}));

let server, base;
test.before(() => { server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
beforeEach(() => { rows = []; failReads = false; });

const ADMIN = { 'x-user': 'admin@es.test', 'x-perms': 'settings.edit,bookings.view' };
async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  let json = null; try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json, headers: res.headers };
}
const getBookings = async () => (await call('GET', '/api/v1/config/bookings')).json.bookings;
const value = (key) => rows.find((x) => x.key === key)?.value;

// ── Defaults ─────────────────────────────────────────────────────────────────
test('with nothing saved, everything is open', async () => {
  const res = await call('GET', '/api/v1/config/bookings');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.bookings, { all: true, nigerian: true, international: true, nigerianClientsCanBook: true, internationalClientsCanBook: true });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('GET /settings fills in all three switches, so the website always sees them', async () => {
  rows = [{ key: 'nigerian_bookings_enabled', value: false }];
  const { json } = await call('GET', '/api/v1/config/settings');
  assert.deepEqual(json.settings, { nigerian_bookings_enabled: false, bookings_enabled: true, international_bookings_enabled: true });
});

test('only boolean false counts as off (bad stored values stay open)', () => {
  for (const v of [true, null, undefined, 0, '', 'false', 'off', {}]) {
    assert.equal(switchesFromSettings({ bookings_enabled: v }).all, true, `value ${JSON.stringify(v)}`);
  }
  assert.equal(switchesFromSettings({ bookings_enabled: false }).all, false);
});

test('read failure returns 500 (the website then falls back to open)', async () => {
  failReads = true;
  assert.equal((await call('GET', '/api/v1/config/bookings')).status, 500);
  assert.equal((await call('GET', '/api/v1/config/settings')).status, 500);
});

// ── Pause all ────────────────────────────────────────────────────────────────
test('pausing all bookings closes local and international', async () => {
  const res = await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  assert.equal(res.status, 200);
  assert.equal(res.json.enabled, false);
  assert.equal(value('bookings_enabled'), false);
  const b = await getBookings();
  assert.equal(b.all, false);
  assert.equal(b.nigerianClientsCanBook, false);
  assert.equal(b.internationalClientsCanBook, false);
  // the other switches keep their own values
  assert.equal(b.nigerian, true); assert.equal(b.international, true);
});

test('resuming all bookings opens them again', async () => {
  await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  const res = await call('PUT', '/api/v1/config/bookings/all', { enabled: true }, ADMIN);
  assert.equal(res.status, 200);
  const b = await getBookings();
  assert.equal(b.nigerianClientsCanBook, true); assert.equal(b.internationalClientsCanBook, true);
});

test('who changed it is recorded', async () => {
  await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  const row = rows.find((x) => x.key === 'bookings_enabled');
  assert.equal(row.updatedBy, 'admin@es.test');
  assert.match(row.description, /no one can book/);
});

test('repeating the same change is harmless', async () => {
  await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  assert.equal(rows.filter((x) => x.key === 'bookings_enabled').length, 1);
  assert.equal(value('bookings_enabled'), false);
});

// ── International ────────────────────────────────────────────────────────────
test('pausing international leaves Nigerian clients able to book', async () => {
  const res = await call('PUT', '/api/v1/config/bookings/international', { enabled: false }, ADMIN);
  assert.equal(res.status, 200);
  assert.equal(value('international_bookings_enabled'), false);
  const b = await getBookings();
  assert.equal(b.internationalClientsCanBook, false);
  assert.equal(b.nigerianClientsCanBook, true);
  assert.equal(b.all, true);
});

test('pausing Nigeria leaves international clients able to book', async () => {
  await call('PUT', '/api/v1/config/bookings/nigerian', { enabled: false }, ADMIN);
  const b = await getBookings();
  assert.equal(b.nigerianClientsCanBook, false);
  assert.equal(b.internationalClientsCanBook, true);
});

test('pause all wins over the individual switches, and they survive it', async () => {
  await call('PUT', '/api/v1/config/bookings/international', { enabled: false }, ADMIN);
  await call('PUT', '/api/v1/config/bookings/all', { enabled: false }, ADMIN);
  await call('PUT', '/api/v1/config/bookings/all', { enabled: true }, ADMIN);
  const b = await getBookings();
  assert.equal(b.nigerianClientsCanBook, true);
  assert.equal(b.internationalClientsCanBook, false, 'international stays paused after resuming all');
});

// ── Who can book (shared rule) ───────────────────────────────────────────────
test('bookingAllowed covers every combination', () => {
  for (const all of [true, false]) for (const nigerian of [true, false]) for (const international of [true, false]) {
    const s = { all, nigerian, international };
    const ng = bookingAllowed(s, { isNigerian: true });
    const intl = bookingAllowed(s, { isNigerian: false });
    assert.equal(ng.allowed, all && nigerian, JSON.stringify(s));
    assert.equal(intl.allowed, all && international, JSON.stringify(s));
    if (!all) { assert.equal(ng.reason, 'all'); assert.equal(intl.reason, 'all'); }
    else {
      assert.equal(ng.reason, nigerian ? null : 'nigerian');
      assert.equal(intl.reason, international ? null : 'international');
    }
  }
});

// ── Permissions ──────────────────────────────────────────────────────────────
test('not signed in: refused, nothing saved', async () => {
  for (const scope of ['all', 'international', 'nigerian']) {
    const res = await call('PUT', `/api/v1/config/bookings/${scope}`, { enabled: false });
    assert.equal(res.status, 401);
  }
  assert.equal(rows.length, 0);
});

test('signed in without settings.edit: refused, nothing saved', async () => {
  const viewer = { 'x-user': 'viewer@es.test', 'x-perms': 'bookings.view,payments.view' };
  for (const scope of ['all', 'international', 'nigerian']) {
    const res = await call('PUT', `/api/v1/config/bookings/${scope}`, { enabled: false }, viewer);
    assert.equal(res.status, 403);
  }
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', { value: false }, viewer)).status, 403);
  assert.equal(rows.length, 0);
});

test('reading the switches needs no sign-in', async () => {
  assert.equal((await call('GET', '/api/v1/config/bookings')).status, 200);
});

test('the real app.js guards both write routes with settings.edit', () => {
  const src = fs.readFileSync(path.join(SRV, 'app.js'), 'utf8');
  assert.match(src, /app\.put\('\/api\/v1\/config\/bookings\/:scope', allow\('settings\.edit'\)\)/);
  assert.match(src, /app\.put\('\/api\/v1\/config\/settings\/:key', allow\('settings\.edit'\)\)/);
  // guards are registered before the router is mounted
  assert.ok(src.indexOf("config/bookings/:scope', allow") < src.indexOf("app.use('/api/v1/config'"));
});

// ── Bad input ────────────────────────────────────────────────────────────────
test('enabled must be a real boolean', async () => {
  for (const body of [{}, { enabled: 'false' }, { enabled: 0 }, { enabled: 1 }, { enabled: null }, { enabled: 'off' }, { value: false }, []]) {
    const res = await call('PUT', '/api/v1/config/bookings/all', body, ADMIN);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(rows.length, 0);
});

test('unknown or tricky scopes are refused', async () => {
  for (const scope of ['everything', 'ALL', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    const res = await call('PUT', `/api/v1/config/bookings/${scope}`, { enabled: false }, ADMIN);
    assert.equal(res.status, 404, scope);
  }
  assert.equal(rows.length, 0);
});

test('malformed JSON body does not save anything', async () => {
  const res = await call('PUT', '/api/v1/config/bookings/all', '{"enabled": fal', ADMIN);
  assert.ok(res.status >= 400 && res.status < 500);
  assert.equal(rows.length, 0);
});

// ── Generic settings route (used by the current admin page) ─────────────────
test('existing admin call for the Nigeria switch still works', async () => {
  const res = await call('PUT', '/api/v1/config/settings/nigerian_bookings_enabled', { value: false }, ADMIN);
  assert.equal(res.status, 200);
  assert.equal(value('nigerian_bookings_enabled'), false);
  assert.equal((await getBookings()).nigerianClientsCanBook, false);
});

test('generic route can set the new switches too', async () => {
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', { value: false }, ADMIN)).status, 200);
  assert.equal((await call('PUT', '/api/v1/config/settings/international_bookings_enabled', { value: false }, ADMIN)).status, 200);
  const b = await getBookings();
  assert.equal(b.all, false); assert.equal(b.international, false);
});

test('generic route refuses unknown keys and non-boolean values', async () => {
  assert.equal((await call('PUT', '/api/v1/config/settings/random_key', { value: true }, ADMIN)).status, 404);
  assert.equal((await call('PUT', '/api/v1/config/settings/__proto__', { value: true }, ADMIN)).status, 404);
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', { value: 'false' }, ADMIN)).status, 400);
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', { value: { $set: 1 } }, ADMIN)).status, 400);
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', {}, ADMIN)).status, 400);
  assert.equal((await call('PUT', '/api/v1/config/settings/bookings_enabled', { value: false, description: { x: 1 } }, ADMIN)).status, 400);
  assert.equal(rows.length, 0);
});
