// Setup tab - the caller's own AlphaPulldown environment and resource
// settings, one row per user (GET/PUT /alphapulldown/settings). Only ever
// touches core through the coreApi prop - see docs/MFF-Core_module-core-api.md
// for the contract.
import React, { useCallback, useEffect, useState } from 'react';
import { usePageDraft } from '../utils/pageState';
import DayInput from './DayInput';
import styles from '../styles/SetupTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';

// type 'number' values are sent as numbers; the backend validates every
// field again (they end up inside generated sbatch scripts).
const ENVIRONMENT_FIELDS = [
  { key: 'env_name', tip: 'env_name', label: 'Environment name', type: 'text' },
  { key: 'max_template_date', tip: 'max_template_date', label: 'Template cut-off date (DD/MM/YYYY)', type: 'day' },
  { key: 'slurm_mail_type', tip: 'mail_type', label: 'Mail type (optional, e.g. END,FAIL)', type: 'text' }
];

const RESOURCE_FIELDS = [
  { key: 'msa_partition', tip: 'partition', label: 'Partition (blank = cpu)', type: 'text' },
  { key: 'msa_cpus_per_task', tip: 'cpus', label: 'CPUs per protein', type: 'number' },
  { key: 'msa_mem', tip: 'memory', label: 'Memory per protein (e.g. 64G)', type: 'text' },
  { key: 'msa_time', tip: 'wall_time', label: 'Wall time per protein (e.g. 10:00:00)', type: 'text' },
  { key: 'msa_array_throttle', tip: 'at_once', label: 'Proteins searched at once (one search job holds this many times the resources above)', type: 'number' }
];

const LIMIT_FIELDS = [
  { key: 'cofold_max_parallel', tip: 'cofold_parallel', label: 'Prediction jobs in flight at once', type: 'number' },
  { key: 'warn_max_complex_aa', tip: 'warn_length', label: 'Warn when a complex is longer than (aa)', type: 'number' }
];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

// The template cut-off date. The form holds ISO, and '' while the box is empty,
// half typed or wrong, which Save refuses.
function DayField({ field, value, onChange }) {
  const id = `alphapulldown-setup-${field.key}`;
  return (
    <div className={styles.field}>
      <label htmlFor={id}><HelpTip tab="setup" tipKey={field.tip}>{field.label}</HelpTip></label>
      <DayInput id={id} label={field.label} value={value} onChange={onChange} />
    </div>
  );
}

function renderField(field, form, updateField) {
  if (field.type === 'day') {
    return <DayField key={field.key} field={field} value={form[field.key]} onChange={value => updateField(field.key, value)} />;
  }
  return (
    <label key={field.key} className={styles.field}>
      <span><HelpTip tab="setup" tipKey={field.tip}>{field.label}</HelpTip></span>
      <input
        type={field.type}
        value={form[field.key] ?? ''}
        placeholder={field.placeholder}
        onChange={e => updateField(field.key, field.type === 'number' ? Number(e.target.value) : e.target.value)}
      />
    </label>
  );
}

