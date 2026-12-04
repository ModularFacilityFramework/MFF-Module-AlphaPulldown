// An error that carries the HTTP status a route should answer with.
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// Answers a failed request. An httpError says what the user should read;
// anything else is logged, and only the route's own words are sent.
function sendFailure(res, failureMessage, err) {
  if (err.status) return res.status(err.status).json({ error: err.message, message: err.message, details: err.details });
  console.error(`[alphapulldown] ${failureMessage}: ${err.stack || err.message}`);
  return res.status(500).json({ error: failureMessage });
}

module.exports = { httpError, sendFailure };
