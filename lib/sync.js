// lib/sync.js - Sync manager for local <-> Supabase

import {
  getAllBookmarks, getAllFolders, getAllTags,
  saveBookmark, saveFolder, saveTag,
  getTagsForBookmark, setTagsForBookmark,
  getPendingItems, markSynced,
  addSyncLog, openDB
} from './db.js';
import { getSupabaseClient } from './supabase.js';

async function getSettings() {
  return new Promise(resolve => {
    chrome.storage.sync.get(['supabaseUrl', 'supabaseKey', 'syncInterval', 'syncEnabled'], resolve);
  });
}

// ---- PUSH (local → remote) ----
export async function syncToRemote() {
  const settings = await getSettings();
  const client = getSupabaseClient(settings);
  if (!client) {
    return { success: false, error: 'Supabase not configured — add URL and key in Settings → Database' };
  }

  const log = { type: 'push', success: false, details: {}, firstError: null };

  try {
    await openDB();
    const pending = await getPendingItems();

    const toUpsert = { folders: [], tags: [], bookmarks: [] };
    const toDelete = { folders: [], tags: [], bookmarks: [] };

    for (const f of pending.folders) {
      (f.syncStatus === 'deleted' ? toDelete.folders : toUpsert.folders).push(f);
    }
    for (const t of pending.tags) {
      (t.syncStatus === 'deleted' ? toDelete.tags : toUpsert.tags).push(t);
    }
    for (const b of pending.bookmarks) {
      (b.syncStatus === 'deleted' ? toDelete.bookmarks : toUpsert.bookmarks).push(b);
    }

    const details = {
      folders: { synced: 0, deleted: 0, errors: 0 },
      tags: { synced: 0, deleted: 0, errors: 0 },
      bookmarks: { synced: 0, deleted: 0, errors: 0 }
    };

    // -- FOLDERS
    if (toUpsert.folders.length > 0) {
      try {
        await client.upsertFolders(toUpsert.folders);
        for (const f of toUpsert.folders) await markSynced('folder', f.id);
        details.folders.synced = toUpsert.folders.length;
      } catch (e) {
        details.folders.errors = toUpsert.folders.length;
        if (!log.firstError) log.firstError = 'Folders: ' + e.message;
      }
    }
    for (const f of toDelete.folders) {
      try {
        await client.deleteFolder(f.id);
        details.folders.deleted++;
      } catch (e) {
        details.folders.errors++;
        if (!log.firstError) log.firstError = 'Delete folder: ' + e.message;
      }
    }

    // -- TAGS
    if (toUpsert.tags.length > 0) {
      try {
        await client.upsertTags(toUpsert.tags);
        for (const t of toUpsert.tags) await markSynced('tag', t.id);
        details.tags.synced = toUpsert.tags.length;
      } catch (e) {
        details.tags.errors = toUpsert.tags.length;
        if (!log.firstError) log.firstError = 'Tags: ' + e.message;
      }
    }
    for (const t of toDelete.tags) {
      try {
        await client.deleteTag(t.id);
        details.tags.deleted++;
      } catch (e) {
        details.tags.errors++;
        if (!log.firstError) log.firstError = 'Delete tag: ' + e.message;
      }
    }

    // -- BOOKMARKS
    if (toUpsert.bookmarks.length > 0) {
      try {
        await client.upsertBookmarks(toUpsert.bookmarks);
        details.bookmarks.synced = toUpsert.bookmarks.length;

        // Build bookmark_tags pairs for all synced bookmarks
        const pairs = [];
        for (const bm of toUpsert.bookmarks) {
          const tags = await getTagsForBookmark(bm.id);
          for (const tag of tags) {
            pairs.push({ bookmark_id: bm.id, tag_id: tag.id });
          }
        }
        if (pairs.length > 0) {
          await client.replaceAllBookmarkTags(pairs);
        }

        for (const bm of toUpsert.bookmarks) await markSynced('bookmark', bm.id);
      } catch (e) {
        details.bookmarks.errors = toUpsert.bookmarks.length;
        if (!log.firstError) log.firstError = 'Bookmarks: ' + e.message;
      }
    }
    for (const bm of toDelete.bookmarks) {
      try {
        await client.deleteBookmark(bm.id);
        details.bookmarks.deleted++;
      } catch (e) {
        details.bookmarks.errors++;
        if (!log.firstError) log.firstError = 'Delete bookmark: ' + e.message;
      }
    }

    log.details = details;
    const totalErrors = details.folders.errors + details.tags.errors + details.bookmarks.errors;
    log.success = totalErrors === 0;

  } catch (e) {
    log.success = false;
    log.firstError = e.message;
  }

  await addSyncLog({
    type: 'push',
    success: log.success,
    details: log.details,
    error: log.firstError || undefined
  });
  return log;
}

