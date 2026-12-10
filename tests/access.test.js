// Tests for Cognito sign-in, roles, permissions and Users & Access.
// Real RS256 tokens checked by the real aws-jwt-verify library; the database
// is a small in-memory stand-in for the few Mongoose calls this code uses.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const SRV = path.resolve(__dirname, '..');
const srvRequire = Module.createRequire(path.join(SRV, 'app.js'));
const r = (p) => require.resolve(path.join(SRV, p));
function stub(p, exports) { const m = new Module(r(p)); m.exports = exports; m.loaded = true; m.filename = r(p); require.cache[r(p)] = m; }

const mongoose = srvRequire('mongoose');
const express = srvRequire('express');
const jwt = srvRequire('jsonwebtoken');
const { ObjectId } = mongoose.Types;

// ── Env ──────────────────────────────────────────────────────────────────────
const POOL = 'us-east-1_TestPool1';
const CLIENT = 'testclientid123';
process.env.COGNITO_USER_POOL_ID = POOL;
process.env.COGNITO_CLIENT_ID = CLIENT;
process.env.BOOTSTRAP_ADMIN_EMAIL = 'Boss@Example.com';
process.env.JWT_SECRET = 'legacy-secret';
const ISS = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;

// ── Tiny in-memory store ─────────────────────────────────────────────────────
const eq = (a, b) => String(a) === String(b);
function matches(doc, q = {}) {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return v.some((sub) => matches(doc, sub));
    const val = doc[k];
    if (v && typeof v === 'object' && !(v instanceof ObjectId) && !(v instanceof Date)) {
      if ('$ne' in v) return !eq(val, v.$ne);
      if ('$lt' in v) return val < v.$lt;
      if ('$in' in v) return v.$in.some((x) => eq(val, x));
    }
    return eq(val, v);
  });
}
class Query {
  constructor(run) { this.run = run; this.pop = false; this.sortFn = null; this.lim = null; }
  populate() { this.pop = true; return this; }
  sort() { return this; }
  select() { return this; }
  limit(n) { this.lim = n; return this; }
  lean() { return this; }
  async exec() { let out = this.run(this.pop); if (Array.isArray(out) && this.lim) out = out.slice(0, this.lim); return out; }
  then(a, b) { return this.exec().then(a, b); }
  catch(b) { return this.exec().catch(b); }
}
function makeModel(name, defaults, populateRole) {
  const rows = [];
  const wrap = (row, pop) => {
    if (!row) return null;
    const d = { ...row, overrides: row.overrides ? { grant: [...row.overrides.grant], deny: [...row.overrides.deny] } : undefined };
    if (pop && populateRole) d.role = populateRole(row.role);
    d.populate = async () => wrap(rows.find((x) => eq(x._id, row._id)), true);
    return d;
  };
  const apply = (row, u) => {
    const set = u.$set || (u.$setOnInsert ? {} : u);
    for (const [k, v] of Object.entries(set)) if (!k.startsWith('$')) row[k] = v;
  };
  const M = {
    rows,
    find: (q) => new Query((pop) => rows.filter((x) => matches(x, q)).map((x) => wrap(x, pop))),
    findOne: (q) => new Query((pop) => wrap(rows.find((x) => matches(x, q)), pop)),
    findById: (id) => new Query((pop) => { if (!ObjectId.isValid(String(id))) throw new Error('CastError'); return wrap(rows.find((x) => eq(x._id, id)), pop); }),
    exists: async (q) => (rows.some((x) => matches(x, q)) ? { _id: 1 } : null),
    countDocuments: async (q) => rows.filter((x) => matches(x, q)).length,
    create: async (d) => { const row = { _id: new ObjectId(), ...defaults(), ...d, createdAt: new Date() }; rows.push(row); return wrap(row); },
    updateOne: (q, u, opts = {}) => new Query(() => {
      let row = rows.find((x) => matches(x, q));
      if (!row && opts.upsert) { row = { _id: new ObjectId(), ...defaults(), ...q, ...(u.$setOnInsert || {}) }; rows.push(row); }
      if (row) apply(row, u);
      return { acknowledged: true };
    }),
    deleteOne: async (q) => { const i = rows.findIndex((x) => matches(x, q)); if (i >= 0) rows.splice(i, 1); },
    aggregate: async () => {
      const counts = {};
      for (const x of rows) counts[String(x.role)] = (counts[String(x.role)] || 0) + 1;
      return Object.entries(counts).map(([id, n]) => ({ _id: id, n }));
    },
  };
  return M;
}
const Role = makeModel('Role', () => ({ description: '', permissions: [], system: false }));
const Staff = makeModel('Staff', () => ({ firstName: '', lastName: '', overrides: { grant: [], deny: [] }, status: 'active', lastSeenAt: null }),
  (roleId) => Role.rows.find((x) => eq(x._id, roleId)) || null);
