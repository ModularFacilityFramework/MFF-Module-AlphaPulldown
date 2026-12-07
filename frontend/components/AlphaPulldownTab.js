// Top-level component registered via registerDashboardTab in ../index.js.
// coreApi renders whatever gets registered as `<entry.component />` with
// zero props and no routing - so tab switching below is plain React state,
// not real routes.
//
// No page-level heading here on purpose: this already renders as a
// labeled tab inside Dashboard's own tab bar (manifest.label, "AlphaPulldown"),
// plus a matching sidebar button (sidebarEntry: true) - core's module UI
// guide is explicit that a module shouldn't add a second title on top of
// either.
//
// Projects belong to the Science module. Core's project tabs sit at the top
// of the page (one tab per project the user can see, the Project template
// first, + New project), and everything below shows the open project's items:
// its targets (one or many, chosen in TargetBar) and its runs. The Project
// template holds older work only. The Library tab comes first and is not tied
// to a project: it is the proteomes and feature sets every user shares. The
// tabs after it follow the workflow: Bait -> Candidates -> AlphaPulldown ->
// Modelling (ABCFold) -> Summary. Bait and Candidates work so far; each later tab is
// visible but locked until the step before it is confirmed (and until it is
// built).
//
// Tab visibility is gated by GET /alphapulldown/page-access (see
// backend/routes/pageAccessRoutes.js): staff (canManageUsers) always see
// every tab and Page Access (read-only unless they may save it); everyone else
// only sees tabs a role of theirs has been granted. Speed statistics and the
// administration buttons show only to those the server's routes accept (GET
// /alphapulldown/can-administer), not to all staff.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import TargetBar, { NEW_TARGET } from './TargetBar';
import TargetTab from './TargetTab';
import CandidatesTab from './CandidatesTab';
import ScreenTab from './ScreenTab';
import ModellingTab from './ModellingTab';
import SummaryTab from './SummaryTab';
import LibraryTab from './LibraryTab';
import SetupTab from './SetupTab';
import GeneticDatabasesTab from './GeneticDatabasesTab';
import SpeedTab from './SpeedTab';
import PageAccessTab from './PageAccessTab';
import { PageStateProvider, usePageState } from '../utils/pageState';
import styles from '../styles/AlphaPulldownTab.module.css';
import targetStyles from '../styles/TargetTab.module.css';
import { HelpIcon } from '../utils/help';

const NO_TARGETS = { projectId: null, project: null, list: [], readOnly: false, readOnlyReason: '', error: '' };

// usesTarget: shows the target selector. isOpen({ project, target }): the tab
// is greyed out (locked) until it returns true.
const TABS = [
  { key: 'library', label: 'Library', component: LibraryTab },
  { key: 'databases', label: 'Genetic databases', component: GeneticDatabasesTab },
  { key: 'target', label: 'Bait', usesTarget: true, component: TargetTab },
  {
    key: 'baits',
    label: 'Candidates',
    usesTarget: true,
    needsProject: true,
    component: CandidatesTab,
    lockedMessage: 'Confirm the bait first',
    isOpen: ({ target }) => !!target && target.status === 'confirmed'
  },
  {
    key: 'alphapulldown',
    label: 'AlphaPulldown',
    usesTarget: true,
    needsProject: true,
    component: ScreenTab,
    lockedMessage: 'Confirm the bait first',
    isOpen: ({ target }) => !!target && target.status === 'confirmed'
  },
  {
    key: 'modelling',
    label: 'Modelling (ABCFold)',
    usesTarget: true,
    needsProject: true,
    component: ModellingTab,
    lockedMessage: 'Confirm the bait first',
    isOpen: ({ target }) => !!target && target.status === 'confirmed'
  },
  {
    key: 'summary',
    label: 'Summary',
    usesTarget: true,
    needsProject: true,
    component: SummaryTab,
    lockedMessage: 'Confirm the bait first',
    isOpen: ({ target }) => !!target && target.status === 'confirmed'
  },
  { key: 'setup', label: 'Setup', component: SetupTab }
];

// The tabs core also controls (declared in module.manifest.json "pages").
const CORE_PAGES = ['baits'];

// Which of those the user may use, by core's page access: undefined while core
// has not answered, null where there is nothing to hide (or an older core).
function useCoreAccess(coreApi) {
  const { loading, pages } = coreApi.useModuleAccess('alphapulldown');
  return loading ? undefined : pages;
}

function useNoCoreAccess() {
  return null;
}

function useCorePages(coreApi) {
  // which one is used never changes while the module is mounted
  const useImpl = typeof coreApi.useModuleAccess === 'function' ? useCoreAccess : useNoCoreAccess;
  return useImpl(coreApi);
}

