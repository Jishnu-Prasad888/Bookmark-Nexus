# Bookmark Nexus — Browser Extension

A powerful cross-browser bookmark manager with folders, subfolders, tags, and Supabase sync.

## Features

- Organize bookmarks into nested folders with color-coding
- Tag bookmarks for fast filtering
- Full-text search across titles, URLs, and descriptions
- Sync to Supabase (remote database)
- IndexedDB local storage (works fully offline)
- Auto-sync at configurable intervals (1 min to 1 day)
- Manual push/pull sync controls
- Export as JSON or HTML (browser bookmark format)
- Import from JSON or browser native bookmarks
- Cross-browser compatible (Chrome, Edge, Brave, Firefox\*)

## Setup

### 1. Load the extension

**Chrome / Edge / Brave:**

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select the `bookmark-extension` folder

**Firefox:** (_Manifest V3 limited support_)

1. Open `about:debugging`
2. Click **This Firefox** → **Load Temporary Add-on**
3. Select `manifest.json` inside the folder

### 2. Set up Supabase (optional but recommended for sync)

1. Go to [supabase.com](https://supabase.com) and create a free project
2. In your project, open the **SQL Editor**
3. Run the SQL schema from the extension's **Settings → DB Schema** tab
4. Copy your **Project URL** and **Anon Key** from **Settings → API**
5. In the extension, go to **Settings → Database** and paste them in
6. Click **Test Connection** to verify, then **Save Settings**

### 3. Configure sync

Go to **Settings → Sync** to:

- Enable auto-sync and choose your interval
- Manually push local data to remote
- Manually pull remote data to local
- Import all existing browser bookmarks

## Supabase SQL Schema

```sql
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
  bookmark_id UUID REFERENCES bookmarks(id) ON DELETE CASCADE,
  tag_id UUID REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (bookmark_id, tag_id)
);

-- Enable RLS and allow all operations
ALTER TABLE folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookmark_tags ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow all" ON folders FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON tags FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON bookmarks FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON bookmark_tags FOR ALL USING (true) WITH CHECK (true);
```

## Keyboard Shortcuts

| Shortcut           | Action           |
| ------------------ | ---------------- |
| `Ctrl+B` / `Cmd+B` | Add current page |
| `Esc`              | Close modal      |

## File Structure

```
bookmark-extension/
├── manifest.json          # Extension manifest (MV3)
├── background/
│   └── service-worker.js  # Background sync + alarms
├── popup/
│   ├── popup.html         # Main popup UI
│   ├── popup.css          # Popup styles
│   └── popup.js           # Popup logic
├── options/
│   ├── options.html       # Settings page
│   ├── options.css        # Settings styles
│   └── options.js         # Settings logic
├── lib/
│   ├── db.js              # IndexedDB local database
│   ├── supabase.js        # Supabase REST client + schema
│   └── sync.js            # Bidirectional sync logic
└── icons/
    ├── icon16.png
    ├── icon32.png
    ├── icon48.png
    └── icon128.png
```

## How Sync Works

1. **Local-first**: All data is stored in IndexedDB. The extension works fully offline.
2. **Dirty tracking**: When you create/edit/delete anything, it's marked as `syncStatus: "pending"`.
3. **Push**: The background worker sends all pending items to Supabase using upsert.
4. **Pull**: The background worker fetches all remote data and merges it locally.
5. **Auto-sync**: Chrome alarms API triggers sync at your chosen interval.
6. **Manual sync**: Buttons in Settings → Sync let you trigger push, pull, or full sync instantly.

## Notes

- The extension uses Manifest V3 (service workers, not background pages)
- Supabase is accessed via direct REST API calls (no SDK dependency)
- Favicons are fetched from Google's favicon service
- Tags are stored normalized (lowercase)
- Sync log is kept locally and viewable in Settings → Sync Log
