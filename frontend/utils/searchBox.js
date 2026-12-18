// Every long list in this module has core's search box above it
// (coreApi.useSearchedRows + coreApi.ui.SearchBox): it filters as you type and
// the text is kept per user under `<rememberAs>.search`. Components import them
// from here so they do not each need coreApi handed down. Search first, then sort.
import React from 'react';
import { useCoreApi } from './pageState';

// Call at the top level of the component, before any early return.
export function useSearchedRows(rows, options) {
  return useCoreApi().useSearchedRows(rows, options);
}

// Either `search` (what useSearchedRows returned) or, for a list a component
// filters itself, `value`, `onChange`, `count` and `total`.
export function SearchBox(props) {
  const CoreSearchBox = useCoreApi().ui.SearchBox;
  return <CoreSearchBox {...props} />;
}
