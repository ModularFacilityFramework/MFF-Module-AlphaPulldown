// What the jobs of the precompute service are built with. They run as the
// facility's service account for everyone, so these come from one site-wide
// row (saved by developers and administrators), never from anyone's own Setup.
// The values have the names of the Setup values so the same script builder and
// checks take them.
const { DEFAULT_SETTINGS, normalizeSettings } = require('../routes/settingsRoutes');
const siteConfig = require('./siteConfig');
const identity = require('./featureSetIdentity');

// The service's jobs go to the partition the site names for them (core's
// settings), one whose jobs no other job takes the place of: a search that has
// started is left to finish, and only a node reboot ends it.
const partition = () => siteConfig.precomputePartition();

// setting name -> column of alphapulldown_library_config
const COLUMNS = {
  msa_cpus_per_task: 'service_cpus',
  msa_mem: 'service_mem',
  msa_time: 'service_time',
  env_manager: 'service_env_manager',
  env_name: 'service_env_name'
};

function valuesOf(row) {
  const out = {};
  for (const [name, column] of Object.entries(COLUMNS)) out[name] = row && row[column] ? row[column] : DEFAULT_SETTINGS[name];
  return out;
}

async function read(conn) {
  const rows = await conn.query('SELECT * FROM alphapulldown_library_config WHERE id = 1');
  return valuesOf(rows[0]);
}

// Everything a job of the service is written from. templateDate: ISO day.
async function load(conn, templateDate) {
  const dataDir = siteConfig.geneticDbDir();
  return {
    ...await read(conn),
    msa_partition: partition(),
    msa_qos: siteConfig.precomputeQos(),
    max_template_date: templateDate,
    slurm_mail_type: '',
    msa_array_throttle: 1,
    data_dir: dataDir,
    key_dir: await identity.ensure(conn),
    pdb_seqres_path: siteConfig.pdbSeqresPath(dataDir)
  };
}

// Returns { error } naming the first bad value, or saves and returns { values }.
async function save(conn, body, userId) {
  const asked = {};
  for (const name of Object.keys(COLUMNS)) {
    const value = (body || {})[name];
    if (value !== undefined && value !== '') asked[name] = value;
  }
  const { values, error } = normalizeSettings(asked);
  if (error) return { error };
  const names = Object.keys(COLUMNS);
  const columns = names.map(n => COLUMNS[n]);
  await conn.query(
    `INSERT INTO alphapulldown_library_config (id, ${columns.join(', ')}, updated_by) VALUES (1, ${columns.map(() => '?').join(', ')}, ?)
     ON DUPLICATE KEY UPDATE ${[...columns, 'updated_by'].map(c => `${c} = VALUES(${c})`).join(', ')}`,
    [...names.map(n => values[n]), userId]
  );
  return { values: Object.fromEntries(names.map(n => [n, values[n]])) };
}

// A real calendar day written ISO yyyy-mm-dd.
function isDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!m) return false;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return day.getUTCFullYear() === Number(m[1]) && day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

module.exports = { COLUMNS, read, load, save, isDay };
