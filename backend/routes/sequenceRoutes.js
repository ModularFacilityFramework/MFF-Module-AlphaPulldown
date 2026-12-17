// UniProt search for the bait's chains (the Bait tab). Everything this module
// needs from core comes through coreApi (see docs/MFF-Core_module-core-api.md).
const express = require('express');
const { sendFailure } = require('../services/httpError');
const uniprot = require('../services/uniprotClient');

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const auth = coreApi.authenticateToken;
  // core's page check: read for a GET, write for anything else (module.manifest.json readRoutes lists the POSTs that only look)
  const page = keys => coreApi.requirePage(keys);

  // Wraps a handler that only talks to UniProt.
  function plain(failureMessage, handler) {
    return async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        sendFailure(res, failureMessage, err);
      }
    };
  }

  // UniProt being down or unreachable is the server's problem, not the
  // user's request being wrong.
  async function fromUniprot(call) {
    try {
      return await call();
    } catch (err) {
      throw httpError(502, `UniProt could not be reached: ${err.message}`);
    }
  }

  router.get('/uniprot/search', auth, page(['alphapulldown', 'target', 'baits']), plain('UniProt search failed', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const organism = String(req.query.organism || '').trim();
    if (!q) throw httpError(400, 'q is required');
    if (q.length > 200 || organism.length > 100) throw httpError(400, 'Search text is too long');
    // reviewed=both (the bait's chain search): reviewed first, then unreviewed, with the totals of each
    if (req.query.reviewed === 'both') return res.json(await fromUniprot(() => uniprot.searchProteinsBoth({ query: q, organism })));
    const results = await fromUniprot(() => uniprot.searchProteins({ query: q, organism, reviewedOnly: req.query.reviewed !== '0' }));
    res.json({ results });
  }));


  return router;
};
