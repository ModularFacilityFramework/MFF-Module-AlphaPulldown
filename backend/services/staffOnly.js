// Who may change the shared library and the genetic databases: the staff roles
// (the ones core's canManageUsers goes by). Everyone else with access to the
// page may look: the lists, the history and the logs. Who may open a page at
// all is core's Access page, not this.
// The screens ask the server (canDownload, canChange in the answers) and show
// or hide their buttons by it; the routes check again.
const STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];

function isStaffUser(user) {
  return ((user && user.roles) || []).some(role => STAFF_ROLES.includes(role));
}

// what: "download proteomes", "update or check the databases", ...
function staffOnly(what) {
  return (req, res, next) => {
    if (isStaffUser(req.user)) return next();
    return res.status(403).json({ error: `Only staff can ${what}.` });
  };
}

module.exports = { isStaffUser, staffOnly };