const Activity = makeModel('Activity', () => ({ at: new Date(), details: {}, target: '' }));
const { DEFAULT_ROLES } = require(path.join(SRV, 'utils/permissions.js'));
stub('models/access.js', {
  initAccessModels: () => {},
  accessModels: () => ({ Role, Staff, Activity }),
  seedDefaultRoles: async () => { for (const d of DEFAULT_ROLES) await Role.updateOne({ key: d.key }, { $setOnInsert: d }, { upsert: true }); },
});

// ── Cognito: real token verification, fake admin API ────────────────────────
const cognito = require(path.join(SRV, 'utils/cognito.js'));
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-kid-1';
cognito.getVerifier().cacheJwks({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] });
const cognitoUsers = {}; // sub -> { email, enabled }
const calls = [];
cognito.getUserEmail = async (sub) => ({ email: cognitoUsers[sub]?.email, verified: true });
cognito.inviteUser = async (email) => { const sub = crypto.randomUUID(); cognitoUsers[sub] = { email, enabled: true }; calls.push(['invite', email]); return sub; };
cognito.disableUser = async (sub) => { cognitoUsers[sub].enabled = false; calls.push(['disable', sub]); };
cognito.enableUser = async (sub) => { cognitoUsers[sub].enabled = true; calls.push(['enable', sub]); };

const token = (sub, o = {}) => jwt.sign(
  { sub, iss: o.iss || ISS, client_id: o.client || CLIENT, token_use: o.use || 'access', username: sub, scope: 'aws.cognito.signin.user.admin' },
  o.key || privateKey, { algorithm: 'RS256', keyid: KID, expiresIn: o.exp ?? 3600 });

// ── Legacy user model on a dummy connection ──────────────────────────────────
const legacyUsers = {};
stub('models/User.js', () => ({ findById: async (id) => legacyUsers[id] || null }));

// ── App wired like app.js ────────────────────────────────────────────────────
const middleware = require(path.join(SRV, 'middleware/middleware.js'));
const { requirePermission } = require(path.join(SRV, 'middleware/access.js'));
const accessRoutes = require(path.join(SRV, 'routes/accessRoutes.js'));
const { tokenExtractor, userExtractor } = middleware({});
const allow = (p) => [userExtractor, requirePermission(p)];
const app = express();
app.use(express.json());
app.use(tokenExtractor);
app.get('/api/v1/booking/bookings', allow('bookings.view'), (q, s) => s.json({ ok: true }));
app.get('/api/v1/payment/listPayment', allow('payments.view'), (q, s) => s.json({ ok: true }));
app.delete('/api/v1/professionals/mongo/therapists/:id', allow('therapists.delete'), (q, s) => s.json({ ok: true }));
app.use('/api/v1/access', userExtractor, accessRoutes);

