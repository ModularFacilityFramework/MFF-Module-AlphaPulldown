// Page state that survives leaving a page, reloading and logging out, per
// user: the selected tab, project, target, filters, search text, open
// sections and unsaved drafts. Every component in this module goes through
// this one file. It is core's shared helper, coreApi.usePageState (per user,
// saved in the browser at once and on the server); the module keeps none of
// its own.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { holdReloadWhile, tooBigForPageState } from './reloadHold';

const PageContext = createContext({ core: null });

// Wraps the module. `coreApi` is what core gave it.
export function PageStateProvider({ coreApi, children }) {
  const value = useMemo(() => ({ core: coreApi || null }), [coreApi]);
  return <PageContext.Provider value={value}>{children}</PageContext.Provider>;
}

// What core gave the module (null outside the provider).
export function useCoreApi() {
  return useContext(PageContext).core;
}

// Like useState, but remembered under `key` for the current user. `key` is
// "what" the state is, e.g. 'library:query'; it is stored as
// alphapulldown.<key> (letters, digits and _ . : - only). `validate`
// (optional function) rejects a remembered value that no longer fits.
// Same shape as useState: [value, setValue, reset].
export function usePageState(key, initial, validate) {
  return useContext(PageContext).core.usePageState(`alphapulldown.${key}`, initial, validate);
}

// Unsaved form edits. `base` is what the server held when the edits began
// (any JSON-able value); the draft is brought back only while the server
// still holds exactly that, so an old draft never overwrites a newer saved
// state. restore(base) -> the kept value or null; remember(base, value)
// stores the edits (or forgets them when they equal the saved state - pass
// `unchanged` when equality is not plain JSON equality);
// forget() drops them. All three keep one identity for the component's life.
// While the edits are too large to be kept, core is told not to reload the page.
export function usePageDraft(key) {
  const core = useCoreApi();
  const [tooBig, setTooBig] = useState(false);
  useEffect(() => holdReloadWhile(core, tooBig, 'AlphaPulldown has unsaved changes too large to be kept over a reload. Save them first.'), [core, tooBig]);
  const [kept, setKept, resetKept] = usePageState(key, null);
  const keptRef = useRef(kept);
  const setRef = useRef(setKept);
  const resetRef = useRef(resetKept);
  keptRef.current = kept;
  setRef.current = setKept;
  resetRef.current = resetKept;
  const restore = useCallback(base => {
    const now = keptRef.current;
    return now && now.base === JSON.stringify(base) ? now.value : null;
  }, []);
  const forget = useCallback(() => {
    setTooBig(false);
    if (keptRef.current !== null) resetRef.current();
  }, []);
  const remember = useCallback((base, value, unchanged) => {
    const baseText = JSON.stringify(base);
    const same = unchanged === undefined ? JSON.stringify(value) === baseText : unchanged;
    setTooBig(!same && tooBigForPageState({ base: baseText, value }));
    if (same) { if (keptRef.current !== null) resetRef.current(); return; }
    const now = keptRef.current;
    if (!now || now.base !== baseText || JSON.stringify(now.value) !== JSON.stringify(value)) setRef.current({ base: baseText, value });
  }, []);
  return useMemo(() => ({ restore, remember, forget }), [restore, remember, forget]);
}
