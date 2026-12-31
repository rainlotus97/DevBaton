const fs = require('node:fs');

const installShell = 'npx playwright-core install chromium-headless-shell';

function candidates(executablePath, platform) {
  if (executablePath) return [{ headless: true, executablePath }];
  // No channel + headless selects Playwright's standalone chromium-headless-shell.
  // Even a headless system .app can register with the macOS Dock.
  const options = [{ headless: true }];
  if (platform !== 'darwin') options.push({ headless: true, channel: 'msedge' }, { headless: true, channel: 'chrome' });
  return options;
}

async function launchBrowser(chromium, executablePath, platform = process.platform) {
  let failure;
  for (const options of candidates(executablePath, platform)) {
    try { return await chromium.launch(options); }
    catch (error) { failure ??= error; }
  }
  const hint = executablePath ? '请检查 browserExecutable' : '请检查无头内核，安装命令为 ' + installShell;
  throw new Error('Failed to launch Chromium. ' + hint + '\n' + failure.message, { cause: failure });
}

function browserAvailable(executablePath, platform = process.platform) {
  // chromium.executablePath() points at full Chromium, even on shell-only installs.
  // Use the installed Playwright version's own paths, including PLAYWRIGHT_BROWSERS_PATH.
  return candidates(executablePath, platform).some(options => {
    const file = options.executablePath || require('playwright-core/lib/coreBundle').registry.registry
      .findExecutable(options.channel || 'chromium-headless-shell')?.executablePath();
    if (!file) return false;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
}

// Owned by one sequential check loop. Pages and storage are never shared.
function createBrowserSession(chromium) {
  let current, path;
  async function close() {
    const browser = current;
    current = undefined;
    if (browser?.isConnected()) await browser.close();
  }
  async function get(executablePath) {
    if (current?.isConnected() && path === executablePath) return current;
    await close();
    current = await launchBrowser(chromium || require('playwright-core').chromium, executablePath);
    path = executablePath;
    return current;
  }
  return { get, close };
}

module.exports = { launchBrowser, browserAvailable, installShell, createBrowserSession };
