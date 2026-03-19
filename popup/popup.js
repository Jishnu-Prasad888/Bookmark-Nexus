// popup/popup.js

import {
  openDB, getAllBookmarks, getBookmarksByFolder, getBookmark, saveBookmark, deleteBookmark,
  getAllFolders, saveFolder, deleteFolder, getFolder,
  getAllTags, getTagsForBookmark, setTagsForBookmark, getBookmarksByTag, ensureTag,
  exportAllData
} from '../lib/db.js';

// ---- State ----
let state = {
  bookmarks: [],
  folders: [],
  tags: [],
  activeFolderId: null, // null = all
  activeTagId: null,
  searchQuery: '',
  editingBookmarkId: null,
  editingFolderId: null,
  contextBookmarkId: null,
  selectedFolderColor: '#6366f1',
  bookmarkTagsByBmId: {}
};

// ---- DOM refs ----
const $ = id => document.getElementById(id);

// ---- Init ----
async function init() {
  await openDB();
  await loadAll();
  render();
  bindEvents();
  updateSyncStatus();
}

async function loadAll() {
  const [bookmarks, folders, tags] = await Promise.all([
    getAllBookmarks(),
    getAllFolders(),
    getAllTags()
  ]);
  state.bookmarks = bookmarks;
  state.folders = folders;
  state.tags = tags;

  // Load tags for each bookmark
  const tagMap = {};
  for (const bm of bookmarks) {
    tagMap[bm.id] = await getTagsForBookmark(bm.id);
  }
  state.bookmarkTagsByBmId = tagMap;
}

// ---- Render ----
function render() {
  renderFolderTree();
  renderTagFilter();
  renderBookmarks();
}

function renderFolderTree() {
  const tree = $('folder-tree');
  const allBtn = document.createElement('div');
  allBtn.className = 'folder-all' + (state.activeFolderId === null && state.activeTagId === null ? ' active' : '');
  allBtn.textContent = 'All bookmarks';
  allBtn.addEventListener('click', () => {
    state.activeFolderId = null;
    state.activeTagId = null;
    state.searchQuery = '';
    $('search-input').value = '';
    render();
  });

  tree.innerHTML = '';
  tree.appendChild(allBtn);

  // Build folder tree
  const roots = state.folders.filter(f => !f.parentId);
  for (const folder of roots) {
    tree.appendChild(buildFolderNode(folder, 0));
  }
}

function buildFolderNode(folder, depth) {
  const children = state.folders.filter(f => f.parentId === folder.id);
  const isActive = state.activeFolderId === folder.id;

  const wrap = document.createElement('div');

  const node = document.createElement('div');
  node.className = 'folder-node' + (isActive ? ' active' : '') + (children.length ? ' has-children' : '');
  node.style.paddingLeft = (10 + depth * 10) + 'px';

  const dot = document.createElement('span');
  dot.className = 'folder-dot';
  dot.style.background = folder.color || '#6366f1';

  const name = document.createElement('span');
  name.className = 'folder-name';
  name.textContent = folder.name;

  node.appendChild(dot);
  node.appendChild(name);

  if (children.length) {
    const caret = document.createElement('span');
    caret.className = 'folder-caret';
    caret.textContent = '▶';
    node.appendChild(caret);
  }

  node.addEventListener('click', (e) => {
    e.stopPropagation();
    state.activeFolderId = folder.id;
    state.activeTagId = null;
    render();
  });

  node.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showFolderContextMenu(folder.id, e.clientX, e.clientY);
  });

  wrap.appendChild(node);

  if (children.length) {
    const childWrap = document.createElement('div');
    childWrap.className = 'folder-children';
    for (const child of children) {
      childWrap.appendChild(buildFolderNode(child, depth + 1));
    }
    wrap.appendChild(childWrap);
  }

  return wrap;
}

