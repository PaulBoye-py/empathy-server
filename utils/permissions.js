// Permission catalogue and default roles for the admin dashboard.
// Roles and per-person overrides are stored in the database and editable from
// the dashboard (Users & Access); these defaults only seed an empty database.

const PERMISSIONS = [
  { key: 'bookings.view',     area: 'Bookings',       label: 'View bookings' },
  { key: 'bookings.create',   area: 'Bookings',       label: 'Add bookings' },
  { key: 'bookings.edit',     area: 'Bookings',       label: 'Edit bookings & sessions' },
  { key: 'bookings.delete',   area: 'Bookings',       label: 'Delete bookings' },
  { key: 'payments.view',     area: 'Payments',       label: 'View payments & revenue' },
  { key: 'therapists.view',   area: 'Therapists',     label: 'View therapists' },
  { key: 'therapists.edit',   area: 'Therapists',     label: 'Add & edit therapists' },
  { key: 'therapists.delete', area: 'Therapists',     label: 'Delete therapists' },
  { key: 'promos.view',       area: 'Promo codes',    label: 'View promo codes' },
  { key: 'promos.edit',       area: 'Promo codes',    label: 'Add & edit promo codes' },
  { key: 'promos.delete',     area: 'Promo codes',    label: 'Delete promo codes' },
  { key: 'settings.view',     area: 'Settings',       label: 'View site settings' },
  { key: 'settings.edit',     area: 'Settings',       label: 'Change site settings' },
  { key: 'reports.view',      area: 'Reports',        label: 'View reports & exports' },
  { key: 'users.view',        area: 'Users & access', label: 'View users, roles & activity' },
  { key: 'users.manage',      area: 'Users & access', label: 'Invite, edit & remove users; edit roles' },
];

const ALL_PERMISSIONS = PERMISSIONS.map((p) => p.key);
const isPermission = (key) => ALL_PERMISSIONS.includes(key);

const DEFAULT_ROLES = [
  {
    key: 'admin',
    name: 'Admin',
    description: 'Full access, including users and roles.',
    system: true, // cannot be deleted or lose users.manage
    permissions: ALL_PERMISSIONS,
  },
  {
    key: 'client-manager',
    name: 'Client Manager',
    description: 'Manages client bookings and sessions.',
    system: false,
    permissions: ['bookings.view', 'bookings.create', 'bookings.edit', 'therapists.view'],
  },
  {
    key: 'operations',
    name: 'Operations',
    description: 'Payments, therapists, promo codes, settings and reports.',
    system: false,
    permissions: [
      'bookings.view', 'payments.view',
      'therapists.view', 'therapists.edit', 'therapists.delete',
      'promos.view', 'promos.edit', 'promos.delete',
      'settings.view', 'settings.edit', 'reports.view',
    ],
  },
];

/** Role permissions, plus per-person grants, minus per-person denials. */
function effectivePermissions(role, overrides = {}) {
  const set = new Set(role ? role.permissions : []);
  for (const p of overrides.grant || []) if (isPermission(p)) set.add(p);
  for (const p of overrides.deny || []) set.delete(p);
  return [...set].filter(isPermission).sort();
}

module.exports = { PERMISSIONS, ALL_PERMISSIONS, DEFAULT_ROLES, isPermission, effectivePermissions };
