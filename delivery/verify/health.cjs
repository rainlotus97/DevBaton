'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { decodePng } = require('../../packages/verifier/png-diff.js');

// A dark theme or a mostly white canvas is normal. Only investigate a
// completely flat screen while an on-screen control is reported visible.
function flatScreen(bytes) {
  if (!bytes || bytes.length > 128 * 1024) return;
  const { pixels } = decodePng(bytes);
  const channel = pixels[0];
  if (channel > 12 && channel < 243) return;
  for (let i=0; i<pixels.length; i+=4) {
    if (pixels[i] !== channel || pixels[i+1] !== channel || pixels[i+2] !== channel || pixels[i+3] !== 255) return;
  }
  return channel < 128 ? '黑屏' : '白屏';
}

// Reuse the checkpoint. Only a suspect frame pays for resampling. Never
// click again here (the original action may already have changed state).
async function screenHealth(page, step, detail, first, screenshot, signal, log) {
  const color = flatScreen(first);
  if (!color || !detail.control?.visible) return;
  const locator = page.getByTestId(step.testId);
  const obstructed = () => locator.evaluateAll(nodes => {
    if (nodes.length !== 1) return false;
    const target = nodes[0];
    const r = target.getBoundingClientRect();
    const x = (r.left + r.right)/2, y = (r.top + r.bottom)/2;
    if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return false;
    const top = document.elementFromPoint(x,y);
    return top && !target.contains(top) && !top.contains(target);
  });
  for (let i=1; i<=3; i++) {
    if (i>1) {
      await delay(200, undefined, {signal});
      if (flatScreen(await screenshot()) !== color) {
        log('screen recovered',true);
        return;
      }
    }
    if (!await obstructed()) return;
    log('screen ' + color + ' ' + i + '/3 ' + step.testId + ' 遮挡',true);
  }
  const observed = '连续 3 次' + color + '且目标控件被遮挡，请核对页面和渲染环境';
  throw Object.assign(new Error(observed),{category:'HEALTH_SCREEN',observed,detail});
}

module.exports = {flatScreen,screenHealth};