// canAdminister: whether the server lets this person set the feature set tag.
function SetupTab({ coreApi, canAdminister, canEdit }) {
  const { api } = coreApi;
  const memory = usePageDraft('setup:form');
  const [form, setForm] = useState(null);
  const [serverForm, setServerForm] = useState(null); // what the server holds
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get('/alphapulldown/settings')
      .then(res => {
        setServerForm(res.data);
        // unsaved edits from before the user left come back
        setForm(memory.restore(res.data) || res.data);
      })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setLoading(false));
  }, [api, memory]);

  useEffect(() => {
    if (form && serverForm) memory.remember(serverForm, form);
  }, [form, serverForm, memory]);

  function updateField(key, value) {
    setForm(f => ({ ...f, [key]: value }));
    setSaved(false);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!ISO_DAY.test(form.max_template_date || '')) {
      setError('Template cut-off date must be a real date, written DD/MM/YYYY.');
      return;
    }
    setSaving(true);
    setError('');
    api.put('/alphapulldown/settings', form)
      .then(res => {
        setServerForm(res.data);
        setForm(res.data);
        setSaved(true);
      })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (loading) return <div className={styles.loading}>Loading...</div>;
  if (!form) return <div className={styles.errorBanner}>{error || 'Failed to load settings'}</div>;

  const workspace = form.workspace || { active: false, path: null, reason: null };

  return (
    <>
    {canAdminister && <FoldersSettings api={api} locked={canEdit === false} />}
    {canAdminister && <LibrarySettings api={api} locked={canEdit === false} />}
    {canAdminister && <ServiceSettings api={api} locked={canEdit === false} />}
    {canAdminister && <WeightsSettings api={api} locked={canEdit === false} />}
    <form className={styles.form} onSubmit={handleSubmit}>
      <p className={styles.hint}>
        These are your own settings for the jobs of the AlphaPulldown step, which is not available yet: nothing here
        starts a job today. Precomputing a proteome&apos;s features (in the Library) is a facility service with its own
        settings. Account, email and every project&apos;s files come from your core account and core-provisioned
        workspace.
      </p>

      {!workspace.active && (
        <p className={styles.errorBanner}>
          Your workspace storage isn&apos;t available ({workspace.reason || 'unknown reason'}) — you
          can&apos;t write project files or run jobs until this is resolved. Contact an administrator.
        </p>
      )}
      {form.geneticDb && !form.geneticDb.configured && (
        <p className={styles.submissionNote}>
          {`${form.geneticDb.problem} The AlphaPulldown step will need it.`}
        </p>
      )}

      <h4 className={styles.sectionTitle}>Environment <HelpIcon page="setup" anchor="environment" label="Help on the environment" /></h4>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span><HelpTip tab="setup" tipKey="env_manager">Environment manager</HelpTip></span>
          <select value={form.env_manager} onChange={e => updateField('env_manager', e.target.value)}>
            <option value="micromamba">micromamba</option>
            <option value="conda">conda</option>
          </select>
        </label>
        {ENVIRONMENT_FIELDS.map(field => renderField(field, form, updateField))}
      </div>
      <p className={styles.hint}>
        The step will build features with AlphaPulldown&apos;s AlphaFold 3 data pipeline, which searches local databases
        (it has no MMseqs2 mode). The database folder is the site&apos;s, set by an administrator under Site folders below, not here. Changing the
        template cut-off date (today unless you set one) starts a separate feature set; the old one is kept.
      </p>

      <h4 className={styles.sectionTitle}>Resources per protein searched <HelpIcon page="setup" anchor="resources" label="Help on resources" /></h4>
      <div className={styles.grid}>
        {RESOURCE_FIELDS.map(field => renderField(field, form, updateField))}
      </div>

      <h4 className={styles.sectionTitle}>Limits <HelpIcon page="setup" anchor="limits" label="Help on limits" /></h4>
      <div className={styles.grid}>
        {LIMIT_FIELDS.map(field => renderField(field, form, updateField))}
      </div>

      <h4 className={styles.sectionTitle}>From your core account <HelpIcon page="setup" anchor="account" label="Help on your account details" /></h4>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span>Account</span>
          <input type="text" value={form.account ?? ''} disabled />
        </label>
        <label className={styles.field}>
          <span>Email</span>
          <input type="text" value={form.email ?? ''} disabled placeholder="Not available yet" />
        </label>
        <label className={styles.field}>
          <span>Workspace directory</span>
          <input
            type="text"
            value={workspace.active ? workspace.path : ''}
            disabled
            placeholder={workspace.active ? '' : 'Not available'}
          />
        </label>
      </div>

      {error && <p className={styles.fieldError}>{error}</p>}
      {saved && <p className={styles.success}>Settings saved.</p>}

      <button type="submit" className={styles.saveButton} disabled={saving || canEdit === false}>
        {saving ? 'Saving...' : 'Save settings'}
      </button>
    </form>
    </>
  );
}

// Developers and administrators only: the three folders of the site. A folder
// saved here is the one used; until one is saved, the value in core's .env is
// (so nothing changes for a site that has only the .env). Clearing a box
// brings the .env value back. Saving moves no files.
const FOLDERS = [
  { key: 'libraryDir', label: 'Shared library folder', tip: 'library_dir', hint: 'Holds every UniProt proteome and every feature set.' },
  { key: 'geneticDbDir', label: 'Genetic databases folder', tip: 'genetic_databases_dir', hint: 'The databases the feature search reads.' },
  { key: 'af3WeightsDir', label: 'AlphaFold 3 parameters folder', tip: 'af3_weights_dir', hint: 'The model parameters the screen\'s AlphaFold 3 jobs use.' }
];
const SOURCE_TEXT = { setup: 'saved here', env: 'from core\'s .env, nothing saved here yet' };

