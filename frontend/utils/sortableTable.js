// Every table in this module sorts with core's shared helpers:
// coreApi.useSortedRows (natural order, saved per user under
// `<rememberAs>.sort`) and coreApi.ui.SortHeader (the ascending and
// descending buttons). Components import them from here so they do not each
// need coreApi handed down. The module has no sorting of its own.
import React from 'react';
import { useCoreApi } from './pageState';

// Call at the top level of the component, before any early return. `columns`
// gives each column's RAW value (a number, a timestamp), not the cell text.
export function useSortedRows(rows, columns, options) {
  return useCoreApi().useSortedRows(rows, columns, options);
}

export function SortHeader({ table, column, label, children, ...cellProps }) {
  const CoreHeader = useCoreApi().ui.SortHeader;
  return <CoreHeader table={table} column={column} label={label} {...cellProps}>{children}</CoreHeader>;
}
