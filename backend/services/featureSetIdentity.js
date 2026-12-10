// What names a feature set, apart from the place the databases are at.
//
// A feature set's key (libraryPaths.configHash) used to hash the genetic
// databases' folder path, so moving the folder renamed every set and nothing
// already built was found. The key now hashes a value fixed once for the site
// instead: the database folder as it was when the first set was recorded (so
// every key already on disk stays valid), or the current folder on a site that
// has no set yet. It is kept in alphapulldown_site_settings and never changes
// when the folder moves.
//
// sync() also keeps the data_dir column of the feature sets (a record of where
// the databases were) at the folder now in force. It runs when the module
// starts - which is what an Update all does to a module - and is safe to repeat.
const siteConfig = require('./siteConfig');

const NAME = 'feature_set_key_dir';
let known = '';
let pending = null;

async function run(conn, current) {
  const rows = await conn.query('SELECT value FROM alphapulldown_site_settings WHERE name = ?', [NAME]);
  let key = rows[0] && rows[0].value ? rows[0].value : '';
  if (!key) {
    const sets = await conn.query('SELECT data_dir FROM alphapulldown_library_feature_sets ORDER BY created_at DESC, id DESC LIMIT 1');
    key = sets[0] && sets[0].data_dir ? sets[0].data_dir : current;
    await conn.query('INSERT INTO alphapulldown_site_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = IF(value = \'\', VALUES(value), value)', [NAME, key]);
    const saved = await conn.query('SELECT value FROM alphapulldown_site_settings WHERE name = ?', [NAME]);
    key = (saved[0] && saved[0].value) || key;
  }
  await conn.query('UPDATE alphapulldown_library_feature_sets SET data_dir = ? WHERE data_dir <> ?', [current, current]);
  return key;
}

// The value the keys are made from: '' while the database folder is not set.
async function ensure(conn) {
  const current = siteConfig.geneticDbDir();
  if (!current) return '';
  if (known) return known;
  if (!pending) {
    pending = run(conn, current).then(key => { known = key; return key; }).finally(() => { pending = null; });
  }
  return pending;
}

function reset() {
  known = '';
  pending = null;
}

module.exports = { NAME, ensure, reset };
