'use strict';

module.exports = {
  id: 'web',
  label: 'Web Frontend',
  supportsUiVisual: true,
  supportsFunctionalTest: true,
  defaultLanguageRule: 'Use React/TypeScript/CSS conventions configured in the repository and preserve stable data-testid selectors.',
  uiDriver: 'playwright',
  componentStrategy(behavior) {
    if (behavior?.ui?.kind === 'component') return 'isolated_fixture_and_page_integration';
    return 'route_level_e2e';
  },
  planChecks(spec = {}) {
    return {
      visual: spec.visual !== false,
      functional: spec.functional !== false,
      quality: spec.quality !== false,
    };
  },
};
