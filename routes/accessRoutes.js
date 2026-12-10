// Users & Access API for the admin dashboard.
// Mounted at /api/v1/access, behind userExtractor (see app.js).
const express = require('express');
const { accessModels, seedDefaultRoles } = require('../models/access');
const { PERMISSIONS, ALL_PERMISSIONS, isPermission, effectivePermissions } = require('../utils/permissions');
const { requirePermission, logActivity } = require('../middleware/access');
const cognito = require('../utils/cognito');

const router = express.Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const validPerms = (list) => Array.isArray(list) && list.every((p) => typeof p === 'string' && isPermission(p));
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

function staffView(s) {
  return {
    id: s._id.toString(),
    email: s.email,
    firstName: s.firstName,
    lastName: s.lastName,
    role: s.role ? { id: s.role._id.toString(), name: s.role.name, key: s.role.key } : null,
    overrides: { grant: s.overrides?.grant || [], deny: s.overrides?.deny || [] },
    permissions: effectivePermissions(s.role, s.overrides),
    status: s.status,
    invitedBy: s.invitedBy,
    lastSeenAt: s.lastSeenAt,
    createdAt: s.createdAt,
  };
}

/** Number of active staff who could still manage access after a change. */
async function managersRemaining(exceptId, replacement) {
  const { Staff } = accessModels();
  const all = await Staff.find({ status: 'active' }).populate('role');
  return all.filter((s) => {
    const subject = exceptId && s._id.equals(exceptId) ? replacement : s;
    return subject && subject.status === 'active' &&
      effectivePermissions(subject.role, subject.overrides).includes('users.manage');
  }).length;
}

router.use(async (req, res, next) => {
  try { await seedDefaultRoles(); next(); } catch (e) { next(e); }
});

// ── Me ──────────────────────────────────────────────────────────────────────
router.get('/me', (req, res) => {
  res.json({
    authSource: req.authSource,
    user: req.staff ? staffView(req.staff) : { email: req.user?.email, firstName: req.user?.firstName, lastName: req.user?.lastName },
    permissions: req.permissions || [],
  });
});

router.get('/permissions', requirePermission('users.view'), (req, res) => res.json(PERMISSIONS));

// ── Roles ───────────────────────────────────────────────────────────────────
router.get('/roles', requirePermission('users.view'), async (req, res) => {
  const { Role, Staff } = accessModels();
  const roles = await Role.find().sort({ system: -1, name: 1 }).lean();
  const counts = await Staff.aggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
  const byRole = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));
  res.json(roles.map((r) => ({
    id: String(r._id), key: r.key, name: r.name, description: r.description,
    permissions: r.permissions, system: r.system, members: byRole[String(r._id)] || 0,
  })));
});

router.post('/roles', requirePermission('users.manage'), async (req, res) => {
  const { Role } = accessModels();
  const name = str(req.body?.name, 60);
  const permissions = req.body?.permissions || [];
  if (!name || !validPerms(permissions)) return res.status(400).json({ error: 'A name and valid permissions are required.' });
  if (await Role.exists({ $or: [{ name }, { key: slug(name) }] })) return res.status(409).json({ error: 'A role with this name already exists.' });
  const role = await Role.create({ key: slug(name) || `role-${Date.now()}`, name, description: str(req.body?.description, 300), permissions });
  logActivity(req, 'role.created', role.name, { permissions });
  res.status(201).json({ id: String(role._id) });
});

router.patch('/roles/:id', requirePermission('users.manage'), async (req, res) => {
  const { Role, Staff } = accessModels();
  const role = await Role.findById(req.params.id).catch(() => null);
  if (!role) return res.status(404).json({ error: 'Role not found.' });

  const update = {};
  if (req.body?.name !== undefined) {
    const name = str(req.body.name, 60);
    if (!name) return res.status(400).json({ error: 'Name cannot be empty.' });
    if (await Role.exists({ name, _id: { $ne: role._id } })) return res.status(409).json({ error: 'A role with this name already exists.' });
    update.name = name;
  }
  if (req.body?.description !== undefined) update.description = str(req.body.description, 300);
  if (req.body?.permissions !== undefined) {
    if (!validPerms(req.body.permissions)) return res.status(400).json({ error: 'Invalid permissions.' });
    if (role.system) return res.status(400).json({ error: 'The Admin role always has every permission.' });
    update.permissions = req.body.permissions;
    // Removing users.manage from this role must not leave nobody who can manage access
    const members = await Staff.find({ role: role._id, status: 'active' }).populate('role');
    const preview = members.map((m) => ({ _id: m._id, status: m.status, overrides: m.overrides, role: { permissions: update.permissions } }));
    const { Staff: S } = accessModels();
    const all = await S.find({ status: 'active' }).populate('role');
    const remaining = all.filter((s) => {
      const p = preview.find((x) => x._id.equals(s._id)) || s;
      return effectivePermissions(p.role, p.overrides).includes('users.manage');
    }).length;
    if (remaining < 1) return res.status(400).json({ error: 'At least one active person must be able to manage users.' });
  }
  const before = { name: role.name, permissions: role.permissions };
  await Role.updateOne({ _id: role._id }, update);
  logActivity(req, 'role.updated', role.name, { before, after: update });
  res.json({ ok: true });
});

router.delete('/roles/:id', requirePermission('users.manage'), async (req, res) => {
  const { Role, Staff } = accessModels();
  const role = await Role.findById(req.params.id).catch(() => null);
  if (!role) return res.status(404).json({ error: 'Role not found.' });
  if (role.system) return res.status(400).json({ error: 'The Admin role cannot be deleted.' });
  const members = await Staff.countDocuments({ role: role._id });
  if (members) return res.status(400).json({ error: `Move the ${members} people with this role to another role first.` });
  await Role.deleteOne({ _id: role._id });
  logActivity(req, 'role.deleted', role.name);
  res.json({ ok: true });
});

