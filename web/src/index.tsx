import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import './styles/tokens.css';
import './styles/components.css';
import type { Project, WorkbenchViewDeps } from './types';
import { FactoryPanel } from './components/FactoryPanel';
import { HomeView } from './views/HomeView';
import { PlanView } from './views/PlanView';
import { TestsView } from './views/TestsView';
import { ArchiveView } from './views/ArchiveView';

const roots = new WeakMap<HTMLElement, Root>();

function mountView(container: HTMLElement | null, node: React.ReactElement) {
  if (!container) return;
  let root = roots.get(container);
  if (!root) {
    container.replaceChildren();
    root = createRoot(container);
    roots.set(container, root);
  }
  root.render(node);
}

let langVersion = 0;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('devbaton:langchange', () => {
    langVersion += 1;
    for (const fn of listeners) fn();
  });
}

function subscribeLang(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function renderFactoryPreview(container:HTMLElement|null,visible:boolean,projects:Project[],go:WorkbenchViewDeps['go']) {
  if(!container || (!visible && !roots.has(container)))return;
  mountView(container,visible?<FactoryPanel projects={projects} choose={id=>go(id?'factory':'home',id)}
    close={()=>go('home','')}/>:<></>);
}

export function createHomeView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('homeContent'),
      <HomeView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('projectHome')?.hidden) paint();
  });
  return {
    render(project: Project) {
      currentProject = project;
      renderNonce += 1;
      paint();
    }
  };
}

export function createPlanView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  let pollEnabled = true;

  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('planContent'),
      <PlanView key={currentProject.id}
        project={currentProject}
        deps={deps}
        renderNonce={renderNonce}
        pollEnabled={pollEnabled}
        langVersion={langVersion}
      />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('planPage')?.hidden) paint();
  });

  return {
    render(project: Project) {
      currentProject = project;
      pollEnabled = true;
      renderNonce += 1;
      paint();
    },
    stopPoll() {
      if (!pollEnabled) return;
      pollEnabled = false;
      if (currentProject) paint();
    }
  };
}

export function createTestsView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('deliveryContent'),
      <TestsView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('testsPage')?.hidden) paint();
  });
  return {
    render(project: Project | null) {
      currentProject = project;
      renderNonce += 1;
      if (!project) {
        mountView(
          deps.$('deliveryContent'),
          <TestsView project={null} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
        );
        return;
      }
      paint();
    }
  };
}

export function createArchiveView(deps: WorkbenchViewDeps) {
  let currentProject: Project | null = null;
  let renderNonce = 0;
  const paint = () => {
    if (!currentProject) return;
    mountView(
      deps.$('archiveContent'),
      <ArchiveView key={currentProject.id} project={currentProject} deps={deps} renderNonce={renderNonce} langVersion={langVersion} />
    );
  };
  subscribeLang(() => {
    if (currentProject && !deps.$('archivePage')?.hidden) paint();
  });
  return {
    render(project: Project | null) {
      currentProject = project;
      renderNonce += 1;
      if (!project) return;
      paint();
    }
  };
}
