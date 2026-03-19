// options/options.js

import {
  openDB, exportAllData, getAllBookmarks, saveBookmark,
  getAllFolders, saveFolder, getAllTags, saveTag, setTagsForBookmark,
  getRecentSyncLogs
} from '../lib/db.js';
import { getSupabaseClient, SUPABASE_SCHEMA } from '../lib/supabase.js';
import { importBrowserBookmarks } from '../lib/sync.js';

const $ = id => document.getElementById(id);

// ---- NAV ----
function initNav() {
  document.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const section = link.dataset.section;
      document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
      document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
      link.classList.add('active');
      $(`section-${section}`)?.classList.add('active');

      if (section === 'sync-log') loadSyncLog();
      if (section === 'schema') loadSchema();
    });
  });
}

// ---- SETTINGS ----
async function loadSettings() {
  return new Promise(resolve => {
    chrome.storage.sync.get({
      supabaseUrl: '',
      supabaseKey: '',
      syncEnabled: false,
      syncInterval: '30'
    }, resolve);
  });
}

async function saveSettings(partial) {
  return new Promise(resolve => {
    chrome.storage.sync.set(partial, resolve);
  });
}

// ---- SUPABASE SECTION ----
async function initSupabaseSection() {
  const settings = await loadSettings();
  $('supabase-url').value = settings.supabaseUrl || '';
  $('supabase-key').value = settings.supabaseKey || '';

  updateConnectionStatus(settings);

  $('btn-save-supabase').addEventListener('click', async () => {
    const url = $('supabase-url').value.trim();
    const key = $('supabase-key').value.trim();
    await saveSettings({ supabaseUrl: url, supabaseKey: key });
    await chrome.runtime.sendMessage({ action: 'UPDATE_ALARM' });
    showAlert('connection-alert', 'Settings saved.', 'success');
    updateConnectionStatus({ supabaseUrl: url, supabaseKey: key });
  });

  $('btn-test-connection').addEventListener('click', async () => {
    const url = $('supabase-url').value.trim();
    const key = $('supabase-key').value.trim();
    if (!url || !key) {
      showAlert('connection-alert', 'Please enter Supabase URL and key first.', 'error');
      return;
    }
    showAlert('connection-alert', 'Testing connection...', 'info');
    const client = new (await import('../lib/supabase.js')).SupabaseClient(url, key);
    const result = await client.testConnection();
    if (result.ok) {
      showAlert('connection-alert', '✓ Connection successful! Tables are accessible.', 'success');
      $('conn-status').textContent = 'Connected';
      $('conn-status').className = 'status-value good';
    } else {
      showAlert('connection-alert', `✗ Connection failed: ${result.error}`, 'error');
      $('conn-status').textContent = 'Failed';
      $('conn-status').className = 'status-value bad';
    }
  });
}

async function updateConnectionStatus(settings) {
  const statusEl = $('conn-status');
  const lastSyncEl = $('last-sync');
  const nextSyncEl = $('next-sync');

  if (!settings.supabaseUrl || !settings.supabaseKey) {
    statusEl.textContent = 'Not configured';
    statusEl.className = 'status-value';
  } else {
    statusEl.textContent = 'Configured';
    statusEl.className = 'status-value good';
  }

  const logs = await getRecentSyncLogs(1);
  if (logs.length) {
    lastSyncEl.textContent = new Date(logs[0].timestamp).toLocaleString();
  }

  const alarm = await chrome.runtime.sendMessage({ action: 'GET_ALARM_STATUS' });
  if (alarm?.alarm) {
    nextSyncEl.textContent = new Date(alarm.alarm.scheduledTime).toLocaleString();
  } else {
    nextSyncEl.textContent = 'Disabled';
  }
}