// ── Staff ───────────────────────────────────────────────────────────────────
router.get('/staff', requirePermission('users.view'), async (req, res) => {
  const { Staff } = accessModels();
  const staff = await Staff.find().populate('role').sort({ status: 1, firstName: 1, email: 1 });
  res.json(staff.map(staffView));
});

router.post('/staff', requirePermission('users.manage'), async (req, res) => {
  const { Staff, Role } = accessModels();
  const email = str(req.body?.email, 200).toLowerCase();
  if (!EMAIL.test(email)) return res.status(400).json({ error: 'A valid email is required.' });
  const role = await Role.findById(req.body?.roleId).catch(() => null);
  if (!role) return res.status(400).json({ error: 'Choose a role.' });
  const overrides = { grant: req.body?.overrides?.grant || [], deny: req.body?.overrides?.deny || [] };
  if (!validPerms(overrides.grant) || !validPerms(overrides.deny)) return res.status(400).json({ error: 'Invalid permission overrides.' });
  if (await Staff.exists({ email })) return res.status(409).json({ error: 'This person already has access.' });
  if (!cognito.isConfigured()) return res.status(503).json({ error: 'Sign-in service is not configured yet.' });

  let sub;
  try {
    sub = await cognito.inviteUser(email);
  } catch (err) {
    if (err.name === 'UsernameExistsException') return res.status(409).json({ error: 'This email already has a sign-in account. Ask an administrator to link it.' });
    console.error('Cognito invite failed:', err.name, err.message);
    if (err.name === 'AccessDeniedException' || err.name === 'CredentialsProviderError') {
      return res.status(503).json({ error: 'The server is not yet allowed to manage sign-in accounts (App Runner instance role).' });
    }
    return res.status(502).json({ error: 'Could not send the invitation. Please try again.' });
  }

  const staff = await Staff.create({
    cognitoSub: sub, email,
    firstName: str(req.body?.firstName), lastName: str(req.body?.lastName),
    role: role._id, overrides, status: 'active',
    invitedBy: req.staff?.email || req.user?.email || null,
  });
  logActivity(req, 'user.invited', email, { role: role.name, overrides });
  res.status(201).json(staffView(await staff.populate('role')));
});

router.patch('/staff/:id', requirePermission('users.manage'), async (req, res) => {
  const { Staff, Role } = accessModels();
  const staff = await Staff.findById(req.params.id).populate('role').catch(() => null);
  if (!staff) return res.status(404).json({ error: 'Person not found.' });

  const next = { status: staff.status, role: staff.role, overrides: { grant: staff.overrides.grant, deny: staff.overrides.deny } };
  const update = {};
  if (req.body?.firstName !== undefined) update.firstName = str(req.body.firstName);
  if (req.body?.lastName !== undefined) update.lastName = str(req.body.lastName);
  if (req.body?.roleId !== undefined) {
    const role = await Role.findById(req.body.roleId).catch(() => null);
    if (!role) return res.status(400).json({ error: 'Role not found.' });
    update.role = role._id; next.role = role;
  }
  if (req.body?.overrides !== undefined) {
    const o = { grant: req.body.overrides.grant || [], deny: req.body.overrides.deny || [] };
    if (!validPerms(o.grant) || !validPerms(o.deny)) return res.status(400).json({ error: 'Invalid permission overrides.' });
    update.overrides = o; next.overrides = o;
  }
  if (req.body?.status !== undefined) {
    if (!['active', 'disabled'].includes(req.body.status)) return res.status(400).json({ error: 'Invalid status.' });
    update.status = req.body.status; next.status = req.body.status;
  }

  const isSelf = req.staff && staff._id.equals(req.staff._id);
  if (isSelf && next.status === 'disabled') return res.status(400).json({ error: "You can't disable your own account." });
  if (await managersRemaining(staff._id, next) < 1) {
    return res.status(400).json({ error: 'At least one active person must be able to manage users.' });
  }

  if (update.status && update.status !== staff.status && staff.cognitoSub && cognito.isConfigured()) {
    try {
      if (update.status === 'disabled') await cognito.disableUser(staff.cognitoSub);
      else await cognito.enableUser(staff.cognitoSub);
    } catch (err) {
      console.error('Cognito status change failed:', err.name, err.message);
      return res.status(502).json({ error: 'Could not update the sign-in account. Please try again.' });
    }
  }

  await Staff.updateOne({ _id: staff._id }, update);
  logActivity(req, update.status === 'disabled' ? 'user.disabled' : update.status === 'active' && staff.status === 'disabled' ? 'user.enabled' : 'user.updated',
    staff.email, { changes: Object.keys(update), role: next.role?.name, overrides: update.overrides });
  const fresh = await Staff.findById(staff._id).populate('role');
  res.json(staffView(fresh));
});

// ── Activity ────────────────────────────────────────────────────────────────
router.get('/activity', requirePermission('users.view'), async (req, res) => {
  const { Activity } = accessModels();
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const query = {};
  if (req.query.before) query.at = { $lt: new Date(req.query.before) };
  const items = await Activity.find(query).sort({ at: -1 }).limit(limit).lean();
  res.json(items.map((a) => ({ id: String(a._id), actorEmail: a.actorEmail, action: a.action, target: a.target, details: a.details, status: a.status, at: a.at })));
});

module.exports = router;
