'use strict';
importScripts('sources.js');

let justOpened = 0, queued, opening = false;
async function openCollector(source) {
  // The first window may still be registering its listener on a rapid second click.
  let existing;
  for (let i = 0; i < 12; i++) {
    try { existing = await chrome.runtime.sendMessage({ type: 'collect', source }); } catch { /* no window yet */ }
    if (existing || Date.now() - justOpened > 1200) break;
    await new Promise(resolve => setTimeout(resolve, 90));
  }
  if (existing?.windowId !== undefined) {
    try {
      await chrome.windows.update(existing.windowId, { state: 'normal', focused: true });
      return;
    } catch { /* closed between the reply and the focus request */ }
  }
  const url = chrome.runtime.getURL('popup.html') + '#' + encodeURIComponent(JSON.stringify(source));
  try {
    await chrome.windows.create({ url, type: 'popup', width: 454, height: 738, focused: true });
  } catch {
    await chrome.tabs.create({ url });
  }
  justOpened = Date.now();
}

// A click or the action shortcut is the only trigger. No tab-change listeners.
chrome.action.onClicked.addListener(async tab => {
  queued = InboxSource.inspect(tab);
  if (opening) return;
  opening = true;
  try {
    while (queued) {
      const source = queued;
      queued = undefined;
      try {
        await openCollector(source);
        await chrome.action.setBadgeText({ text: '' });
      } catch {
        await chrome.action.setBadgeText({ text: '!' });
      }
    }
  } finally { opening = false; }
});