// ---- SYNC SECTION ----
async function initSyncSection() {
  const settings = await loadSettings();
  $('sync-enabled').checked = settings.syncEnabled;
  $('sync-interval').value = settings.syncInterval || '30';

  $('btn-save-sync').addEventListener('click', async () => {
    const enabled = $('sync-enabled').checked;
    const interval = $('sync-interval').value;
    await saveSettings({ syncEnabled: enabled, syncInterval: interval });
    await chrome.runtime.sendMessage({ action: 'UPDATE_ALARM' });
    showAlert('sync-alert', 'Sync settings saved.', 'success');
  });

  $('btn-push').addEventListener('click', async () => {
    showAlert('sync-alert', 'Pushing to remote...', 'info');
    const result = await chrome.runtime.sendMessage({ action: 'PUSH_SYNC' });
    if (result.success) {
      const d = result.details || {};
      showAlert('sync-alert', `✓ Push complete — folders: ${d.folders?.synced||0}, bookmarks: ${d.bookmarks?.synced||0}`, 'success');
    } else {
      const err = result.firstError || result.error || 'Unknown error';
      showAlert('sync-alert', `✗ Push failed: ${err}`, 'error');
    }
  });

  $('btn-pull').addEventListener('click', async () => {
    showAlert('sync-alert', 'Pulling from remote...', 'info');
    const result = await chrome.runtime.sendMessage({ action: 'PULL_SYNC' });
    if (result.success) {
      showAlert('sync-alert', `✓ Pull complete — ${result.details?.bookmarks||0} bookmarks, ${result.details?.folders||0} folders`, 'success');
    } else {
      showAlert('sync-alert', `✗ Pull failed: ${result.error || 'Unknown error'}`, 'error');
    }
  });

  $('btn-full-sync').addEventListener('click', async () => {
    showAlert('sync-alert', 'Running full sync...', 'info');
    const result = await chrome.runtime.sendMessage({ action: 'MANUAL_SYNC' });
    const pushOk = result?.push?.success;
    const pullOk = result?.pull?.success;
    if (pushOk && pullOk) {
      const d = result.push.details || {};
      const bmSynced = (d.bookmarks?.synced || 0) + (d.bookmarks?.deleted || 0);
      const folderSynced = (d.folders?.synced || 0);
      showAlert('sync-alert', `✓ Full sync complete. ${folderSynced} folders, ${bmSynced} bookmarks pushed; ${result.pull.details?.bookmarks || 0} bookmarks pulled.`, 'success');
    } else {
      const err = result?.push?.firstError || result?.push?.error || result?.pull?.error || 'Unknown error';
      showAlert('sync-alert', `✗ Sync failed: ${err}`, 'error');
    }
  });

  $('btn-import-browser').addEventListener('click', async () => {
    showAlert('import-alert', 'Importing browser bookmarks...', 'info');
    try {
      await openDB();
      const count = await importBrowserBookmarks();
      showAlert('import-alert', `✓ Imported ${count} bookmarks from browser.`, 'success');
    } catch (e) {
      showAlert('import-alert', `✗ Import failed: ${e.message}`, 'error');
    }
  });
}

