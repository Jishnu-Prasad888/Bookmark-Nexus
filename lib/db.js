// lib/db.js - IndexedDB local database layer

const DB_NAME = 'BookmarkNexus';
const DB_VERSION = 1;

const STORES = {
  BOOKMARKS: 'bookmarks',
  FOLDERS: 'folders',
  TAGS: 'tags',
  BOOKMARK_TAGS: 'bookmark_tags',
  SYNC_LOG: 'sync_log'
};

let db = null;

export async function openDB() {
  if (db) return db;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;

      // Bookmarks store
      if (!database.objectStoreNames.contains(STORES.BOOKMARKS)) {
        const bookmarkStore = database.createObjectStore(STORES.BOOKMARKS, { keyPath: 'id' });
        bookmarkStore.createIndex('folderId', 'folderId', { unique: false });
        bookmarkStore.createIndex('url', 'url', { unique: false });
        bookmarkStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        bookmarkStore.createIndex('syncStatus', 'syncStatus', { unique: false });
      }

      // Folders store
      if (!database.objectStoreNames.contains(STORES.FOLDERS)) {
        const folderStore = database.createObjectStore(STORES.FOLDERS, { keyPath: 'id' });
        folderStore.createIndex('parentId', 'parentId', { unique: false });
        folderStore.createIndex('name', 'name', { unique: false });
        folderStore.createIndex('syncStatus', 'syncStatus', { unique: false });
      }

      // Tags store
      if (!database.objectStoreNames.contains(STORES.TAGS)) {
        const tagStore = database.createObjectStore(STORES.TAGS, { keyPath: 'id' });
        tagStore.createIndex('name', 'name', { unique: true });
        tagStore.createIndex('syncStatus', 'syncStatus', { unique: false });
      }

      // BookmarkTags join store
      if (!database.objectStoreNames.contains(STORES.BOOKMARK_TAGS)) {
        const btStore = database.createObjectStore(STORES.BOOKMARK_TAGS, { keyPath: 'id' });
        btStore.createIndex('bookmarkId', 'bookmarkId', { unique: false });
        btStore.createIndex('tagId', 'tagId', { unique: false });
      }

      // Sync log
      if (!database.objectStoreNames.contains(STORES.SYNC_LOG)) {
        const syncStore = database.createObjectStore(STORES.SYNC_LOG, { keyPath: 'id', autoIncrement: true });
        syncStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      db = event.target.result;
      resolve(db);
    };

    request.onerror = (event) => {
      reject(event.target.error);
    };
  });
}

function tx(storeName, mode = 'readonly') {
  return db.transaction(storeName, mode).objectStore(storeName);
}

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getAll(store) {
  return promisify(store.getAll());
}

// ---- BOOKMARKS ----

export async function getAllBookmarks() {
  await openDB();
  return getAll(tx(STORES.BOOKMARKS));
}

export async function getBookmarksByFolder(folderId) {
  await openDB();
  const index = tx(STORES.BOOKMARKS).index('folderId');
  return promisify(index.getAll(folderId));
}

export async function getBookmark(id) {
  await openDB();
  return promisify(tx(STORES.BOOKMARKS).get(id));
}

export async function saveBookmark(bookmark) {
  await openDB();
  bookmark.updatedAt = new Date().toISOString();
  if (!bookmark.createdAt) bookmark.createdAt = bookmark.updatedAt;
  if (!bookmark.syncStatus) bookmark.syncStatus = 'pending';
  return promisify(tx(STORES.BOOKMARKS, 'readwrite').put(bookmark));
}

export async function deleteBookmark(id) {
  await openDB();
  const database = await openDB();
  const transaction = database.transaction([STORES.BOOKMARKS, STORES.BOOKMARK_TAGS], 'readwrite');
  transaction.objectStore(STORES.BOOKMARKS).delete(id);
  // Delete associated tags
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);
  const index = btStore.index('bookmarkId');
  const keys = await promisify(index.getAllKeys(id));
  keys.forEach(key => btStore.delete(key));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function searchBookmarks(query) {
  await openDB();
  const all = await getAll(tx(STORES.BOOKMARKS));
  const q = query.toLowerCase();
  return all.filter(b =>
    (b.title || '').toLowerCase().includes(q) ||
    (b.url || '').toLowerCase().includes(q) ||
    (b.description || '').toLowerCase().includes(q)
  );
}

