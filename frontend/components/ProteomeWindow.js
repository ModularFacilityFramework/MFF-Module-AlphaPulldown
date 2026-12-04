// The window a proteome's ID card opens in, over the table. Closed with the X
// or Escape. Core's help panel and tips stack above it and keep their own
// Escape (they stop the key before it gets here); a key handled here is marked,
// so core's Focus mode stays on.
import React, { useEffect, useRef } from 'react';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';

function ProteomeWindow({ upid, onClose, children }) {
  const layer = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;

  function onKeyDown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    close.current();
  }

  useEffect(() => {
    const before = document.activeElement;
    layer.current.focus();
    // When the focus is nowhere (the focused button became disabled) the key
    // does not reach the window; it is taken here, ahead of core's listeners.
    const onStray = event => {
      if (event.key !== 'Escape' || event.target !== document.body) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onStray, true);
    return () => {
      window.removeEventListener('keydown', onStray, true);
      if (before && before !== document.body && document.contains(before)) before.focus();
    };
  }, []);

  return (
    <div className={own.windowLayer} ref={layer} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className={own.windowShade} />
      <div className={own.window} role="dialog" aria-modal="true" aria-label={`ID card of ${upid}`}>
        <div className={own.windowHead}>
          <strong>ID card</strong>
          <button type="button" className={styles.btnGray} onClick={onClose} aria-label="Close the ID card">✕</button>
        </div>
        <div className={own.windowBody}>{children}</div>
      </div>
    </div>
  );
}

export default ProteomeWindow;
