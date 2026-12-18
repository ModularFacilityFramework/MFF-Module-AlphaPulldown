// The ABCFold report of a job, shown inside the page the way ABCFold's own
// Results tab shows it: an iframe on the report address of the ABCFold module,
// opened with a fresh ticket asked for at each view (the ticket is the page's
// credential, kept in the address of the frame only). The report is a file the
// job writes when it finishes, so nothing is asked before the job has ended.
import React, { useEffect, useState } from 'react';
import styles from '../../styles/ModelJob.module.css';

const message = err => err.response?.data?.error || err.message;

function ReportFrame({ api, base, ready }) {
  const [state, setState] = useState({ url: '', error: '', busy: false });
  useEffect(() => {
    if (!ready) { setState({ url: '', error: '', busy: false }); return undefined; }
    let alive = true;
    setState({ url: '', error: '', busy: true });
    const asked = `${base}/report`;
    api.post(asked)
      .then(res => {
        if (!alive) return;
        const here = typeof api.getUri === 'function' ? api.getUri({ url: asked }) : `${(api.defaults && api.defaults.baseURL) || ''}${asked}`;
        const url = here.replace(asked, `/abcfold/jobs/${encodeURIComponent(res.data.abcfoldJobId)}/report/${encodeURIComponent(res.data.ticket)}/${res.data.entry}`);
        setState({ url, error: '', busy: false });
      })
      .catch(err => { if (alive) setState({ url: '', error: err.response && err.response.status === 404 ? 'No report yet.' : message(err), busy: false }); });
    return () => { alive = false; };
  }, [api, base, ready]);
  if (!ready) return <p className="mff-muted">The report is there when the job has finished.</p>;
  if (state.busy) return <p className="mff-muted">Opening the report…</p>;
  if (state.error) return <p className="mff-muted">{state.error}</p>;
  if (!state.url) return null;
  return <iframe className={styles.report} src={state.url} sandbox="allow-scripts allow-popups allow-downloads" title="ABCFold report" />;
}

export default ReportFrame;
