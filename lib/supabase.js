// lib/supabase.js - Supabase remote database sync layer

const BATCH_SIZE = 50; // rows per upsert call
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1500;

export class SupabaseClient {
  constructor(url, anonKey) {
    this.url = url.replace(/\/$/, '');
    this.anonKey = anonKey;
  }

  _headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      'apikey': this.anonKey,
      'Authorization': `Bearer ${this.anonKey}`,
      ...extra
    };
  }

  async request(method, path, body = null, params = null, retries = MAX_RETRIES) {
    let url = `${this.url}/rest/v1${path}`;
    if (params) {
      // Build query string manually to avoid URLSearchParams encoding colons in filter values
      const parts = [];
      for (const [k, v] of Object.entries(params)) {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
      url += '?' + parts.join('&');
    }

    const headers = this._headers();

    if (method === 'GET' || method === 'DELETE') {
      headers['Accept'] = 'application/json';
    }
    if (method === 'POST') {
      // merge-duplicates = upsert behaviour; return=minimal avoids sending back all rows
      headers['Prefer'] = 'resolution=merge-duplicates,return=minimal';
    }

    const options = { method, headers };
    if (body !== null) options.body = JSON.stringify(body);

    let response;
    try {
      response = await fetch(url, options);
    } catch (networkErr) {
      throw new Error(`Network error: ${networkErr.message}`);
    }

    // 503 schema-cache miss — Supabase is still warming up, retry
    if (response.status === 503 && retries > 0) {
      await sleep(RETRY_DELAY_MS);
      return this.request(method, path, body, params, retries - 1);
    }

    if (!response.ok) {
      let errText;
      try { errText = await response.text(); } catch { errText = '(no body)'; }
      // Try to surface the PostgREST message field for clarity
      let detail = errText;
      try {
        const parsed = JSON.parse(errText);
        detail = parsed.message || parsed.hint || errText;
      } catch {}
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }

    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  // ---- BATCH UPSERT helper ----
  // Sends rows in chunks of BATCH_SIZE to avoid hitting request size limits
  async batchUpsert(path, rows) {
    const errors = [];
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const chunk = rows.slice(i, i + BATCH_SIZE);
      try {
        await this.request('POST', path, chunk);
      } catch (e) {
        errors.push({ chunk: i / BATCH_SIZE, error: e.message });
      }
    }
    if (errors.length) {
      throw new Error(`Batch upsert partial failure (${errors.length} chunks): ${errors[0].error}`);
    }
  }

  // ---- FOLDERS ----
  // Push folders in topological order (parents before children)
  async upsertFolders(folders) {
    // Sort: root folders first, then by depth
    const ordered = topoSortFolders(folders);
    const rows = ordered.map(f => ({
      id: f.id,
      name: f.name,
      parent_id: f.parentId || null,
      color: f.color || null,
      icon: f.icon || null,
      created_at: f.createdAt || new Date().toISOString(),
      updated_at: f.updatedAt || new Date().toISOString()
    }));
    // Folders must be sent one-by-one or parent must exist — use small batches
    await this.batchUpsert('/folders', rows);
  }

  async deleteFolder(id) {
    return this.request('DELETE', '/folders', null, { id: `eq.${id}` });
  }

  async getAllFolders() {
    return this.request('GET', '/folders', null, { select: '*', order: 'created_at.asc' });
  }

  // ---- TAGS ----
  async upsertTags(tags) {
    const rows = tags.map(t => ({
      id: t.id,
      name: t.name,
      color: t.color || null,
      created_at: t.createdAt || new Date().toISOString(),
      updated_at: t.updatedAt || new Date().toISOString()
    }));
    await this.batchUpsert('/tags', rows);
  }

  async deleteTag(id) {
    return this.request('DELETE', '/tags', null, { id: `eq.${id}` });
  }

  async getAllTags() {
    return this.request('GET', '/tags', null, { select: '*' });
  }

  // ---- BOOKMARKS ----
  async upsertBookmarks(bookmarks) {
    const rows = bookmarks.map(b => ({
      id: b.id,
      title: b.title || '(untitled)',
      url: b.url,
      description: b.description || null,
      folder_id: b.folderId || null,
      favicon: b.favicon || null,
      browser_bookmark_id: b.browserBookmarkId || null,
      created_at: b.createdAt || new Date().toISOString(),
      updated_at: b.updatedAt || new Date().toISOString()
    }));
    await this.batchUpsert('/bookmarks', rows);
  }

  async deleteBookmark(id) {
    return this.request('DELETE', '/bookmarks', null, { id: `eq.${id}` });
  }

  async getAllBookmarks() {
    // Paginate in case of large datasets
    const pageSize = 1000;
    let offset = 0;
    const all = [];
    while (true) {
      const page = await this.request('GET', '/bookmarks', null, {
        select: '*',
        order: 'created_at.desc',
        limit: String(pageSize),
        offset: String(offset)
      });
      if (!page || page.length === 0) break;
      all.push(...page);
      if (page.length < pageSize) break;
      offset += pageSize;
    }
    return all;
  }

  // ---- BOOKMARK_TAGS ----
  async replaceAllBookmarkTags(bookmarkTagPairs) {
    // bookmarkTagPairs: [{ bookmark_id, tag_id }, ...]
    // Easiest safe approach: delete all then re-insert in batches
    // We can't delete-all in one shot without knowing which bookmark ids changed,
    // so caller passes only the pairs for bookmarks being synced.
    if (bookmarkTagPairs.length === 0) return;

    // Delete rows for the affected bookmark ids
    const bmIds = [...new Set(bookmarkTagPairs.map(p => p.bookmark_id))];
    for (const bmId of bmIds) {
      await this.request('DELETE', '/bookmark_tags', null, { bookmark_id: `eq.${bmId}` });
    }
    // Re-insert
    await this.batchUpsert('/bookmark_tags', bookmarkTagPairs);
  }

  async getAllBookmarkTags() {
    return this.request('GET', '/bookmark_tags', null, { select: '*' });
  }

  // ---- HEALTH CHECK ----
  async testConnection() {
    try {
      // Try a simple select — if table doesn't exist PostgREST returns 404/406
      await this.request('GET', '/folders', null, { select: 'id', limit: '1' });
      return { ok: true };
    } catch (e) {
      // Distinguish "table not found" from auth errors
      const msg = e.message || '';
      if (msg.includes('404') || msg.includes('relation') || msg.includes('does not exist')) {
        return { ok: false, error: 'Tables not found — have you run the SQL schema? ' + msg };
      }
      if (msg.includes('401') || msg.includes('403') || msg.includes('JWT')) {
        return { ok: false, error: 'Authentication failed — check your Anon Key. ' + msg };
      }
      return { ok: false, error: msg };
    }
  }
}