let base, server;
const call = async (method, url, tok, body) => {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
};
test.before(async () => { server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const BOSS = 'sub-boss-0001'; cognitoUsers[BOSS] = { email: 'boss@example.com', enabled: true };
const STRANGER = 'sub-stranger'; cognitoUsers[STRANGER] = { email: 'stranger@example.com', enabled: true };
let cmSub, cmId, adminId, cmRoleId, opsRoleId, adminRoleId;

// ── Sign-in ──────────────────────────────────────────────────────────────────
test('no token / forged / expired / wrong client / ID-token are all refused', async () => {
  assert.equal((await call('GET', '/api/v1/booking/bookings')).status, 401);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  assert.equal((await call('GET', '/api/v1/access/me', token(BOSS, { key: other }))).status, 401, 'forged signature');
  assert.equal((await call('GET', '/api/v1/access/me', token(BOSS, { exp: -10 }))).status, 401, 'expired');
  assert.equal((await call('GET', '/api/v1/access/me', token(BOSS, { client: 'someoneelse' }))).status, 401, 'wrong app client');
  assert.equal((await call('GET', '/api/v1/access/me', token(BOSS, { use: 'id' }))).status, 401, 'ID token instead of access token');
  assert.equal(Staff.rows.length, 0);
});

test('bootstrap: the BOOTSTRAP_ADMIN_EMAIL user becomes Admin on first sign-in', async () => {
  const me = await call('GET', '/api/v1/access/me', token(BOSS));
  assert.equal(me.status, 200);
  assert.equal(me.body.authSource, 'cognito');
  assert.equal(me.body.user.role.name, 'Admin');
  assert.ok(me.body.permissions.includes('users.manage') && me.body.permissions.length === 16);
  adminId = me.body.user.id;
  const roles = (await call('GET', '/api/v1/access/roles', token(BOSS))).body;
  assert.deepEqual(roles.map((x) => x.name).sort(), ['Admin', 'Client Manager', 'Operations']);
  adminRoleId = roles.find((x) => x.key === 'admin').id;
  cmRoleId = roles.find((x) => x.key === 'client-manager').id;
  opsRoleId = roles.find((x) => x.key === 'operations').id;
});

test('a Cognito user without an invite gets no access (bootstrap only works once)', async () => {
  const res = await call('GET', '/api/v1/booking/bookings', token(STRANGER));
  assert.equal(res.status, 403);
  cognitoUsers['sub-boss-2'] = { email: 'boss@example.com', enabled: true };
  assert.equal((await call('GET', '/api/v1/access/me', token('sub-boss-2'))).status, 403, 'second account with bootstrap email is not auto-admin');
});

// ── Invites & roles ──────────────────────────────────────────────────────────
test('admin invites a Client Manager; they get exactly that role’s access', async () => {
  const inv = await call('POST', '/api/v1/access/staff', token(BOSS), { email: 'Ada@Example.com', firstName: 'Ada', lastName: 'Obi', roleId: cmRoleId });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.deepEqual(calls.at(-1), ['invite', 'ada@example.com']);
  cmId = inv.body.id;
  cmSub = Object.keys(cognitoUsers).find((s) => cognitoUsers[s].email === 'ada@example.com');
  const t = token(cmSub);
  assert.equal((await call('GET', '/api/v1/booking/bookings', t)).status, 200);
  assert.equal((await call('GET', '/api/v1/payment/listPayment', t)).status, 403);
  assert.equal((await call('DELETE', '/api/v1/professionals/mongo/therapists/x', t)).status, 403);
  assert.equal((await call('GET', '/api/v1/access/staff', t)).status, 403, 'cannot see Users & Access');
  assert.equal((await call('POST', '/api/v1/access/staff', t, { email: 'x@y.com', roleId: adminRoleId })).status, 403, 'cannot invite');
  assert.equal((await call('POST', '/api/v1/access/staff', token(BOSS), { email: 'ada@example.com', roleId: cmRoleId })).status, 409, 'duplicate invite');
  assert.equal((await call('POST', '/api/v1/access/staff', token(BOSS), { email: 'not-an-email', roleId: cmRoleId })).status, 400);
});

test('per-person overrides: grant and deny individual permissions', async () => {
  const p = await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { overrides: { grant: ['payments.view'], deny: ['bookings.view'] } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const t = token(cmSub);
  assert.equal((await call('GET', '/api/v1/payment/listPayment', t)).status, 200, 'granted');
  assert.equal((await call('GET', '/api/v1/booking/bookings', t)).status, 403, 'denied');
  assert.equal((await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { overrides: { grant: ['drop.database'] } })).status, 400, 'unknown permission refused');
  await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { overrides: { grant: [], deny: [] } });
});

test('editing a role changes access for everyone with it, immediately', async () => {
  const before = (await call('GET', '/api/v1/payment/listPayment', token(cmSub))).status;
  const role = (await call('GET', '/api/v1/access/roles', token(BOSS))).body.find((x) => x.id === cmRoleId);
  assert.equal((await call('PATCH', `/api/v1/access/roles/${cmRoleId}`, token(BOSS), { permissions: [...role.permissions, 'payments.view'] })).status, 200);
  assert.equal(before, 403);
  assert.equal((await call('GET', '/api/v1/payment/listPayment', token(cmSub))).status, 200);
});

test('roles: create, rename, delete rules; Admin role is protected', async () => {
  const c = await call('POST', '/api/v1/access/roles', token(BOSS), { name: 'Intern (view only)', permissions: ['bookings.view'] });
  assert.equal(c.status, 201);
  assert.equal((await call('POST', '/api/v1/access/roles', token(BOSS), { name: 'Intern (view only)', permissions: [] })).status, 409);
  assert.equal((await call('POST', '/api/v1/access/roles', token(BOSS), { name: 'Bad', permissions: ['nope'] })).status, 400);
  assert.equal((await call('PATCH', `/api/v1/access/roles/${c.body.id}`, token(BOSS), { name: 'Intern' })).status, 200);
  assert.equal((await call('PATCH', `/api/v1/access/roles/${adminRoleId}`, token(BOSS), { permissions: ['bookings.view'] })).status, 400, 'Admin keeps all permissions');
  assert.equal((await call('DELETE', `/api/v1/access/roles/${adminRoleId}`, token(BOSS))).status, 400, 'Admin cannot be deleted');
  assert.equal((await call('DELETE', `/api/v1/access/roles/${cmRoleId}`, token(BOSS))).status, 400, 'role in use cannot be deleted');
  assert.equal((await call('DELETE', `/api/v1/access/roles/${c.body.id}`, token(BOSS))).status, 200);
});

// ── Safeguards ───────────────────────────────────────────────────────────────
test('safeguards: cannot disable yourself or leave nobody able to manage users', async () => {
  assert.equal((await call('PATCH', `/api/v1/access/staff/${adminId}`, token(BOSS), { status: 'disabled' })).status, 400);
  assert.equal((await call('PATCH', `/api/v1/access/staff/${adminId}`, token(BOSS), { roleId: opsRoleId })).status, 400, 'last manager cannot demote self');
  assert.equal((await call('PATCH', `/api/v1/access/staff/${adminId}`, token(BOSS), { overrides: { deny: ['users.manage'] } })).status, 400);
  // With a second manager, the first can be demoted
  await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { roleId: adminRoleId });
  assert.equal((await call('PATCH', `/api/v1/access/staff/${adminId}`, token(BOSS), { roleId: opsRoleId })).status, 200);
  assert.equal((await call('PATCH', `/api/v1/access/staff/${adminId}`, token(cmSub), { roleId: adminRoleId })).status, 200, 'restore');
  await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { roleId: cmRoleId });
});