function renderTagFilter() {
  const row = $('tag-filter-row');
  row.innerHTML = '';

  const allChip = document.createElement('button');
  allChip.className = 'tag-chip' + (!state.activeTagId ? ' active' : '');
  allChip.dataset.tag = '__all__';
  allChip.textContent = 'All';
  allChip.addEventListener('click', () => {
    state.activeTagId = null;
    render();
  });
  row.appendChild(allChip);

  for (const tag of state.tags) {
    const chip = document.createElement('button');
    chip.className = 'tag-chip' + (state.activeTagId === tag.id ? ' active' : '');
    chip.textContent = '#' + tag.name;
    chip.addEventListener('click', () => {
      state.activeTagId = tag.id;
      state.activeFolderId = null;
      render();
    });
    row.appendChild(chip);
  }
}

async function renderBookmarks() {
  let bookmarks = state.bookmarks;

  // Filter by folder
  if (state.activeFolderId !== null) {
    bookmarks = bookmarks.filter(b => b.folderId === state.activeFolderId);
  }

  // Filter by tag
  if (state.activeTagId !== null) {
    const taggedIds = new Set((await getBookmarksByTag(state.activeTagId)).map(b => b.id));
    bookmarks = bookmarks.filter(b => taggedIds.has(b.id));
  }

  // Filter by search
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    bookmarks = bookmarks.filter(b =>
      (b.title || '').toLowerCase().includes(q) ||
      (b.url || '').toLowerCase().includes(q) ||
      (b.description || '').toLowerCase().includes(q)
    );
  }

  // Update header
  const folderName = state.activeFolderId
    ? (state.folders.find(f => f.id === state.activeFolderId)?.name || 'Folder')
    : state.activeTagId
      ? '#' + (state.tags.find(t => t.id === state.activeTagId)?.name || 'Tag')
      : 'All Bookmarks';
  $('area-title').textContent = folderName;
  $('area-count').textContent = bookmarks.length;

  const list = $('bookmark-list');
  list.innerHTML = '';

  const empty = $('empty-state');
  if (bookmarks.length === 0) {
    empty.style.display = 'flex';
    list.style.display = 'none';
  } else {
    empty.style.display = 'none';
    list.style.display = 'block';
    for (const bm of bookmarks) {
      list.appendChild(buildBookmarkItem(bm));
    }
  }
}

