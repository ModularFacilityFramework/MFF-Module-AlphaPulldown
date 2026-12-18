// Who is staff and who is an administrator is core's to say (coreApi.isStaff,
// coreApi.isAdministrator; core 0.1.395 on): the module keeps no role list.
// register() hands core over once; the services that have no coreApi in hand
// ask through here. Who may open a page at all is core's Access page.
let core = null;

function useCore(coreApi) {
  core = coreApi;
}

// developer, administrator, facility manager, facility staff
const isStaff = user => core.isStaff(user);

// developer, administrator
const isAdministrator = user => core.isAdministrator(user);

// what: "download proteomes", "update or check the databases", ...
function staffOnly(what) {
  return (req, res, next) => {
    if (isStaff(req.user)) return next();
    return res.status(403).json({ error: `Only staff can ${what}.` });
  };
}

// For the administration routes: removing a library release, the feature set
// tag, the speed statistics. The screens ask GET /can-administer.
function administratorOnly(req, res, next) {
  if (isAdministrator(req.user)) return next();
  return res.status(403).json({ error: 'Only administrators and developers can do this.' });
}

module.exports = { useCore, isStaff, isAdministrator, staffOnly, administratorOnly };
