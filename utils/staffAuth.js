// Turn a verified Cognito sign-in into a staff member with permissions.
const { accessModels, seedDefaultRoles } = require('../models/access');
const { effectivePermissions } = require('./permissions');
const cognito = require('./cognito');

const SEEN_UPDATE_MS = 10 * 60 * 1000;

async function findStaffBySub(sub) {
  const { Staff } = accessModels();
  return Staff.findOne({ cognitoSub: sub }).populate('role');
}

/**
 * First sign-in of the bootstrap admin (BOOTSTRAP_ADMIN_EMAIL): create their
 * Admin staff record, but only while no Admin exists yet. Everyone else must
 * be invited from the dashboard.
 */
async function bootstrapAdmin(sub) {
  const bootstrapEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase();
  if (!bootstrapEmail) return null;

  const { Staff, Role } = accessModels();
  await seedDefaultRoles();
  const adminRole = await Role.findOne({ key: 'admin' });
  if (await Staff.exists({ role: adminRole._id, status: 'active' })) return null;

  const { email, verified } = await cognito.getUserEmail(sub);
  if (!verified || (email || '').toLowerCase() !== bootstrapEmail) return null;

  await Staff.updateOne(
    { email: bootstrapEmail },
    { $set: { cognitoSub: sub, role: adminRole._id, status: 'active' }, $setOnInsert: { invitedBy: 'bootstrap' } },
    { upsert: true }
  );
  return findStaffBySub(sub);
}

/** Returns { staff, permissions } or { error, status }. */
async function resolveStaff(claims) {
  let staff = await findStaffBySub(claims.sub);
  if (!staff) staff = await bootstrapAdmin(claims.sub);
  if (!staff) return { status: 403, error: 'This account has not been given dashboard access.' };
  if (staff.status !== 'active') return { status: 403, error: 'This account has been disabled.' };

  if (!staff.lastSeenAt || Date.now() - staff.lastSeenAt.getTime() > SEEN_UPDATE_MS) {
    accessModels().Staff.updateOne({ _id: staff._id }, { lastSeenAt: new Date() }).catch(() => {});
  }
  return { staff, permissions: effectivePermissions(staff.role, staff.overrides) };
}

module.exports = { resolveStaff };
