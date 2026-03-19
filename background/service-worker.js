// background/service-worker.js

import { fullSync, syncToRemote, syncFromRemote } from '../lib/sync.js';
import { addSyncLog } from '../lib/db.js';

const ALARM_NAME = 'bookmark-nexus-sync';

// Setup alarm on install/startup
chrome.runtime.onInstalled.addListener(async () => {
  await setupSyncAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  await setupSyncAlarm();
});

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.sync.get({
      syncEnabled: false,
      syncInterval: 30,
      supabaseUrl: '',
      supabaseKey: ''
    }, resolve);
  });
}

async function setupSyncAlarm() {
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM_NAME);

  if (settings.syncEnabled && settings.supabaseUrl && settings.supabaseKey) {
    const intervalMinutes = Math.max(1, parseInt(settings.syncInterval) || 30);
    chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: intervalMinutes
    });
    console.log(`[BookmarkNexus] Sync alarm set for every ${intervalMinutes} minutes`);
  }
}

// Handle alarm
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    console.log('[BookmarkNexus] Auto-sync triggered');
    try {
      const result = await fullSync();
      console.log('[BookmarkNexus] Auto-sync result:', result);
    } catch (e) {
      console.error('[BookmarkNexus] Auto-sync failed:', e);
      await addSyncLog({ type: 'auto', success: false, error: e.message });
    }
  }
});

// Handle messages from popup/options
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch(err => {
    sendResponse({ success: false, error: err.message });
  });
  return true; // Keep channel open for async
});

async function handleMessage(message) {
  switch (message.action) {
    case 'MANUAL_SYNC':
      return await fullSync();

    case 'PUSH_SYNC':
      return await syncToRemote();

    case 'PULL_SYNC':
      return await syncFromRemote();

    case 'UPDATE_ALARM':
      await setupSyncAlarm();
      return { success: true };

    case 'GET_ALARM_STATUS': {
      const alarm = await chrome.alarms.get(ALARM_NAME);
      return { alarm };
    }

    default:
      return { success: false, error: 'Unknown action' };
  }
}

// Listen for bookmark changes to flag pending sync
chrome.bookmarks.onCreated.addListener(async (id, bookmark) => {
  // Browser bookmark created - could trigger import
  const settings = await getSettings();
  if (settings.autoImportBrowserBookmarks) {
    // Optionally auto-import
  }
});