// Everything under the project tabs. `selection` is core's account of the open
// project tab.
function ProjectPage({ coreApi, selection, access, corePages, canManageUsers, canAdminister, userRoles }) {
  const { api } = coreApi;
  // The open project. While core reloads its list (ready false) the last one
  // stays, so nothing the user is doing is thrown away.
  const lastProject = useRef(null);
  if (selection.ready) lastProject.current = selection.projectId ? Number(selection.projectId) : null;
  const projectId = lastProject.current;

  // What the user last had open is remembered per user (see utils/pageState):
  // the tab and, per project, the target (core's ProjectTabs remembers the
  // project). A remembered item that no longer exists falls back without an
  // error.
  const [activeTab, setActiveTab] = usePageState('tab', null);
  const [chosenTargets, setChosenTargets] = usePageState('science-targets', {});
  const chosenRef = useRef(chosenTargets);
  chosenRef.current = chosenTargets;
  // The selected project's targets, kept with the project they belong to so
  // switching project never shows the previous project's targets.
  const [targetState, setTargetState] = useState(NO_TARGETS);
  const [targetId, setTargetId] = useState(NEW_TARGET);
  const [notice, setNotice] = useState('');

  // Reloads the selected project's targets and keeps the selection when it
  // still exists, otherwise selects `preferId` (a just-saved target), the
  // first target, or a new one.
  const loadTargets = useCallback((preferId) => {
    if (!projectId) return Promise.resolve();
    return api.get(`/alphapulldown/projects/${projectId}/targets`)
      .then(res => {
        const list = res.data.targets;
        setTargetState({ projectId, project: res.data.project, list, readOnly: res.data.readOnly, readOnlyReason: res.data.readOnlyReason || '', error: '' });
        setTargetId(prev => {
          if (preferId && list.some(t => t.id === preferId)) return preferId;
          // the user's own choice, or no target yet; not where nothing can be created
          if (prev === NEW_TARGET && !(res.data.readOnly && list.length > 0)) return NEW_TARGET;
          if (typeof prev === 'number' && list.some(t => t.id === prev)) return prev;
          return list.length > 0 ? list[0].id : NEW_TARGET;
        });
      })
      .catch(err => setTargetState({ ...NO_TARGETS, projectId, error: err.response?.data?.error || err.message }));
  }, [api, projectId]);

  useEffect(() => {
    // The target remembered for this project, if any; otherwise not chosen
    // yet: loadTargets picks the first target, or a new one.
    const remembered = chosenRef.current[projectId];
    setTargetId(remembered === NEW_TARGET || typeof remembered === 'number' ? remembered : null);
    setTargetState(NO_TARGETS);
    setNotice('');
    loadTargets();
  }, [loadTargets, projectId]);

  // Remember the chosen target (or "new target") for this project.
  useEffect(() => {
    if (projectId && targetId !== null && targetState.projectId === projectId) {
      setChosenTargets(prev => (prev[projectId] === targetId ? prev : { ...prev, [projectId]: targetId }));
    }
  }, [projectId, targetId, targetState.projectId, setChosenTargets]);

  // Something in the selected project changed (a target was saved or
  // confirmed): refresh the target list.
  const handleChanged = useCallback(() => { loadTargets(); }, [loadTargets]);

  // A new or deleted target also changes the count on the project's tab.
  const refreshTabs = selection.refresh;
  const handleTargetSaved = useCallback(id => {
    loadTargets(id);
    if (refreshTabs) refreshTabs();
  }, [loadTargets, refreshTabs]);

  function handleDeleteTarget(id) {
    return api.delete(`/alphapulldown/targets/${id}`).then(res => {
      setNotice(res.data?.itemWarning || '');
      setTargetId(null); // loadTargets then picks the first remaining target, or a new one
      if (refreshTabs) refreshTabs();
      return loadTargets();
    });
  }

  const visibleTabs = TABS.filter(
    tab => (canManageUsers || (access[tab.key] || []).some(role => userRoles.includes(role)))
      && !(corePages && CORE_PAGES.includes(tab.key) && !corePages.includes(tab.key))
  );
  if (canAdminister) visibleTabs.push({ key: 'speed', label: 'Speed statistics', component: SpeedTab });
  if (canManageUsers) visibleTabs.push({ key: 'page-access', label: 'Page Access', component: PageAccessTab });

  // The picked project, as the server described it for the caller (null until
  // that has arrived, and when it could not be read).
  const loaded = !!projectId && targetState.projectId === projectId;
  const currentProject = loaded ? targetState.project : null;
  const targets = targetState.projectId === projectId ? targetState.list : [];
  const currentTarget = typeof targetId === 'number' ? targets.find(t => t.id === targetId) || null : null;
  const isLocked = tab => !!tab.isOpen && !tab.isOpen({ project: currentProject, target: currentTarget });
  // The saved tab wins; with none, the first tab (Library) opens. A locked tab
  // cannot be the current one: it falls back to Bait, so choosing a bait that
  // is not confirmed yet does not throw the user out of the workflow.
  const requested = visibleTabs.find(t => t.key === activeTab);
  const fallback = (requested && visibleTabs.find(t => t.key === 'target')) || visibleTabs.find(t => !isLocked(t)) || visibleTabs[0];
  const currentTab = requested && !isLocked(requested) ? requested : fallback;
  if (!currentTab) return <div className={styles.loading}>You don&apos;t have access to any tab in this module.</div>;

  const ActiveComponent = currentTab.component;
  const needsProject = !!currentTab.needsProject;

  return (
    <div>
      {loaded && targetState.error && <p className={styles.error}>{targetState.error}</p>}
      {loaded && targetState.readOnlyReason && !(currentProject && currentProject.isTemplate) && <p className={styles.error}>{targetState.readOnlyReason}</p>}
      {notice && <p className={styles.error}>{notice}</p>}

      <div className={styles.tabBar}>
        {visibleTabs.map(tab => {
          const locked = isLocked(tab);
          const classes = [styles.tabButton, tab.key === currentTab.key ? styles.tabButtonActive : '', locked ? targetStyles.tabLocked : ''];
          return (
            <button
              key={tab.key}
              type="button"
              className={classes.filter(Boolean).join(' ')}
              onClick={() => { if (!locked) setActiveTab(tab.key); }}
              aria-disabled={locked}
              title={locked ? tab.lockedMessage : undefined}
            >
              {locked ? `${tab.label} (locked)` : tab.label}
            </button>
          );
        })}
        <HelpIcon page={currentTab.key} label={`Help on ${currentTab.label}`} />
      </div>

      <div className={styles.content}>
        {currentTab.usesTarget && currentProject && (targets.length > 0 || !targetState.readOnly) && (
          <TargetBar
            targets={targets}
            targetId={targetId}
            readOnly={targetState.readOnly}
            canCreate={!!selection.canCreate}
            onSelect={setTargetId}
            onDelete={handleDeleteTarget}
          />
        )}
        {(needsProject || currentTab.usesTarget) && !selection.ready && !projectId ? null : needsProject && !projectId ? (
          <div className={styles.empty}>Open a project tab above to begin.</div>
        ) : currentTab.usesTarget && projectId && !loaded ? (
          <div className={styles.loading}>Loading...</div>
        ) : (
          <ActiveComponent
            coreApi={coreApi}
            label={currentTab.label}
            project={currentProject}
            target={currentTarget}
            targetId={targetId}
            onChanged={handleChanged}
            onSaved={handleTargetSaved}
            selection={selection}
            canAdminister={canAdminister}
            onNavigate={setActiveTab}
          />
        )}
      </div>
    </div>
  );
}

