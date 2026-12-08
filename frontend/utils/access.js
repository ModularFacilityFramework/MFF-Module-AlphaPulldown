// Whether the user may change what a page shows: core's access level of the
// page (none, read, write; core 0.1.328 on). Developers and administrators
// always can. On a core without levels everyone who sees the page can change it,
// as before. The server checks again on every request.
function canWriteIn(access, pageKey) {
  if (!access || typeof access.canWrite !== 'function') return true;
  if (access.loading) return true;
  return access.canWrite(pageKey) !== false;
}

// Returns canWrite(pageKey). Which hook is used never changes while the module
// is mounted, so calling it conditionally is safe.
export function useWriteAccess(coreApi) {
  const access = typeof coreApi.useModuleAccess === 'function' ? coreApi.useModuleAccess('alphapulldown') : null;
  return pageKey => canWriteIn(access, pageKey);
}

export const READ_ONLY_REASON = 'You can look at this page but not change it.';
