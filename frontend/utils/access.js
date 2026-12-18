// Whether the user may change what a page shows: core's access level of the
// page (none, read, write). Developers and administrators always can. The
// server checks again on every request.
// Returns canWrite(pageKey).
export function useWriteAccess(coreApi) {
  const access = coreApi.useModuleAccess('alphapulldown');
  return pageKey => access.loading || access.canWrite(pageKey) !== false;
}

export const READ_ONLY_REASON = 'You can look at this page but not change it.';