// ---- PULL (remote → local) ----
export async function syncFromRemote() {
  const settings = await getSettings();
  const client = getSupabaseClient(settings);
  if (!client) {
    return { success: false, error: 'Supabase not configured — add URL and key in Settings → Database' };
  }

  const log = { type: 'pull', success: false, details: {} };

  try {
    await openDB();

    const remoteFolders = await client.getAllFolders();
    for (const rf of remoteFolders) {
      await saveFolder({
        id: rf.id,
        name: rf.name,
        parentId: rf.parent_id || null,
        color: rf.color,
        icon: rf.icon,
        createdAt: rf.created_at,
        updatedAt: rf.updated_at,
        syncStatus: 'synced'
      });
    }

    const remoteTags = await client.getAllTags();
    for (const rt of remoteTags) {
      await saveTag({
        id: rt.id,
        name: rt.name,
        color: rt.color,
        createdAt: rt.created_at,
        updatedAt: rt.updated_at,
        syncStatus: 'synced'
      });
    }

    const remoteBookmarks = await client.getAllBookmarks();
    for (const rb of remoteBookmarks) {
      await saveBookmark({
        id: rb.id,
        title: rb.title,
        url: rb.url,
        description: rb.description,
        folderId: rb.folder_id || null,
        favicon: rb.favicon,
        browserBookmarkId: rb.browser_bookmark_id,
        createdAt: rb.created_at,
        updatedAt: rb.updated_at,
        syncStatus: 'synced'
      });
    }

    const remoteBTs = await client.getAllBookmarkTags();
    const tagMap = {};
    remoteTags.forEach(t => { tagMap[t.id] = t.name; });

    const bookmarkTagNames = {};
    for (const bt of remoteBTs) {
      if (!bookmarkTagNames[bt.bookmark_id]) bookmarkTagNames[bt.bookmark_id] = [];
      if (tagMap[bt.tag_id]) bookmarkTagNames[bt.bookmark_id].push(tagMap[bt.tag_id]);
    }
    for (const [bmId, names] of Object.entries(bookmarkTagNames)) {
      await setTagsForBookmark(bmId, names);
    }

    log.details = {
      folders: remoteFolders.length,
      tags: remoteTags.length,
      bookmarks: remoteBookmarks.length
    };
    log.success = true;

  } catch (e) {
    log.success = false;
    log.error = e.message;
    console.error('[BookmarkNexus] Pull error:', e);
  }

  await addSyncLog({
    type: 'pull',
    success: log.success,
    details: log.details,
    error: log.error || undefined
  });
  return log;
}

export async function fullSync() {
  const pushResult = await syncToRemote();
  const pullResult = await syncFromRemote();
  return { push: pushResult, pull: pullResult };
}

// ---- IMPORT BROWSER BOOKMARKS ----
export async function importBrowserBookmarks() {
  await openDB();

  const existing = await getAllBookmarks();
  const existingBrowserIds = new Set(existing.map(b => b.browserBookmarkId).filter(Boolean));

  const existingFolders = await getAllFolders();
  const folderByBrowserId = {};
  existingFolders.forEach(f => { if (f.browserFolderId) folderByBrowserId[f.browserFolderId] = f.id; });

  let imported = 0;

  async function processNode(node, parentFolderId = null) {
    if (node.children) {
      let folderId = folderByBrowserId[node.id];
      const isRoot = !node.title || ['Bookmarks bar', 'Other bookmarks', 'Bookmarks', 'Mobile bookmarks'].includes(node.title) || node.id === '0' || node.id === '1';
      if (!folderId && !isRoot) {
        const newFolder = {
          id: crypto.randomUUID(),
          name: node.title,
          parentId: parentFolderId,
          browserFolderId: node.id,
          syncStatus: 'pending'
        };
        await saveFolder(newFolder);
        folderByBrowserId[node.id] = newFolder.id;
        folderId = newFolder.id;
      }
      for (const child of node.children) {
        await processNode(child, folderId || parentFolderId);
      }
    } else if (node.url && !existingBrowserIds.has(node.id)) {
      if (node.url.startsWith('chrome://') || node.url.startsWith('about:')) return;
      await saveBookmark({
        id: crypto.randomUUID(),
        title: node.title || node.url,
        url: node.url,
        folderId: parentFolderId,
        browserBookmarkId: node.id,
        syncStatus: 'pending'
      });
      imported++;
    }
  }

  const tree = await chrome.bookmarks.getTree();
  for (const root of tree) {
    await processNode(root);
  }
  return imported;
}
