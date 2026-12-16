// Run with: node fixtures/design-v3/benchmark.cjs
// Print to stdout. Update the checked-in reference only after inspecting changes.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { launchBrowser, parseSvgAndCaptureGroundTruth, verifySvgFixtureWithPlaywright } = require('../../packages/verifier/playwright-collector');
const { hash, json } = require('../../delivery/protocol.cjs');
const { summary, region, tokenEstimate, textPage } = require('../../packages/ir2-core/design-context');
const { emitCompactBlueprint } = require('../../packages/emitters/handoff-emitter');
const cases = require('./labels.cjs');

async function benchmark(browser) {
  const report = { schema: 'design/3', browser: browser.version(), platform: process.platform,
    note: 'Estimated tokens use the same heuristic on minified JSON. No provider usage is implied.',
    fixtures: [], labels: { synthetic: cases.length, text: [0, 0], controls: [0, 0], semantics: [0, 0], issues: [] } };
  for (const file of ['collapsible-settings.svg','horizontal-status-bar.svg','responsive-dashboard.svg','ship-card.svg']) {
    const svg = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const { irDoc: ir, groundTruthPng } = await parseSvgAndCaptureGroundTruth(browser, svg);
    const check = await verifySvgFixtureWithPlaywright(browser, file, svg);
    const referenceHtml = {
      geometry: check.fidelity.geometryScore, pixelMatch: check.fidelity.pixelDiff?.global?.matchRatio,
      adaptive: check.adaptive.passed, stress: check.stress.passed, states: check.states.passed,
      driftIds: check.fidelity.geometryDrifts.map(row => row.id)
    };
    const blueprint = JSON.stringify(emitCompactBlueprint(ir));
    const page = JSON.stringify(summary(ir));
    const component = JSON.stringify(region(ir, ir.root.id));
    const first = textPage(component, 0, 1500);
    report.fixtures.push({ file, referenceHtml, svgSha256: hash(svg), irSha256: hash(json(ir)), pngSha256: hash(groundTruthPng),
      svgBytes: Buffer.byteLength(svg), irBytes: Buffer.byteLength(json(ir)), blueprintBytes: Buffer.byteLength(blueprint),
      summaryBytes: Buffer.byteLength(page), blueprintEstimate: tokenEstimate(blueprint),
      summaryEstimate: tokenEstimate(page), componentEstimate: tokenEstimate(component),
      firstComponentPageEstimate: tokenEstimate(first.text), paginated: first.next !== null });
  }
  const tally = report.labels;
  for (const { name, svg, texts, role, source } of cases) {
    const { irDoc } = await parseSvgAndCaptureGroundTruth(browser, svg);
    const page = summary(irDoc);
    if (source && irDoc.meta.sourcePlatform !== source) tally.issues.push({ name, source });
    for (const value of texts) {
      tally.text[1]++;
      if (page.facts.text.includes(value)) tally.text[0]++;
      else tally.issues.push({ name, missing: value, actual: page.facts.text });
    }
    if (role) {
      const scores = ['button', 'switch'].includes(role) ? tally.controls : tally.semantics;
      scores[1]++;
      if (page.inferred.roles.some(([, kind]) => kind === role)) scores[0]++;
      else tally.issues.push({ name, role, actual: page.inferred.roles });
    }
  }
  return report;
}

if (require.main === module) {
  launchBrowser(chromium).then(async browser => {
    try {
      const report = await benchmark(browser);
      console.log(JSON.stringify(report, null, 2));
      if (report.labels.issues.length) process.exitCode = 1;
    } finally { await browser.close(); }
  }).catch(err => { console.error(err); process.exitCode = 1; });
}
module.exports = { benchmark };