function FoldersSettings({ api, locked }) {
  const memory = usePageDraft('setup:folders');
  const [site, setSite] = useState(null);
  const [form, setForm] = useState({ libraryDir: '', geneticDbDir: '', af3WeightsDir: '' });
  const [base, setBase] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/alphapulldown/settings/site')
    .then(res => {
      const own = Object.fromEntries(FOLDERS.map(f => [f.key, res.data.folders[f.key].saved || '']));
      const kept = memory.restore(own) || own;
      setSite(res.data);
      setBase(own);
      setForm(kept);
    })
    .catch(err => setError(err.response?.data?.error || err.message)), [api, memory]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (base) memory.remember(base, form);
  }, [base, form, memory]);

  function save(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    api.put('/alphapulldown/settings/site', form)
      .then(() => { setSaved(true); return load(); })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (!site) return error ? <p className={styles.fieldError}>{error}</p> : null;
  return (
    <form className={styles.form} onSubmit={save}>
      <h4 className={styles.sectionTitle}>Site folders (administrators) <HelpIcon page="setup" anchor="site-folders" label="Help on the site folders" /></h4>
      <p className={styles.hint}>
        Where the shared library, the genetic databases and the AlphaFold 3 parameters are. A folder saved here is the one
        used; until you save one, the value in core&apos;s .env is. Empty a box and save to go back to the .env value.
        Saving does not move any file: put the files in place first. Jobs already running find their folders in the
        library, so change the library folder only when nothing runs.
      </p>
      <div className={styles.grid}>
        {FOLDERS.map(f => {
          const now = site.folders[f.key];
          return (
            <label key={f.key} className={styles.field}>
              <span><HelpTip tab="setup" tipKey={f.tip} anchor="site-folders">{f.label}</HelpTip></span>
              <input type="text" value={form[f.key]} placeholder="/path/to/the/folder" onChange={e => { setForm({ ...form, [f.key]: e.target.value }); setSaved(false); }} />
              <span className={styles.hint}>
                {now.dir ? `In use: ${now.dir} (${SOURCE_TEXT[now.source] || ''}). ` : ''}{f.hint}
              </span>
              {now.problem && <span className={styles.fieldError}>{now.problem}</span>}
            </label>
          );
        })}
      </div>
      {error && <p className={styles.fieldError}>{error}</p>}
      {saved && <p className={styles.success}>Saved.</p>}
      <button type="submit" className={styles.saveButton} disabled={locked || saving}>{saving ? 'Saving...' : 'Save the site folders'}</button>
    </form>
  );
}

// Developers and administrators only: the feature set tag of the one shared library. Where the library
// lives is the site's, set under Site folders (FoldersSettings).
function LibrarySettings({ api, locked }) {
  const memory = usePageDraft('setup:library');
  const [config, setConfig] = useState(null);
  const [tag, setTag] = useState('v1');
  const [base, setBase] = useState(null); // what the server holds
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/alphapulldown/library')
    .then(res => {
      const base = { tag: res.data.featureSetTag || 'v1' };
      const kept = memory.restore(base) || base; // unsaved edits come back
      setConfig(res.data);
      setBase(base);
      setTag(kept.tag);
    })
    .catch(err => setError(err.response?.data?.error || err.message)), [api, memory]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (base) memory.remember(base, { tag });
  }, [base, tag, memory]);

  function save(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    api.put('/alphapulldown/library/config', { featureSetTag: tag })
      .then(() => { setSaved(true); return load(); })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (!config) return null;
  return (
    <form className={styles.form} onSubmit={save}>
      <h4 className={styles.sectionTitle}>Shared library (administrators) <HelpIcon page="setup" anchor="for-staff" label="Help on the shared library" /></h4>
      <p className={styles.hint}>
        One folder holds every UniProt proteome and every feature set, one copy for all users. Where it is
        belongs to the site: it is set under Site folders below. The folder belongs
        to the account that runs mff-core, which alone writes there, except in features/: the accounts that run
        users&apos; Slurm jobs write there too (group-writable, with the group bit inherited). The feature set tag is part of every
        feature set&apos;s name: change it whenever the genetic databases or the AlphaPulldown software are
        updated, so features built the old way and the new way never share a folder.
      </p>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span><HelpTip tab="setup" tipKey="feature_set_tag">Feature set tag</HelpTip></span>
          <input type="text" value={tag} onChange={e => { setTag(e.target.value); setSaved(false); }} />
        </label>
      </div>
      {config && !config.configured && <p className={styles.fieldError}>{config.problem}</p>}
      {error && <p className={styles.fieldError}>{error}</p>}
      {saved && <p className={styles.success}>Library settings saved.</p>}
      <button type="submit" className={styles.saveButton} disabled={locked || saving || !tag.trim()}>
        {saving ? 'Saving...' : 'Save library settings'}
      </button>
    </form>
  );
}

