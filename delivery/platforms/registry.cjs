'use strict';

const webAdapter = require('./web.cjs');
const arkuiAdapter = require('./arkui.cjs');
const { createGenericDescriptor, GENERIC_PLATFORM } = require('./generic.cjs');

const BUILTIN_ADAPTERS = new Map([
  ['web', webAdapter],
  ['arkui', arkuiAdapter],
  ['generic', GENERIC_PLATFORM],
  ['android', createGenericDescriptor('android', { label: 'Android', supportsUiVisual: true, uiDriver: 'adb_uiautomator' })],
  ['ios', createGenericDescriptor('ios', { label: 'iOS', supportsUiVisual: true, uiDriver: 'xcuitest' })],
  ['qt', createGenericDescriptor('qt', { label: 'Qt / Desktop', supportsUiVisual: true, uiDriver: 'qt_testlib' })],
]);

function getPlatformAdapter(platform = 'web') {
  const key = String(platform || 'web').trim().toLowerCase();
  return BUILTIN_ADAPTERS.get(key) || BUILTIN_ADAPTERS.get('generic');
}

function listPlatforms() {
  return [...BUILTIN_ADAPTERS.values()].map(({ id, label, supportsUiVisual, supportsFunctionalTest, uiDriver }) => ({
    id,
    label,
    supportsUiVisual,
    supportsFunctionalTest,
    uiDriver,
  }));
}

module.exports = {
  getPlatformAdapter,
  listPlatforms,
};