test('disabling a person ends their access at once and disables their sign-in', async () => {
  const d = await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { status: 'disabled' });
  assert.equal(d.status, 200);
  assert.deepEqual(calls.at(-1), ['disable', cmSub]);
  assert.equal((await call('GET', '/api/v1/booking/bookings', token(cmSub))).status, 403, 'still-valid token refused');
  assert.equal((await call('PATCH', `/api/v1/access/staff/${cmId}`, token(BOSS), { status: 'active' })).status, 200);
  assert.deepEqual(calls.at(-1), ['enable', cmSub]);
});

test('activity log records who changed what', async () => {
  const log = (await call('GET', '/api/v1/access/activity', token(BOSS))).body;
  const actions = log.map((a) => a.action);
  for (const a of ['user.invited', 'user.updated', 'user.disabled', 'user.enabled', 'role.created', 'role.updated', 'role.deleted']) {
    assert.ok(actions.includes(a), `missing ${a}`);
  }
  assert.ok(log.every((a) => a.actorEmail === 'boss@example.com' || a.actorEmail === 'ada@example.com'));
});

// ── Old login during the switch-over ────────────────────────────────────────
test('old login keeps full access until LEGACY_LOGIN_ENABLED=false', async () => {
  const id = new ObjectId().toString();
  legacyUsers[id] = { id, email: 'old@example.com' };
  const legacy = jwt.sign({ id }, 'legacy-secret', { expiresIn: '1h' });
  assert.equal((await call('GET', '/api/v1/payment/listPayment', legacy)).status, 200);
  assert.equal((await call('GET', '/api/v1/access/me', legacy)).body.authSource, 'legacy');
  process.env.LEGACY_LOGIN_ENABLED = 'false';
  assert.equal((await call('GET', '/api/v1/payment/listPayment', legacy)).status, 401);
  assert.equal((await call('GET', '/api/v1/payment/listPayment', token(BOSS))).status, 200, 'Cognito unaffected');
  delete process.env.LEGACY_LOGIN_ENABLED;
});

test('settings pasted with spaces/quotes still work; health check reports config', async () => {
  const cog = require(path.join(SRV, 'utils/cognito.js'));
  process.env.COGNITO_CLIENT_ID = `  "${CLIENT}" `;
  process.env.COGNITO_USER_POOL_ID = `'${POOL}'`;
  assert.equal(cog.looksLikeCognitoToken(token(BOSS)), true);
  const s = cog.configSummary();
  assert.deepEqual([s.configured, s.userPoolId, s.clientId], [true, POOL, CLIENT]);
  process.env.COGNITO_CLIENT_ID = CLIENT; process.env.COGNITO_USER_POOL_ID = POOL;
});

test('Cognito token with server Cognito settings missing: refused (not mistaken for old login)', async () => {
  delete process.env.COGNITO_CLIENT_ID;
  const res = await call('GET', '/api/v1/access/me', token(BOSS));
  assert.equal(res.status, 401);
  process.env.COGNITO_CLIENT_ID = CLIENT;
});