// ---- FOLDERS ----

export async function getAllFolders() {
  await openDB();
  return getAll(tx(STORES.FOLDERS));
}

export async function getFolder(id) {
  await openDB();
  return promisify(tx(STORES.FOLDERS).get(id));
}

export async function saveFolder(folder) {
  await openDB();
  folder.updatedAt = new Date().toISOString();
  if (!folder.createdAt) folder.createdAt = folder.updatedAt;
  if (!folder.id) folder.id = crypto.randomUUID();
  if (!folder.syncStatus) folder.syncStatus = 'pending';
  return promisify(tx(STORES.FOLDERS, 'readwrite').put(folder));
}

export async function deleteFolder(id) {
  await openDB();
  // Get all child folders recursively
  const allFolders = await getAllFolders();
  const toDelete = getDescendantFolderIds(allFolders, id);
  toDelete.push(id);

  const database = await openDB();
  const transaction = database.transaction([STORES.FOLDERS, STORES.BOOKMARKS, STORES.BOOKMARK_TAGS], 'readwrite');
  const folderStore = transaction.objectStore(STORES.FOLDERS);
  const bookmarkStore = transaction.objectStore(STORES.BOOKMARKS);
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);

  for (const fid of toDelete) {
    folderStore.delete(fid);
    // Delete bookmarks in folder
    const bIndex = bookmarkStore.index('folderId');
    const bookmarks = await promisify(bIndex.getAll(fid));
    for (const bm of bookmarks) {
      bookmarkStore.delete(bm.id);
      const btIndex = btStore.index('bookmarkId');
      const keys = await promisify(btIndex.getAllKeys(bm.id));
      keys.forEach(k => btStore.delete(k));
    }
  }

  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function getDescendantFolderIds(folders, parentId) {
  const children = folders.filter(f => f.parentId === parentId).map(f => f.id);
  let all = [...children];
  for (const cid of children) {
    all = [...all, ...getDescendantFolderIds(folders, cid)];
  }
  return all;
}

// ---- TAGS ----

export async function getAllTags() {
  await openDB();
  return getAll(tx(STORES.TAGS));
}

export async function getTag(id) {
  await openDB();
  return promisify(tx(STORES.TAGS).get(id));
}

export async function getTagByName(name) {
  await openDB();
  return promisify(tx(STORES.TAGS).index('name').get(name));
}

export async function saveTag(tag) {
  await openDB();
  tag.updatedAt = new Date().toISOString();
  if (!tag.id) tag.id = crypto.randomUUID();
  if (!tag.createdAt) tag.createdAt = tag.updatedAt;
  if (!tag.syncStatus) tag.syncStatus = 'pending';
  return promisify(tx(STORES.TAGS, 'readwrite').put(tag));
}

export async function deleteTag(id) {
  await openDB();
  const database = await openDB();
  const transaction = database.transaction([STORES.TAGS, STORES.BOOKMARK_TAGS], 'readwrite');
  transaction.objectStore(STORES.TAGS).delete(id);
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);
  const index = btStore.index('tagId');
  const keys = await promisify(index.getAllKeys(id));
  keys.forEach(k => btStore.delete(k));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function ensureTag(name) {
  const normalized = name.trim().toLowerCase();
  let tag = await getTagByName(normalized);
  if (!tag) {
    tag = { id: crypto.randomUUID(), name: normalized };
    await saveTag(tag);
  }
  return tag;
}

// ---- BOOKMARK_TAGS ----

