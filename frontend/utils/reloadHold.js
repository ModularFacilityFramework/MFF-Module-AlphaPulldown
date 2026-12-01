// Core (0.1.266 on) reloads open pages by itself after an update. A reload keeps
// only page state, and a page-state value may be at most 64 KB, so the module
// holds the reload off while unsaved work is too large to be kept. An older
// core has no hold and no automatic reload.

// A little under core's 64 KB.
const KEEP_LIMIT_BYTES = 60 * 1024;

export function tooBigForPageState(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length > KEEP_LIMIT_BYTES;
}

// For an effect: holds while `active`, and returns what releases the hold.
export function holdReloadWhile(core, active, reason) {
  if (!active || !core || typeof core.holdReload !== 'function') return undefined;
  return core.holdReload(reason);
}
