'use strict';

function createGenericDescriptor(id, extra = {}) {
  return {
    id,
    label: extra.label || id.toUpperCase(),
    supportsUiVisual: extra.supportsUiVisual ?? false,
    supportsFunctionalTest: extra.supportsFunctionalTest ?? true,
    defaultLanguageRule: extra.defaultLanguageRule || 'Follow existing project language, module boundary, and automated test conventions.',
    uiDriver: extra.uiDriver || 'cli_api',
    componentStrategy(behavior) {
      if (behavior?.ui?.kind === 'none') return 'contract_and_integration_test';
      return extra.componentStrategy || 'adapter_harness';
    },
    planChecks(spec = {}) {
      return {
        visual: extra.supportsUiVisual ? spec.visual !== false : false,
        functional: spec.functional !== false,
        quality: spec.quality !== false,
      };
    },
  };
}

const GENERIC_PLATFORM = createGenericDescriptor('generic', {
  label: 'Backend / Service / CLI',
  supportsUiVisual: false,
  uiDriver: 'http_or_db_probe',
  defaultLanguageRule: 'Use service/API contract boundaries, schema migrations, and deterministic integration tests.',
});

module.exports = {
  createGenericDescriptor,
  GENERIC_PLATFORM,
};