// Developers and administrators only: where the AlphaFold 2 parameters are, for
// the AlphaFold-Multimer predictor of the screen. The folder is checked for the
// five multimer v3 files when it is saved and again before a run.
function WeightsSettings({ api, locked }) {
  const memory = usePageDraft('setup:af2-weights');
  const [site, setSite] = useState(null);
  const [dir, setDir] = useState('');
  const [base, setBase] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/alphapulldown/settings/site')
    .then(res => {
      const own = { dir: res.data.af2WeightsDir || '' };
      const kept = memory.restore(own) || own;
      setSite(res.data);
      setBase(own);
      setDir(kept.dir);
    })
    .catch(err => setError(err.response?.data?.error || err.message)), [api, memory]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (base) memory.remember(base, { dir });
  }, [base, dir, memory]);

  function save(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    api.put('/alphapulldown/settings/site', { af2WeightsDir: dir })
      .then(() => { setSaved(true); return load(); })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (!site) return error ? <p className={styles.fieldError}>{error}</p> : null;
  return (
    <form className={styles.form} onSubmit={save}>
      <h4 className={styles.sectionTitle}>AlphaFold 2 parameters (administrators) <HelpIcon page="setup" anchor="af2-weights" label="Help on the AlphaFold 2 parameters" /></h4>
      <p className={styles.hint}>
        The AlphaFold-Multimer predictor of the screen needs the AlphaFold 2 model parameters. Give the folder that
        holds <code>params/</code>; it must contain the five
        <code> params_model_N_multimer_v3.npz</code> files, which is checked when you save and before each run.
      </p>
      {site.fromEnv && (
        <p className={styles.hint}>{`Core's .env sets this folder (${site.inForce}), and that value is used whatever is saved here.`}</p>
      )}
      <div className={styles.grid}>
        <label className={styles.field}>
          <span><HelpTip tab="setup" tipKey="af2_weights_dir" anchor="af2-weights">AlphaFold 2 parameters folder</HelpTip></span>
          <input type="text" value={dir} placeholder="/path/to/the/folder/that/holds/params" onChange={e => { setDir(e.target.value); setSaved(false); }} />
        </label>
      </div>
      {!site.ok && !error && <p className={styles.fieldError}>{site.problem}</p>}
      {site.ok && <p className={styles.success}>{`In use: ${site.inForce}; the five multimer v3 files are there.`}</p>}
      {error && <p className={styles.fieldError}>{error}</p>}
      {saved && <p className={styles.success}>Saved.</p>}
      <button type="submit" className={styles.saveButton} disabled={locked || saving}>{saving ? 'Saving...' : 'Save the AlphaFold 2 folder'}</button>
    </form>
  );
}

// Developers and administrators only: what the jobs of the precompute service
// ask for. They run as the facility's service account, for everyone.
const SERVICE_FIELDS = [
  { key: 'msa_cpus_per_task', label: 'CPUs per protein', type: 'number' },
  { key: 'msa_mem', label: 'Memory per protein (e.g. 64G; a job asks for more when its longest protein has 1,000 residues or more)', type: 'text' },
  { key: 'msa_time', label: 'Wall time per protein (e.g. 10:00:00)', type: 'text' },
  { key: 'env_name', label: 'Environment name', type: 'text' }
];

function ServiceSettings({ api, locked }) {
  const memory = usePageDraft('setup:service');
  const [form, setForm] = useState(null);
  const [base, setBase] = useState(null); // what the server holds
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/alphapulldown/library/service-settings')
      .then(res => {
        setBase(res.data);
        setForm(memory.restore(res.data) || res.data); // unsaved edits come back
      })
      .catch(err => setError(err.response?.data?.error || err.message));
  }, [api, memory]);

  useEffect(() => {
    if (base && form) memory.remember(base, form);
  }, [base, form, memory]);

  const update = (key, value) => {
    setForm(f => ({ ...f, [key]: value }));
    setSaved(false);
  };

  function save(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    api.put('/alphapulldown/library/service-settings', form)
      .then(res => { setBase(res.data); setForm(res.data); setSaved(true); })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setSaving(false));
  }

  if (!form) return error ? <p className={styles.fieldError}>{error}</p> : null;
  return (
    <form className={styles.form} onSubmit={save}>
      <h4 className={styles.sectionTitle}>Precompute service (administrators) <HelpIcon page="setup" anchor="for-staff" label="Help on the precompute service" /></h4>
      <p className={styles.hint}>
        What the cluster jobs of &quot;Precompute features&quot; ask for. They run as the facility&apos;s service account,
        whoever presses the button, so the environment named here must work for that account. They always go to the
        partition bulk, where any other job goes first.
      </p>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span>Environment manager</span>
          <select value={form.env_manager} onChange={e => update('env_manager', e.target.value)}>
            <option value="micromamba">micromamba</option>
            <option value="conda">conda</option>
          </select>
        </label>
        {SERVICE_FIELDS.map(field => (
          <label key={field.key} className={styles.field}>
            <span>{field.label}</span>
            <input type={field.type} value={form[field.key] ?? ''} onChange={e => update(field.key, field.type === 'number' ? Number(e.target.value) : e.target.value)} />
          </label>
        ))}
      </div>
      {error && <p className={styles.fieldError}>{error}</p>}
      {saved && <p className={styles.success}>Service settings saved.</p>}
      <button type="submit" className={styles.saveButton} disabled={locked || saving}>{saving ? 'Saving...' : 'Save service settings'}</button>
    </form>
  );
}

export default SetupTab;
