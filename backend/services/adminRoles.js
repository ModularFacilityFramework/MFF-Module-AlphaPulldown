// The roles the module's administration routes accept: removing a library
// release, the feature set tag, the speed statistics and saving page access.
// The screens ask the server (GET /can-administer) rather than guess, so a tab
// or button is shown only to those it works for.
const ADMIN_ROLES = ['developer', 'administrator'];

module.exports = { ADMIN_ROLES };
