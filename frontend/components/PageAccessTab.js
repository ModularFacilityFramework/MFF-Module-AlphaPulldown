// Page Access tab - which roles can see which of this module's other tabs.
// Whether the person may change it is the server's answer; everyone else who
// sees the tab reads it. Only ever touches core through the coreApi prop - see
// docs/MFF-Core_module-core-api.md for the contract.
import React, { useEffect, useState } from 'react';
import { usePageDraft } from '../utils/pageState';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { HelpTip } from '../utils/help';

const wrapperStyle = { border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' };
const tableStyle = { width: '100%', borderCollapse: 'collapse' };
const theadStyle = { backgroundColor: 'var(--surface-alt)', color: 'var(--ink)' };
const thStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const tdStyle = { padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px', color: 'var(--ink)' };
const loadingStyle = { textAlign: 'center', padding: '20px' };
const errorStyle = { textAlign: 'center', padding: '20px', color: 'var(--danger)', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--danger)', borderRadius: '4px', margin: '10px 0' };
const hintStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', display: 'inline-block', marginBottom: '12px' };
const saveButtonStyle = { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: 'var(--brand)', marginTop: '12px' };
const savedChipStyle = { display: 'inline-block', padding: '2px 6px', margin: '0 0 0 10px', borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)', backgroundColor: 'var(--status-ok)' };

function PageAccessTab({ coreApi }) {
  const { api } = coreApi;
  const [canSave, setCanSave] = useState(null); // null: not answered yet
  const [pages, setPages] = useState([]);
  const [roles, setRoles] = useState([]);
  const memory = usePageDraft('page-access:draft');
  const [access, setAccess] = useState({});
  const [serverAccess, setServerAccess] = useState(null); // what is saved
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get('/alphapulldown/page-access')
      .then(res => {
        setPages(res.data.pages);
        setRoles(res.data.roles);
        setServerAccess(res.data.access);
        // unticked/ticked boxes the user had not saved yet come back
        setAccess(memory.restore(res.data.access) || res.data.access);
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [api, memory]);

  useEffect(() => {
    api.get('/alphapulldown/page-access/can-save')
      .then(() => setCanSave(true))
      .catch(() => setCanSave(false));
  }, [api]);

  useEffect(() => {
    if (serverAccess) memory.remember(serverAccess, access);
  }, [serverAccess, access, memory]);

  // Someone who cannot save sees what is in force, never an old unsaved edit.
  const shown = canSave ? access : (serverAccess || {});

  function toggleRole(pageKey, role) {
    if (!canSave) return;
    setSaved(false);
    setAccess(prev => {
      const current = prev[pageKey] || [];
      const next = current.includes(role) ? current.filter(r => r !== role) : [...current, role];
      return { ...prev, [pageKey]: next };
    });
  }

  function handleSave() {
    setSaving(true);
    setError('');
    api.put('/alphapulldown/page-access', { access })
      .then(() => { setServerAccess(access); setSaved(true); })
      .catch(err => setError(err.message))
      .finally(() => setSaving(false));
  }

  // One column per role, sorted by whether the box is ticked.
  const table = useSortedRows(pages, {
    page: p => p.label,
    ...Object.fromEntries(roles.map(role => [`role:${role}`, { value: p => ((shown[p.key] || []).includes(role) ? 1 : 0), type: 'number' }]))
  }, { rememberAs: 'alphapulldown.page-access.pages' });

  if (loading || canSave === null) return <div style={loadingStyle}>Loading...</div>;
  if (error) return <div style={errorStyle}>{error}</div>;

  return (
    <div>
      {!canSave && <p style={hintStyle}>Read-only - you cannot change page access.</p>}
      <div style={wrapperStyle}>
        <table style={tableStyle}>
          <thead style={theadStyle}><tr><SortHeader table={table} column="page" label="Page" style={thStyle}><HelpTip tab="page-access" tipKey="roles">Page</HelpTip></SortHeader>{roles.map(role => <SortHeader key={role} table={table} column={`role:${role}`} label={role} style={thStyle}>{role}</SortHeader>)}</tr></thead>
          <tbody>
            {table.rows.map(page => (
              <tr key={page.key}>
                <td style={tdStyle}>{page.label}</td>
                {roles.map(role => (
                  <td key={role} style={tdStyle}>
                    <input type="checkbox" checked={(shown[page.key] || []).includes(role)} disabled={!canSave} onChange={() => toggleRole(page.key, role)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canSave && (
        <div>
          <button style={saveButtonStyle} onClick={handleSave} disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>
          {saved && <span style={savedChipStyle}>Saved</span>}
        </div>
      )}
    </div>
  );
}
export default PageAccessTab;