function buildBookmarkItem(bm) {
  const tags = state.bookmarkTagsByBmId[bm.id] || [];
  const folder = bm.folderId ? state.folders.find(f => f.id === bm.folderId) : null;
  const domain = getDomain(bm.url);

  const item = document.createElement('div');
  item.className = 'bookmark-item';
  item.dataset.id = bm.id;

  // Favicon
  const favicon = document.createElement('img');
  favicon.className = 'bm-favicon';
  favicon.src = `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
  favicon.onerror = () => {
    const ph = document.createElement('div');
    ph.className = 'bm-favicon-placeholder';
    ph.textContent = (bm.title || '?')[0].toUpperCase();
    favicon.replaceWith(ph);
  };

  // Content
  const content = document.createElement('div');
  content.className = 'bm-content';

  const title = document.createElement('div');
  title.className = 'bm-title';
  title.textContent = bm.title || bm.url;

  const url = document.createElement('div');
  url.className = 'bm-url';
  url.textContent = domain;

  const meta = document.createElement('div');
  meta.className = 'bm-meta';

  if (folder) {
    const fl = document.createElement('span');
    fl.className = 'bm-folder-label';
    fl.textContent = '📁 ' + folder.name;
    meta.appendChild(fl);
  }

  for (const tag of tags) {
    const tp = document.createElement('span');
    tp.className = 'bm-tag';
    tp.textContent = '#' + tag.name;
    meta.appendChild(tp);
  }

  content.appendChild(title);
  content.appendChild(url);
  if (meta.children.length) content.appendChild(meta);

  // Actions
  const actions = document.createElement('div');
  actions.className = 'bm-actions';

  const editBtn = document.createElement('button');
  editBtn.className = 'bm-action-btn';
  editBtn.title = 'Edit';
  editBtn.textContent = '✎';
  editBtn.addEventListener('click', (e) => { e.stopPropagation(); openEditBookmark(bm.id); });

  const delBtn = document.createElement('button');
  delBtn.className = 'bm-action-btn danger';
  delBtn.title = 'Delete';
  delBtn.textContent = '✕';
  delBtn.addEventListener('click', (e) => { e.stopPropagation(); handleDeleteBookmark(bm.id); });

  actions.appendChild(editBtn);
  actions.appendChild(delBtn);

  item.appendChild(favicon);
  item.appendChild(content);
  item.appendChild(actions);

  // Click to open
  item.addEventListener('click', () => {
    chrome.tabs.create({ url: bm.url });
  });

  // Right-click context menu
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showBookmarkContextMenu(bm.id, e.clientX, e.clientY);
  });

  return item;
}

function getDomain(url) {
  try { return new URL(url).hostname; } catch { return url; }
}

// ---- Bookmark Modal ----
async function openAddBookmark() {
  state.editingBookmarkId = null;
  $('modal-bookmark-title').textContent = 'Add Bookmark';
  $('bm-title').value = '';
  $('bm-url').value = '';
  $('bm-desc').value = '';
  populateFolderSelect('bm-folder', null);
  clearTagPills();

  // Try to get current tab info
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      $('bm-title').value = tab.title || '';
      $('bm-url').value = tab.url || '';
    }
  } catch (e) {}

  if (state.activeFolderId) {
    $('bm-folder').value = state.activeFolderId;
  }

  $('modal-bookmark').style.display = 'flex';
  $('bm-title').focus();
}

async function openEditBookmark(id) {
  const bm = await getBookmark(id);
  if (!bm) return;

  state.editingBookmarkId = id;
  $('modal-bookmark-title').textContent = 'Edit Bookmark';
  $('bm-title').value = bm.title || '';
  $('bm-url').value = bm.url || '';
  $('bm-desc').value = bm.description || '';
  populateFolderSelect('bm-folder', bm.folderId);

  const tags = await getTagsForBookmark(id);
  clearTagPills();
  tags.forEach(t => addTagPill(t.name));

  $('modal-bookmark').style.display = 'flex';
  $('bm-title').focus();
}

async function handleSaveBookmark() {
  const title = $('bm-title').value.trim();
  const url = $('bm-url').value.trim();
  if (!url) { $('bm-url').focus(); return; }

  const tagNames = getTagPillValues();
  const folderId = $('bm-folder').value || null;

  const id = state.editingBookmarkId || crypto.randomUUID();
  await saveBookmark({
    id,
    title: title || url,
    url,
    description: $('bm-desc').value.trim(),
    folderId,
    syncStatus: 'pending'
  });
  await setTagsForBookmark(id, tagNames);

  $('modal-bookmark').style.display = 'none';
  await loadAll();
  render();
  showStatus('Bookmark saved', 'success');
}

async function handleDeleteBookmark(id) {
  if (!confirm('Delete this bookmark?')) return;
  await deleteBookmark(id);
  await loadAll();
  render();
  showStatus('Bookmark deleted', 'success');
}

// ---- Folder Modal ----
function openAddFolder() {
  state.editingFolderId = null;
  state.selectedFolderColor = '#6366f1';
  $('modal-folder-title').textContent = 'New Folder';
  $('folder-name').value = '';
  populateFolderSelect('folder-parent', null, true);
  updateColorSwatches('#6366f1');
  $('modal-folder').style.display = 'flex';
  $('folder-name').focus();
}

async function openEditFolder(id) {
  const folder = await getFolder(id);
  if (!folder) return;
  state.editingFolderId = id;
  state.selectedFolderColor = folder.color || '#6366f1';
  $('modal-folder-title').textContent = 'Edit Folder';
  $('folder-name').value = folder.name;
  populateFolderSelect('folder-parent', folder.parentId, true, id);
  updateColorSwatches(folder.color || '#6366f1');
  $('modal-folder').style.display = 'flex';
  $('folder-name').focus();
}

async function handleSaveFolder() {
  const name = $('folder-name').value.trim();
  if (!name) { $('folder-name').focus(); return; }

  const parentId = $('folder-parent').value || null;
  const id = state.editingFolderId || crypto.randomUUID();

  await saveFolder({ id, name, parentId, color: state.selectedFolderColor });
  $('modal-folder').style.display = 'none';
  await loadAll();
  render();
  showStatus('Folder saved', 'success');
}

async function handleDeleteFolder(id) {
  if (!confirm('Delete this folder and all its contents?')) return;
  await deleteFolder(id);
  if (state.activeFolderId === id) state.activeFolderId = null;
  await loadAll();
  render();
  showStatus('Folder deleted', 'success');
}

// ---- Folder Select helper ----
function populateFolderSelect(selectId, currentValue, withNone = false, excludeId = null) {
  const select = $(selectId);
  select.innerHTML = '';

  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = withNone ? '— Root —' : '— No folder —';
  select.appendChild(noneOpt);

  function addOptions(folders, depth, parentId) {
    const children = folders.filter(f => f.parentId === parentId && f.id !== excludeId);
    for (const f of children) {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = '  '.repeat(depth) + f.name;
      select.appendChild(opt);
      addOptions(folders, depth + 1, f.id);
    }
  }
  addOptions(state.folders, 0, null);

  if (currentValue) select.value = currentValue;
}

// ---- Tag pill helpers ----
let tagPillValues = [];

function clearTagPills() {
  tagPillValues = [];
  $('bm-tag-pills').innerHTML = '';
}

function addTagPill(name) {
  const normalized = name.trim().toLowerCase();
  if (!normalized || tagPillValues.includes(normalized)) return;
  tagPillValues.push(normalized);

  const pill = document.createElement('span');
  pill.className = 'tag-pill';

  const label = document.createElement('span');
  label.textContent = '#' + normalized;

  const remove = document.createElement('span');
  remove.className = 'tag-pill-remove';
  remove.textContent = '✕';
  remove.addEventListener('click', () => {
    tagPillValues = tagPillValues.filter(v => v !== normalized);
    pill.remove();
  });

  pill.appendChild(label);
  pill.appendChild(remove);
  $('bm-tag-pills').appendChild(pill);
}

function getTagPillValues() {
  return [...tagPillValues];
}

// ---- Color swatches ----
function updateColorSwatches(color) {
  state.selectedFolderColor = color;
  document.querySelectorAll('.color-swatch').forEach(s => {
    s.classList.toggle('active', s.dataset.color === color);
  });
}

// ---- Context menus ----
function showBookmarkContextMenu(id, x, y) {
  state.contextBookmarkId = id;
  const menu = $('context-menu');
  menu.style.display = 'block';
  menu.style.left = Math.min(x, 420) + 'px';
  menu.style.top = Math.min(y, 560) + 'px';
}

function showFolderContextMenu(id, x, y) {
  // Reuse context menu with folder actions
  state.contextBookmarkId = null;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.style.cssText = `display:block;position:fixed;left:${Math.min(x,380)}px;top:${Math.min(y,520)}px;z-index:300`;

  const editBtn = document.createElement('button');
  editBtn.className = 'ctx-item';
  editBtn.textContent = 'Edit folder';
  editBtn.addEventListener('click', () => { openEditFolder(id); menu.remove(); });

  const addSubBtn = document.createElement('button');
  addSubBtn.className = 'ctx-item';
  addSubBtn.textContent = 'Add subfolder';
  addSubBtn.addEventListener('click', () => {
    state.editingFolderId = null;
    openAddFolder();
    // Pre-select parent
    setTimeout(() => { $('folder-parent').value = id; }, 50);
    menu.remove();
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'ctx-item ctx-danger';
  delBtn.textContent = 'Delete folder';
  delBtn.addEventListener('click', () => { handleDeleteFolder(id); menu.remove(); });

  menu.appendChild(editBtn);
  menu.appendChild(addSubBtn);
  menu.appendChild(delBtn);
  document.body.appendChild(menu);

  const cleanup = (e) => {
    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', cleanup); }
  };
  setTimeout(() => document.addEventListener('click', cleanup), 50);
}

// ---- Sync ----
async function triggerManualSync() {
  const btn = $('btn-sync');
  btn.classList.add('spinning');
  showStatus('Syncing...', 'syncing');

  try {
    const result = await chrome.runtime.sendMessage({ action: 'MANUAL_SYNC' });
    if (result.push?.success && result.pull?.success) {
      showStatus('Sync complete', 'success');
    } else {
      showStatus('Sync partial — check settings', 'error');
    }
    await loadAll();
    render();
  } catch (e) {
    showStatus('Sync failed: ' + e.message, 'error');
  } finally {
    btn.classList.remove('spinning');
  }
}

function showStatus(msg, state) {
  const text = $('sync-status-text');
  const dot = $('sync-indicator');
  text.textContent = msg;
  dot.className = 'sync-dot ' + (state || '');
  if (state === 'success' || state === 'error') {
    setTimeout(() => {
      text.textContent = 'Ready';
      dot.className = 'sync-dot';
    }, 3000);
  }
}

async function updateSyncStatus() {
  const alarm = await chrome.runtime.sendMessage({ action: 'GET_ALARM_STATUS' });
  if (alarm?.alarm) {
    const next = new Date(alarm.alarm.scheduledTime);
    $('sync-status-text').textContent = `Next sync: ${next.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
}

// ---- Events ----
function bindEvents() {
  // Header buttons
  $('btn-add-bookmark').addEventListener('click', openAddBookmark);
  $('btn-sync').addEventListener('click', triggerManualSync);
  $('btn-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
  $('btn-add-folder').addEventListener('click', openAddFolder);

  // Search
  $('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    $('clear-search').style.display = e.target.value ? 'block' : 'none';
    renderBookmarks();
  });
  $('clear-search').addEventListener('click', () => {
    state.searchQuery = '';
    $('search-input').value = '';
    $('clear-search').style.display = 'none';
    renderBookmarks();
  });

  // Empty state
  $('btn-add-first').addEventListener('click', openAddBookmark);

  // Bookmark modal
  $('close-modal-bookmark').addEventListener('click', () => { $('modal-bookmark').style.display = 'none'; });
  $('cancel-bookmark').addEventListener('click', () => { $('modal-bookmark').style.display = 'none'; });
  $('save-bookmark').addEventListener('click', handleSaveBookmark);
  $('modal-bookmark').addEventListener('click', (e) => {
    if (e.target === $('modal-bookmark')) $('modal-bookmark').style.display = 'none';
  });

  // Tag input
  $('bm-tag-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTagPill($('bm-tag-input').value);
      $('bm-tag-input').value = '';
    }
    if (e.key === 'Backspace' && !$('bm-tag-input').value && tagPillValues.length) {
      const last = tagPillValues[tagPillValues.length - 1];
      tagPillValues = tagPillValues.slice(0, -1);
      const pills = $('bm-tag-pills').querySelectorAll('.tag-pill');
      if (pills.length) pills[pills.length - 1].remove();
    }
  });

  // Folder modal
  $('close-modal-folder').addEventListener('click', () => { $('modal-folder').style.display = 'none'; });
  $('cancel-folder').addEventListener('click', () => { $('modal-folder').style.display = 'none'; });
  $('save-folder').addEventListener('click', handleSaveFolder);
  $('modal-folder').addEventListener('click', (e) => {
    if (e.target === $('modal-folder')) $('modal-folder').style.display = 'none';
  });

  // Color swatches
  document.querySelectorAll('.color-swatch').forEach(s => {
    s.addEventListener('click', () => updateColorSwatches(s.dataset.color));
  });

  // Context menu
  $('ctx-edit').addEventListener('click', () => {
    if (state.contextBookmarkId) openEditBookmark(state.contextBookmarkId);
    $('context-menu').style.display = 'none';
  });
  $('ctx-open').addEventListener('click', () => {
    const bm = state.bookmarks.find(b => b.id === state.contextBookmarkId);
    if (bm) chrome.tabs.create({ url: bm.url });
    $('context-menu').style.display = 'none';
  });
  $('ctx-delete').addEventListener('click', () => {
    if (state.contextBookmarkId) handleDeleteBookmark(state.contextBookmarkId);
    $('context-menu').style.display = 'none';
  });

  // Close context menu
  document.addEventListener('click', (e) => {
    const menu = $('context-menu');
    if (!menu.contains(e.target)) menu.style.display = 'none';
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('modal-bookmark').style.display = 'none';
      $('modal-folder').style.display = 'none';
      $('context-menu').style.display = 'none';
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
      e.preventDefault();
      openAddBookmark();
    }
  });
}

// Start
init().catch(console.error);
