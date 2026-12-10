// Staff access: who can use the admin dashboard, with which role, and an
// activity log of what they changed. Identity (password + MFA) lives in
// Amazon Cognito; this database decides what each person may do.
const mongoose = require('mongoose');
const { DEFAULT_ROLES } = require('../utils/permissions');

const roleSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  name: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
  description: { type: String, default: '', maxlength: 300 },
  permissions: { type: [String], default: [] },
  system: { type: Boolean, default: false },
}, { timestamps: true });

const staffSchema = new mongoose.Schema({
  cognitoSub: { type: String, unique: true, sparse: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  firstName: { type: String, default: '', trim: true, maxlength: 80 },
  lastName: { type: String, default: '', trim: true, maxlength: 80 },
  role: { type: mongoose.Schema.Types.ObjectId, ref: 'AccessRole', required: true },
  overrides: {
    grant: { type: [String], default: [] },
    deny: { type: [String], default: [] },
  },
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  invitedBy: { type: String, default: null },
  lastSeenAt: { type: Date, default: null },
}, { timestamps: true });

const activitySchema = new mongoose.Schema({
  actorEmail: { type: String, required: true },
  action: { type: String, required: true, maxlength: 120 },
  target: { type: String, default: '', maxlength: 200 },
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
  status: { type: Number, default: null },
  at: { type: Date, default: Date.now, index: true },
});

let models = null;

/** Register the access models on a connection (call once at startup). */
function initAccessModels(connection) {
  if (models) return models;
  models = {
    Role: connection.model('AccessRole', roleSchema, 'roles'),
    Staff: connection.model('Staff', staffSchema, 'staff'),
    Activity: connection.model('ActivityLog', activitySchema, 'activitylogs'),
  };
  return models;
}

function accessModels() {
  if (!models) throw new Error('Access models not initialised');
  return models;
}

/** Create any missing default roles. Never changes roles that already exist. */
async function seedDefaultRoles() {
  const { Role } = accessModels();
  for (const r of DEFAULT_ROLES) {
    await Role.updateOne({ key: r.key }, { $setOnInsert: r }, { upsert: true });
  }
}

module.exports = { initAccessModels, accessModels, seedDefaultRoles };
