// Core's user help (core 0.1.303 on): a "?" that opens a help page at a
// section, and a short tip on a field or column. The text is not here: it is in
// the shared documentation, help/alphapulldown/ (pages named after the tab
// keys, tips.md headed by them). On an older core nothing is drawn and a
// tipped label reads as before.
import React from 'react';
import { useCoreApi } from './pageState';

const MODULE = 'alphapulldown';

// page: a tab key (or 'overview'); anchor: a section of that page.
export function HelpIcon({ page, anchor, label }) {
  const core = useCoreApi();
  const Core = core && core.ui ? core.ui.HelpIcon : null;
  return Core ? <Core module={MODULE} page={page} anchor={anchor} label={label} /> : null;
}

// tab, tipKey: the line of tips.md. Without children core draws a small "i".
export function HelpTip({ tab, tipKey, anchor, children }) {
  const core = useCoreApi();
  const Core = core && core.ui ? core.ui.HelpTip : null;
  if (!Core) return children || null;
  return <Core module={MODULE} tab={tab} tipKey={tipKey} anchor={anchor}>{children}</Core>;
}