export async function getTagsForBookmark(bookmarkId) {
  await openDB();
  const database = await openDB();
  const transaction = database.transaction([STORES.BOOKMARK_TAGS, STORES.TAGS], 'readonly');
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);
  const tagStore = transaction.objectStore(STORES.TAGS);
  const btIndex = btStore.index('bookmarkId');
  const bts = await promisify(btIndex.getAll(bookmarkId));
  const tags = await Promise.all(bts.map(bt => promisify(tagStore.get(bt.tagId))));
  return tags.filter(Boolean);
}

export async function setTagsForBookmark(bookmarkId, tagNames) {
  await openDB();
  const database = await openDB();

  // Ensure all tags exist
  const tags = await Promise.all(tagNames.map(name => ensureTag(name)));

  const transaction = database.transaction([STORES.BOOKMARK_TAGS], 'readwrite');
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);

  // Remove existing
  const index = btStore.index('bookmarkId');
  const existing = await promisify(index.getAllKeys(bookmarkId));
  existing.forEach(k => btStore.delete(k));

  // Add new
  for (const tag of tags) {
    btStore.put({ id: crypto.randomUUID(), bookmarkId, tagId: tag.id });
  }

  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(tags);
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function getBookmarksByTag(tagId) {
  await openDB();
  const database = await openDB();
  const transaction = database.transaction([STORES.BOOKMARK_TAGS, STORES.BOOKMARKS], 'readonly');
  const btStore = transaction.objectStore(STORES.BOOKMARK_TAGS);
  const bookmarkStore = transaction.objectStore(STORES.BOOKMARKS);
  const bts = await promisify(btStore.index('tagId').getAll(tagId));
  const bookmarks = await Promise.all(bts.map(bt => promisify(bookmarkStore.get(bt.bookmarkId))));
  return bookmarks.filter(Boolean);
}

// ---- SYNC LOG ----

export async function addSyncLog(entry) {
  await openDB();
  entry.timestamp = new Date().toISOString();
  return promisify(tx(STORES.SYNC_LOG, 'readwrite').add(entry));
}

export async function getRecentSyncLogs(limit = 20) {
  await openDB();
  return new Promise((resolve, reject) => {
    const store = tx(STORES.SYNC_LOG);
    const index = store.index('timestamp');
    const results = [];
    const request = index.openCursor(null, 'prev');
    request.onsuccess = (event) => {
      const cursor = event.target.result;
      if (cursor && results.length < limit) {
        results.push(cursor.value);
        cursor.continue();
      } else {
        resolve(results);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

// ---- EXPORT ----

export async function exportAllData() {
  await openDB();
  const [bookmarks, folders, tags] = await Promise.all([
    getAllBookmarks(),
    getAllFolders(),
    getAllTags()
  ]);

  const bookmarkTags = {};
  for (const bm of bookmarks) {
    const t = await getTagsForBookmark(bm.id);
    bookmarkTags[bm.id] = t.map(tag => tag.name);
  }

  return {
    exportedAt: new Date().toISOString(),
    version: '1.0',
    bookmarks: bookmarks.map(b => ({ ...b, tags: bookmarkTags[b.id] || [] })),
    folders,
    tags
  };
}

// ---- PENDING SYNC ----

export async function getPendingItems() {
  await openDB();
  const [bookmarks, folders, tags] = await Promise.all([
    getAll(tx(STORES.BOOKMARKS)),
    getAll(tx(STORES.FOLDERS)),
    getAll(tx(STORES.TAGS))
  ]);
  return {
    bookmarks: bookmarks.filter(b => b.syncStatus === 'pending' || b.syncStatus === 'deleted'),
    folders: folders.filter(f => f.syncStatus === 'pending' || f.syncStatus === 'deleted'),
    tags: tags.filter(t => t.syncStatus === 'pending' || t.syncStatus === 'deleted')
  };
}

export async function markSynced(type, id) {
  await openDB();
  const storeName = type === 'bookmark' ? STORES.BOOKMARKS : type === 'folder' ? STORES.FOLDERS : STORES.TAGS;
  const item = await promisify(tx(storeName).get(id));
  if (item) {
    item.syncStatus = 'synced';
    await promisify(tx(storeName, 'readwrite').put(item));
  }
}
