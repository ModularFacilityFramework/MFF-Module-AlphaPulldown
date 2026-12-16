// "Open in Moorhen": hands the text of one or several models to the Moorhen
// module, which keeps them for this user for a few minutes, and goes to its
// page in the same tab. Shown only to people who have Moorhen. Moorhen takes
// 1 to 50 files, .cif or .pdb, 200 MB together.
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styles from '../styles/SequencesTab.module.css';

const MAX_FILES = 50;
const MAX_TOTAL = 200 * 1024 * 1024;
const noAccess = () => ({ loading: false, visible: false });

// Letters, digits and . _ - only, as Moorhen wants file names.
export function moorhenName(...parts) {
  return parts.filter(p => p !== null && p !== undefined && p !== '').join('_').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/, '').slice(0, 100) || 'model';
}

// The file type of a model's text.
export const extensionOf = text => (/^\s*data_|_atom_site\./m.test(String(text).slice(0, 4000)) ? 'cif' : 'pdb');

// Does this person have Moorhen?
export function useHasMoorhen(coreApi) {
  const useAccess = coreApi && typeof coreApi.useModuleAccess === 'function' ? coreApi.useModuleAccess : noAccess;
  const access = useAccess('moorhen');
  return !access.loading && !!access.visible;
}

// getFiles(): a promise of [{ name, text }] (names with their extension). label: the button's words.
function OpenInMoorhen({ coreApi, projectId, getFiles, label, disabled }) {
  const navigate = useNavigate();
  const has = useHasMoorhen(coreApi);
  const [state, setState] = useState({ busy: false, error: '' });
  if (!has) return null;
  const open = () => {
    setState({ busy: true, error: '' });
    Promise.resolve(getFiles())
      .then(files => {
        if (files.length === 0) throw new Error('There is no model to open yet.');
        if (files.length > MAX_FILES) throw new Error(`Moorhen takes at most ${MAX_FILES} models at once; choose fewer.`);
        const total = files.reduce((n, f) => n + f.text.length, 0);
        if (total > MAX_TOTAL) throw new Error(`These models are ${Math.round(total / 1048576)} MB together and Moorhen takes at most 200 MB; choose fewer.`);
        const body = { files: files.map(f => ({ name: f.name, data: f.text })) };
        if (projectId) body.projectId = projectId;
        return coreApi.api.post('/moorhen/open-files', JSON.stringify(body), { headers: { 'Content-Type': 'application/octet-stream' } });
      })
      .then(res => {
        setState({ busy: false, error: '' });
        navigate(`/moorhen?open=${encodeURIComponent(res.data.id)}`);
      })
      .catch(err => {
        const answer = err.response && err.response.data;
        setState({
          busy: false,
          error: (answer && (answer.message || answer.error)) || (err.response && err.response.status === 404 ? 'Update Moorhen: this version cannot open models from other pages yet.' : err.message)
        });
      });
  };
  return (
    <span data-open-moorhen>
      <button type="button" className={styles.btnGray} disabled={disabled || state.busy} onClick={open}>{state.busy ? 'Opening…' : label}</button>
      {state.error && <span className={styles.errorText} role="alert">{` ${state.error}`}</span>}
    </span>
  );
}

export default OpenInMoorhen;
