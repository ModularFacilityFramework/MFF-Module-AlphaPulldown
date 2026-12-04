// Setup tab - the caller's own AlphaPulldown environment and resource
// settings, one row per user (GET/PUT /alphapulldown/settings). Only ever
// touches core through the coreApi prop - see docs/MFF-Core_module-core-api.md
// for the contract.
import React, { useCallback, useEffect, useState } from 'react';
import { useCoreApi, usePageDraft } from '../utils/pageState';
import { formatDate, typedDateToIso } from '../utils/dates';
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

// The template cut-off date, shown and typed day month year in core's date box.
// The form holds ISO, and '' while the box is empty, half typed or wrong, which
// Save refuses. On a core without that box, a text box does the same (never the
// browser's own date box: that follows the browser's language).
function DayField({ field, value, onChange }) {
  const core = useCoreApi();
  const CoreDateInput = core && core.ui ? core.ui.DateInput : null;
  const [typed, setTyped] = useState(null); // the text while the text box is in use
  const id = `alphapulldown-setup-${field.key}`;
  const iso = ISO_DAY.test(value || '') ? value : '';
  return (
    <div className={styles.field}>
      <label htmlFor={id}><HelpTip tab="setup" tipKey={field.tip}>{field.label}</HelpTip></label>
      {CoreDateInput ? (
        <CoreDateInput id={id} aria-label={field.label} value={iso} onChange={next => onChange(next)} />
      ) : (
        <input
          id={id}
          type="text"
          value={typed !== null ? typed : (iso ? formatDate(iso) : value ?? '')}
          placeholder="DD/MM/YYYY"
          onChange={e => {
            setTyped(e.target.value);
            onChange(typedDateToIso(e.target.value) || e.target.value);
          }}
          onBlur={() => setTyped(null)}
        />
      )}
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
function SetupTab({ coreApi, canAdminister }) {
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
    {canAdminister && <LibrarySettings api={api} />}
    <form className={styles.form} onSubmit={handleSubmit}>
      <p className={styles.hint}>
        These are your own settings for cluster jobs. Precomputing a proteome&apos;s features (in the Library) uses
        them; the other AlphaPulldown steps are not available yet. Account, email and every project&apos;s files come
        from your core account and core-provisioned workspace.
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
        (it has no MMseqs2 mode). The database folder is the site's, set in core&apos;s .env, not here. Changing the
        template cut-off date starts a separate feature set in the shared library; the old one is kept.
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

      <button type="submit" className={styles.saveButton} disabled={saving}>
        {saving ? 'Saving...' : 'Save settings'}
      </button>
    </form>
    </>
  );
}

// Developers and administrators only: the feature set tag of the one shared library. Where the library
// lives is the site's, set in core's .env (MODULE_ALPHAPULLDOWN_LIBRARY_DIR).
function LibrarySettings({ api }) {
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
        belongs to the site: it is set in core&apos;s .env (MODULE_ALPHAPULLDOWN_LIBRARY_DIR) and the folder must
        be writable by the account that runs mff-core and by the accounts that run users&apos; Slurm jobs
        (group-writable, ideally with the group bit inherited). The feature set tag is part of every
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
      <button type="submit" className={styles.saveButton} disabled={saving || !tag.trim()}>
        {saving ? 'Saving...' : 'Save library settings'}
      </button>
    </form>
  );
}

export default SetupTab;
