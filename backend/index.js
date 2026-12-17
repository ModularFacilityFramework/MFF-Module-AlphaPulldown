// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file
// is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const createPool = require('./config/database');
const { lazyPool } = require('./services/lazyPool');
const scienceMove = require('./services/scienceMove');
const dates = require('./services/dates');
const siteConfig = require('./services/siteConfig');
const featureSetIdentity = require('./services/featureSetIdentity');
const candidateLists = require('./services/candidateLists');
const { offeredRoutes } = require('./services/offeredRoutes');
const buildSettingsRouter = require('./routes/settingsRoutes');
const buildProjectRouter = require('./routes/projectRoutes');
const buildSequenceRouter = require('./routes/sequenceRoutes');
const buildMsaRouter = require('./routes/msaRoutes');
const buildCofoldRouter = require('./routes/cofoldRoutes');
const buildLibraryRouter = require('./routes/libraryRoutes');
const buildTargetRouter = require('./routes/targetRoutes');
const buildCandidateRouter = require('./routes/candidateRoutes');
const buildFeatureRunRouter = require('./routes/featureRunRoutes');
const buildScreenRouter = require('./routes/screenRoutes');
const buildScreenRunRouter = require('./routes/screenRunRoutes');
const buildModelRouter = require('./routes/modelRoutes');
const buildProvenanceRouter = require('./routes/provenanceRoutes');
const buildSpeedRouter = require('./routes/speedRoutes');
const buildAdminRouter = require('./routes/adminRoutes');
const buildGeneticDbRouter = require('./routes/geneticDbRoutes');
const dailyReport = require('./services/dailyReport');
const siteSettings = require('./services/siteSettings');

module.exports = function register(coreApi) {
  dates.setCoreDates(coreApi.dates);
  // The library and genetic database folders come from core's .env.
  siteConfig.init(coreApi);
  // createPool needs coreApi.getModuleConfig(), which is only bound to this
  // module's own id once register() is actually called - can't build the
  // pool at require() time like before (see config/database.js).
  const moduleApi = { ...coreApi, pool: lazyPool(createPool(coreApi)) };
  const router = express.Router();
  router.use(offeredRoutes);
  router.use(buildSettingsRouter(moduleApi));
  router.use(buildProjectRouter(moduleApi));
  router.use(buildLibraryRouter(moduleApi));
  router.use(buildTargetRouter(moduleApi));
  router.use(buildCandidateRouter(moduleApi));
  router.use(buildFeatureRunRouter(moduleApi));
  router.use(buildScreenRouter(moduleApi));
  router.use(buildScreenRunRouter(moduleApi));
  router.use(buildModelRouter(moduleApi));
  router.use(buildProvenanceRouter(moduleApi));
  router.use(buildSequenceRouter(moduleApi));
  router.use(buildMsaRouter(moduleApi));
  router.use(buildCofoldRouter(moduleApi));
  router.use(buildSpeedRouter(moduleApi));
  router.use(buildAdminRouter(moduleApi));
  router.use(buildGeneticDbRouter(moduleApi));
  // This module's part of the daily report (core 0.1.379 on; an older core has no such function).
  if (typeof coreApi.registerDailyReport === 'function') {
    try {
      coreApi.registerDailyReport(dailyReport.builder(moduleApi.pool), { area: 'prediction' });
    } catch (err) {
      console.error('[alphapulldown] daily report:', err.message);
    }
  }
  // Fix what names a feature set and record the database folder now in force
  // (the folder can move without renaming any set).
  // The folders saved in Setup are read first: they are the ones in force over core's .env.
  siteSettings.ensure(moduleApi.pool)
    .catch(err => console.error('[alphapulldown] site settings:', err.message))
    .then(() => featureSetIdentity.ensure(moduleApi.pool))
    .catch(err => console.error('[alphapulldown] feature set identity:', err.message));
  // Lists saved on one bait become the project's, identical ones merged.
  candidateLists.ensureAll(moduleApi.pool)
    .then(done => { if (done.adopted > 0) console.log(`[alphapulldown] candidate lists taken into their projects: ${done.adopted}, merged ${done.merged}, renamed ${done.renamed}`); })
    .catch(err => console.error('[alphapulldown] candidate lists of the projects:', err.message));
  // Times of Slurm jobs that were stored as January 1970 are put right.
  require('./services/timeRepair').repair(moduleApi.pool)
    .then(fixed => { if (fixed > 0) console.log(`[alphapulldown] job times put right: ${fixed}`); })
    .catch(err => console.error('[alphapulldown] job times:', err.message));
  // Old projects of this module are moved into Science in the background.
  scienceMove.start(moduleApi);
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