// ---- helpers ----

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Sort folders so parents always come before their children
function topoSortFolders(folders) {
  const byId = Object.fromEntries(folders.map(f => [f.id, f]));
  const visited = new Set();
  const result = [];

  function visit(folder) {
    if (visited.has(folder.id)) return;
    if (folder.parentId && byId[folder.parentId] && !visited.has(folder.parentId)) {
      visit(byId[folder.parentId]);
    }
    visited.add(folder.id);
    result.push(folder);
  }

  for (const f of folders) visit(f);
  return result;
}

export function getSupabaseClient(settings) {
  if (!settings.supabaseUrl || !settings.supabaseKey) return null;
  return new SupabaseClient(settings.supabaseUrl, settings.supabaseKey);
}

// SQL schema for user to run in Supabase dashboard
export const SUPABASE_SCHEMA = `
-- Run this SQL in your Supabase SQL editor to set up the schema
-- Re-running is safe (uses IF NOT EXISTS / OR REPLACE)

CREATE TABLE IF NOT EXISTS folders (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id UUID REFERENCES folders(id) ON DELETE CASCADE,
  color TEXT,
  icon TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tags (
  id UUID PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  color TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  description TEXT,
  folder_id UUID REFERENCES folders(id) ON DELETE SET NULL,
  favicon TEXT,
  browser_bookmark_id TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bookmark_tags (
  bookmark_id UUID NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (bookmark_id, tag_id)
);

-- Enable Row Level Security
ALTER TABLE folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookmark_tags ENABLE ROW LEVEL SECURITY;

-- Drop policies first to avoid "already exists" errors on re-run
DO $$ BEGIN
  DROP POLICY IF EXISTS "Allow all" ON folders;
  DROP POLICY IF EXISTS "Allow all" ON tags;
  DROP POLICY IF EXISTS "Allow all" ON bookmarks;
  DROP POLICY IF EXISTS "Allow all" ON bookmark_tags;
END $$;

-- Allow all operations via anon key (adjust per your auth setup)
CREATE POLICY "Allow all" ON folders FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON tags FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON bookmarks FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON bookmark_tags FOR ALL USING (true) WITH CHECK (true);
`;
