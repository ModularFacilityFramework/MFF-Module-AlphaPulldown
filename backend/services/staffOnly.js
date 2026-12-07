// Who may change the shared library and the genetic databases: the staff roles
// (the ones core's canManageUsers goes by, who also see every tab). Everyone
// else with access to the page may look: the lists, the history and the logs.
// The screens ask the server (canDownload, canChange in the answers) and show
// or hide their buttons by it; the routes check again.
const { SEES_ALL } = require('./pageGate');

function isStaffUser(user) {
  return ((user && user.roles) || []).some(role => SEES_ALL.includes(role));
}

// what: "download proteomes", "update or check the databases", ...
function staffOnly(what) {
  return (req, res, next) => {
    if (isStaffUser(req.user)) return next();
    return res.status(403).json({ error: `Only staff can ${what}.` });
  };
}

module.exports = { isStaffUser, staffOnly };