// ---- IMPORT/EXPORT SECTION ----
async function initImportExportSection() {
  $('btn-export-json').addEventListener('click', async () => {
    await openDB();
    const data = await exportAllData();
    if (!$('export-tags').checked) delete data.tags;
    if (!$('export-folders').checked) delete data.folders;

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bookmark-nexus-export-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  $('btn-export-html').addEventListener('click', async () => {
    await openDB();
    const data = await exportAllData();
    const html = generateHTMLBookmarks(data);
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bookmarks-${new Date().toISOString().split('T')[0]}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  $('btn-import-json').addEventListener('click', async () => {
    const file = $('import-file').files[0];
    if (!file) {
      showAlert('import-json-alert', 'Please select a JSON file first.', 'error');
      return;
    }

    try {
      const text = await file.text();
      const data = JSON.parse(text);
      await openDB();

      // Import folders
      let folderCount = 0, bmCount = 0, tagCount = 0;
      if (data.folders) {
        for (const folder of data.folders) {
          await saveFolder({ ...folder, syncStatus: 'pending' });
          folderCount++;
        }
      }
      if (data.tags) {
        for (const tag of data.tags) {
          await saveTag({ ...tag, syncStatus: 'pending' });
          tagCount++;
        }
      }
      if (data.bookmarks) {
        for (const bm of data.bookmarks) {
          const tags = bm.tags || [];
          const clean = { ...bm, syncStatus: 'pending' };
          delete clean.tags;
          await saveBookmark(clean);
          if (tags.length) await setTagsForBookmark(bm.id, tags);
          bmCount++;
        }
      }

      showAlert('import-json-alert',
        `✓ Imported ${bmCount} bookmarks, ${folderCount} folders, ${tagCount} tags.`, 'success');
    } catch (e) {
      showAlert('import-json-alert', `✗ Import failed: ${e.message}`, 'error');
    }
  });
}

function generateHTMLBookmarks(data) {
  const folderMap = {};
  (data.folders || []).forEach(f => { folderMap[f.id] = f; });

  let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>\n`;

  const bookmarksByFolder = {};
  (data.bookmarks || []).forEach(bm => {
    const key = bm.folderId || '__root__';
    if (!bookmarksByFolder[key]) bookmarksByFolder[key] = [];
    bookmarksByFolder[key].push(bm);
  });

  const renderFolder = (folderId, depth) => {
    const indent = '    '.repeat(depth);
    const folder = folderMap[folderId];
    if (folder) {
      html += `${indent}<DT><H3>${escapeHTML(folder.name)}</H3>\n${indent}<DL><p>\n`;
    }

    const bms = bookmarksByFolder[folderId] || [];
    for (const bm of bms) {
      const addDate = bm.createdAt ? Math.floor(new Date(bm.createdAt) / 1000) : '';
      html += `${indent}    <DT><A HREF="${escapeHTML(bm.url)}" ADD_DATE="${addDate}">${escapeHTML(bm.title)}</A>\n`;
    }

    // Child folders
    const children = (data.folders || []).filter(f => f.parentId === folderId);
    for (const child of children) {
      renderFolder(child.id, depth + 1);
    }

    if (folder) {
      html += `${indent}</DL><p>\n`;
    }
  };

  // Root bookmarks
  const rootBMs = bookmarksByFolder['__root__'] || [];
  for (const bm of rootBMs) {
    const addDate = bm.createdAt ? Math.floor(new Date(bm.createdAt) / 1000) : '';
    html += `    <DT><A HREF="${escapeHTML(bm.url)}" ADD_DATE="${addDate}">${escapeHTML(bm.title)}</A>\n`;
  }

  // Root folders
  const rootFolders = (data.folders || []).filter(f => !f.parentId);
  for (const folder of rootFolders) {
    renderFolder(folder.id, 1);
  }

  html += '</DL><p>\n';
  return html;
}

function escapeHTML(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---- SYNC LOG ----
async function loadSyncLog() {
  await openDB();
  const logs = await getRecentSyncLogs(20);
  const list = $('log-list');

  if (logs.length === 0) {
    list.innerHTML = '<div class="log-empty">No sync history yet.</div>';
    return;
  }

  list.innerHTML = '';
  for (const log of logs) {
    const entry = document.createElement('div');
    entry.className = 'log-entry';

    const dot = document.createElement('div');
    dot.className = 'log-dot ' + (log.success ? 'success' : 'error');

    const content = document.createElement('div');
    content.className = 'log-content';

    const time = document.createElement('div');
    time.className = 'log-time';
    time.textContent = new Date(log.timestamp).toLocaleString();

    const desc = document.createElement('div');
    desc.className = 'log-desc';
    desc.textContent = `${log.type || 'sync'} — ${log.success ? 'Success' : 'Failed'}`;

    content.appendChild(time);
    content.appendChild(desc);

    if (log.details && Object.keys(log.details).length) {
      const detail = document.createElement('div');
      detail.className = 'log-detail';
      // Format details nicely instead of raw JSON
      if (typeof log.details === 'object' && log.details.folders) {
        const d = log.details;
        if (log.type === 'push') {
          detail.textContent = `folders: ${d.folders?.synced||0} synced, ${d.folders?.errors||0} err | bookmarks: ${d.bookmarks?.synced||0} synced, ${d.bookmarks?.errors||0} err`;
        } else {
          detail.textContent = `${d.folders||0} folders, ${d.tags||0} tags, ${d.bookmarks||0} bookmarks`;
        }
      } else {
        detail.textContent = JSON.stringify(log.details);
      }
      content.appendChild(detail);
    }
    const errMsg = log.firstError || log.error;
    if (errMsg) {
      const err = document.createElement('div');
      err.className = 'log-detail';
      err.style.color = 'var(--danger)';
      err.textContent = errMsg;
      content.appendChild(err);
    }

    entry.appendChild(dot);
    entry.appendChild(content);
    list.appendChild(entry);
  }
}

// ---- SCHEMA ----
async function loadSchema() {
  $('schema-block').textContent = SUPABASE_SCHEMA;
}

// ---- HELPERS ----
function showAlert(id, msg, type) {
  const el = $(id);
  el.textContent = msg;
  el.className = 'alert ' + type;
  el.style.display = 'block';
  if (type === 'success') {
    setTimeout(() => { el.style.display = 'none'; }, 4000);
  }
}

// ---- EVENTS ----
function bindEvents() {
  $('btn-refresh-log').addEventListener('click', loadSyncLog);

  $('btn-copy-schema').addEventListener('click', () => {
    navigator.clipboard.writeText(SUPABASE_SCHEMA).then(() => {
      $('btn-copy-schema').textContent = 'Copied!';
      setTimeout(() => { $('btn-copy-schema').textContent = 'Copy'; }, 2000);
    });
  });
}

// ---- INIT ----
async function init() {
  await openDB();
  initNav();
  bindEvents();
  await initSupabaseSection();
  await initSyncSection();
  await initImportExportSection();
}

init().catch(console.error);
