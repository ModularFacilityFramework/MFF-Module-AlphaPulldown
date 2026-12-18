// The materials and methods passage of a screen, written from what was
// recorded, to copy. What was not recorded is listed under it.
import React, { useEffect, useState } from 'react';
import { HelpIcon } from '../../utils/help';

const message = err => err.response?.data?.error || err.message;

function ScreenMethods({ api, screenId, refreshKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    setData(null);
    api.get(`/alphapulldown/screens/${screenId}/methods`)
      .then(res => { if (alive) { setData(res.data); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, screenId, refreshKey]);
  const copy = () => {
    if (!data || !navigator.clipboard) return;
    navigator.clipboard.writeText(data.text).then(() => setCopied(true)).catch(() => {});
  };
  if (error) return <p className="mff-danger-text">{error}</p>;
  if (!data) return <p className="mff-muted">Writing the methods…</p>;
  return (
    <div data-methods>
      <p>{data.text}</p>
      {data.missing.map(m => <p key={m} className="mff-hint">{m}</p>)}
      <button type="button" className="mff-btn mff-btn-primary mff-btn-small" onClick={copy}>{copied ? 'Copied' : 'Copy the text'}</button>{' '}
      <HelpIcon page="summary" anchor="methods" label="Help on the methods text" />
    </div>
  );
}

export default ScreenMethods;
