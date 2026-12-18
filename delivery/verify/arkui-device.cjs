'use strict';

const {requireThat}=require('../protocol.cjs');

// A target declaration selects diagnostics and evidence labels, never privileges.
function deviceProfile(spec) {
  const system=spec.system===undefined?'openharmony':spec.system;
  requireThat(system==='openharmony'||system==='harmonyos','设备系统应为 openharmony 或 harmonyos');
  return {system,name:system==='harmonyos'?'HarmonyOS':'OpenHarmony'};
}
module.exports={deviceProfile};
