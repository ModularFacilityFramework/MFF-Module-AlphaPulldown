// The caller's Setup values with the module's defaults filled in for
// anything not saved yet - what every route that builds a script or an
// estimate starts from. The genetic database folder (and the pdb_seqres file
// in it) is the site's, from core's .env, and is the same for everyone.
const { DEFAULT_SETTINGS, partitionOf, templateDateOf } = require('../routes/settingsRoutes');
const siteConfig = require('./siteConfig');
const identity = require('./featureSetIdentity');

async function loadSettings(conn, ownerId) {
  const rows = await conn.query('SELECT * FROM alphapulldown_settings WHERE owner_id = ?', [ownerId]);
  const dataDir = siteConfig.geneticDbDir();
  return {
    ...DEFAULT_SETTINGS,
    ...(rows[0] || {}),
    msa_partition: partitionOf(rows[0] && rows[0].msa_partition),
    max_template_date: templateDateOf(rows[0] && rows[0].max_template_date),
    data_dir: dataDir,
    key_dir: await identity.ensure(conn),
    pdb_seqres_path: siteConfig.pdbSeqresPath(dataDir)
  };
}

module.exports = { loadSettings };