function AlphaPulldownPages({ coreApi, userData }) {
  const { api, useRoles } = coreApi;
  const ProjectTabs = coreApi.ui && coreApi.ui.ProjectTabs;
  const { canManageUsers, roles: userRoles } = useRoles(userData);
  const [access, setAccess] = useState(null);
  const [canAdminister, setCanAdminister] = useState(null); // null: not answered yet
  const corePages = useCorePages(coreApi);

  useEffect(() => {
    api.get('/alphapulldown/can-administer')
      .then(() => setCanAdminister(true))
      .catch(() => setCanAdminister(false));
  }, [api]);

  useEffect(() => {
    api.get('/alphapulldown/page-access')
      .then(res => setAccess(res.data.access))
      .catch(() => setAccess({}));
  }, [api]);

  if (!ProjectTabs) return <p className={styles.error}>This MFF-core is too old for AlphaPulldown: project tabs need core 0.1.227 or later.</p>;
  if (access === null || canAdminister === null || corePages === undefined) return <div className={styles.loading}>Loading...</div>;
  return (
    <ProjectTabs rememberAs="alphapulldown.projects" moduleId="alphapulldown">
      {selection => <ProjectPage coreApi={coreApi} selection={selection} access={access} corePages={corePages} canManageUsers={canManageUsers} canAdminister={canAdminister} userRoles={userRoles} />}
    </ProjectTabs>
  );
}

function AlphaPulldownTab({ coreApi }) {
  const { userData } = coreApi.useAuth();
  const userId = userData && userData.user ? userData.user.id : null;
  return (
    <PageStateProvider coreApi={coreApi} userId={userId}>
      <AlphaPulldownPages coreApi={coreApi} userData={userData} />
    </PageStateProvider>
  );
}

export default AlphaPulldownTab;
