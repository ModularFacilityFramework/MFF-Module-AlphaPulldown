// Core's user help: a "?" that opens a help page at a section, and a short tip
// on a field or column. The text is not here: it is in the shared
// documentation, help/alphapulldown/ (pages named after the tab keys, tips.md
// headed by them).
import React from 'react';
import { useCoreApi } from './pageState';

const MODULE = 'alphapulldown';

// page: a tab key (or 'overview'); anchor: a section of that page.
export function HelpIcon({ page, anchor, label }) {
  const Core = useCoreApi().ui.HelpIcon;
  return <Core module={MODULE} page={page} anchor={anchor} label={label} />;
}

// tab, tipKey: the line of tips.md. Without children core draws a small "i".
export function HelpTip({ tab, tipKey, anchor, children }) {
  const Core = useCoreApi().ui.HelpTip;
  return <Core module={MODULE} tab={tab} tipKey={tipKey} anchor={anchor}>{children}</Core>;
}
