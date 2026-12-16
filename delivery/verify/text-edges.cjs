'use strict';

const { decodePng } = require('../../packages/verifier/png-diff.js');

// Both colours must be present within one physical pixel in the other frame.
// No translation, resizing, masking, or change to the original heatmap.
function neighbours(left, right, x, y, box) {
  const i = 4 * (y * left.width + x);
  for (let v = Math.max(y-1, box.top); v <= Math.min(y+1, box.bottom); v++) {
    for (let u = Math.max(x-1, box.left); u <= Math.min(x+1, box.right); u++) {
      const j = 4 * (v * right.width + u);
      let k = 0;
      while (k < 4 && Math.abs(left.pixels[i+k] - right.pixels[j+k]) <= 30) k++;
      if (k === 4) return true;
    }
  }
  return false;
}

function checkEdges({ irDoc, runtime, spec, heatmap, aligned, capture, scale, dpr }) {
  const root = irDoc.root.layout.boundingBox;
  const find = (node, id) => {
    if (node.id === id) return node;
    for (const child of node.children || []) {
      const match = find(child, id);
      if (match) return match;
    }
  };
  let ref, diff;
  for (const area of heatmap.regions) {
    const region = spec.regions.find(r => r.id === area.id);
    const id = region.textNodeId;
    // Hard per-region limits and unconfirmed OCR never receive a discount.
    if (!id || area.passed || region.maxDiffPercent !== undefined || area.diffPercent > 6 ||
        !Object.hasOwn(spec.bindings || {}, id)) continue;
    const expected = find(irDoc.root, id), actual = runtime.nodes[id];
    if (expected?.type !== 'Text' || expected.meta?.needsOcr || !expected.text?.content?.trim() ||
        actual?.visible !== true || actual.duplicate || expected.text.content !== actual.text) continue;
    const b = expected.layout.boundingBox;
    const x = b.x - root.x, y = b.y - root.y;
    if (Math.abs(actual.bounds.x/scale-x) > 2 || Math.abs(actual.bounds.y/scale-y) > 2) continue;
    const ratio = scale * dpr;
    const box = {
      left: Math.max(area.x, Math.floor(x*ratio)), top: Math.max(area.y, Math.floor(y*ratio)),
      right: Math.min(area.x+area.width, Math.ceil((x+b.width)*ratio))-1,
      bottom: Math.min(area.y+area.height, Math.ceil((y+b.height)*ratio))-1
    };
    ref ??= decodePng(aligned);
    diff ??= decodePng(heatmap.diffPngBuffer);
    let edges = 0;
    for (let v = box.top; v <= box.bottom; v++) for (let u = box.left; u <= box.right; u++) {
      const i = (v * diff.width + u) * 4;
      if (diff.pixels[i] === 255 && diff.pixels[i+1] === 45 && diff.pixels[i+2] === 85 &&
          neighbours(ref, capture, u, v, box) && neighbours(capture, ref, u, v, box)) edges++;
    }
    const retained = area.diffPixelCount - edges;
    area.edgeCheck = { algorithm:'verified-text@1', id, edges, residualPercent:Number((100*retained/area.pixelCount).toFixed(4)) };
    area.passed = 100*retained <= area.maxDiffPercent*area.pixelCount;
  }
}
module.exports = { checkEdges };
