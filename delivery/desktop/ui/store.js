// Shared workbench state with project/view generation guards against stale async responses.
export function createStore() {
  const state = {
    project: null,
    projectInfo: null,
    view: 'home',
    epoch: 0,
    planSelection: null, // { kind: 'brief'|'draft'|'run'|'tickets', id, version }
    archiveFilter: { kind: 'all', status: '', query: '', selected: null }
  };

  function nextEpoch() {
    state.epoch += 1;
    return state.epoch;
  }

  function setProject(project) {
    if (state.project?.id !== project?.id) {
      state.projectInfo = null;
      state.planSelection = null;
      state.archiveFilter = { kind: 'all', status: '', query: '', selected: null };
    }
    state.project = project || null;
  }

  return { state, nextEpoch, setProject };
}
