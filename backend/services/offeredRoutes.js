// A call another module makes for one of its users (core marks it with
// req.delegatedFrom) reaches only what this module offers to other modules:
// the genetic databases routes, which have their own access check.
const OFFERED = /^\/genetic-database(s|-jobs)(\/|$)/;

function offeredRoutes(req, res, next) {
  if (!req.delegatedFrom || OFFERED.test(req.path)) return next();
  return res.status(403).json({ error: 'This is not available to other modules.' });
}

module.exports = { offeredRoutes };
