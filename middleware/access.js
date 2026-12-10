// Permission checks for admin endpoints, plus an activity log of changes.
// Use after userExtractor, which sets req.permissions.
const { accessModels } = require('../models/access');

/** Record an action in the activity log. Never throws. */
function logActivity(req, action, target = '', details = {}, status = null) {
  try {
    const actorEmail = req.staff?.email || req.user?.email || 'unknown';
    accessModels().Activity.create({ actorEmail, action, target, details, status }).catch(() => {});
  } catch {
    // access models not initialised (e.g. in isolated tests) — skip logging
  }
}

/**
 * Allow the request only if the signed-in person has `permission`.
 * Changes (anything but GET) are written to the activity log once finished.
 */
function requirePermission(permission) {
  return (req, res, next) => {
    const perms = req.permissions || [];
    if (!perms.includes(permission)) {
      return res.status(403).json({ error: `You don't have permission to do this (${permission}).` });
    }
    if (req.method !== 'GET') {
      res.on('finish', () => {
        logActivity(req, `${req.method} ${req.baseUrl || ''}${req.path}`.slice(0, 120), '', {}, res.statusCode);
      });
    }
    return next();
  };
}

module.exports = { requirePermission, logActivity };
