'use strict';

module.exports = {
  id: 'arkui',
  label: 'HarmonyOS ArkUI',
  supportsUiVisual: true,
  supportsFunctionalTest: true,
  defaultLanguageRule: 'Follow ArkTS / ArkUI declarative component conventions (.ets), preserve explicit .id(...) test anchors, and respect OpenHarmony API types.',
  uiDriver: 'hdc_uitest',
  componentStrategy(behavior) {
    if (behavior?.ui?.kind === 'component') return 'isolated_ets_preview_and_ability_mount';
    return 'ability_page_uitest';
  },
  planChecks(spec = {}) {
    return {
      visual: spec.visual !== false,
      functional: spec.functional !== false,
      arkuiBuild: spec.arkuiBuild !== false,
      quality: spec.quality !== false,
    };
  },
};
