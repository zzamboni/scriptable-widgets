// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: sf:externaldrive.badge.checkmark;

// Only this script should write to Config Backups/iOS.
// Pass "backup" from Shortcuts to write; absent input defaults to dry run.
const BOOKMARK = 'ObsidianVault';
// Explicit file-level allowlist, reviewed against the on-device dry-run audit.
// Newly installed plugins and additional data files remain excluded.
const APPROVED_PLUGIN_DATA = new Set([
  'plugins/image-manager/data.json',
  'plugins/obsidian-tasks-plugin/data.json',
  'plugins/dataview/data.json',
  'plugins/autodater/data.json',
  'plugins/explorer/data.json',
  'plugins/explorer/folder-data.json',
  'plugins/omnisearch/data.json',
  'plugins/notebook-navigator/data.json',
]);
const fm = FileManager.local();
const stats = { copied: 0, unchanged: 0, removed: 0, excluded: 0 };
const skipped = [];
const join = (base, relative) => relative.split('/').reduce((p, n) => fm.joinPath(p, n), base);
const rootFiles = new Set(['app.json','appearance.json','community-plugins.json','core-plugins.json','core-plugins-migration.json','graph.json','types.json','hotkeys.json','bookmarks.json','workspace-mobile.json','workspace.json','workspaces.json']);

function allowed(path) {
  const p = path.split('/');
  if (p.some(x => x.startsWith('.') || x.startsWith('_'))) return false;
  if (p.length === 1) return rootFiles.has(path);
  if (p[0] === 'plugins' && p.length === 3) {
    if (['main.js','manifest.json','styles.css'].includes(p[2])) return true;
    return !['remotely-save','notifications-for-tasks'].includes(p[1]) && APPROVED_PLUGIN_DATA.has(path);
  }
  if (p[0] === 'themes') return p.length === 3 && ['manifest.json','theme.css'].includes(p[2]);
  if (p[0] === 'snippets') return p.length === 2 && p[1].endsWith('.css');
  return false;
}
function scan(base, rel = '', result = new Map()) {
  const dir = rel ? join(base, rel) : base;
  for (const name of fm.listContents(dir)) {
    if (!name || name === '.' || name === '..' || name.includes('/')) throw Error('Unexpected directory entry');
    const r = rel ? rel + '/' + name : name;
    const p = join(base, r);
    if (fm.isDirectory(p)) scan(base, r, result);
    else result.set(r, p);
  }
  return result;
}
function read(path) {
  const d = fm.read(path);
  if (!d) throw Error('Cannot read ' + path);
  return d;
}
function ensureDir(p) {
  if (!fm.fileExists(p)) fm.createDirectory(p, true);
  if (!fm.isDirectory(p)) throw Error('Not a directory: ' + p);
}
function parent(p) { return p.slice(0, p.lastIndexOf('/')); }

// Heuristic only: never log JSON values or remotely-save credentials.
// Return categories and counts, not actual keys (which can themselves contain secrets).
function auditJSON(path, relative, rawData = null) {
  const rules = {
    credential: /password|passphrase|passwd|secret|credential|private.?key|api.?key|access.?key|client.?key|auth.?key|token|authorization|bearer|cookie/i,
    endpoint: /endpoint|webhook|server.?url|api.?url|base.?url/i,
    identity: /username|email|account.?id|client.?id/i
  };
  const counts = {};
  let root;
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      // Tasks' documented keyboard access-key preference, not a credential.
      if (relative === 'plugins/obsidian-tasks-plugin/data.json' &&
          value === root && key === 'provideAccessKeys' && typeof child === 'boolean') continue;
      if (child != null && child !== '' && child !== false) {
        for (const [category, regex] of Object.entries(rules)) {
          if (regex.test(key)) counts[category] = (counts[category] || 0) + 1;
        }
      }
      visit(child);
    }
  }
  try {
    root = JSON.parse(rawData ? rawData.toRawString() : fm.readString(path));
    visit(root);
    return {status: Object.keys(counts).length ? 'review' : 'no matching keys', flags: counts};
  } catch (_) {
    return {status: 'unreadable or invalid JSON'};
  }
}

async function main(dryRun) {
  if (!fm.bookmarkExists(BOOKMARK)) throw Error('Vault bookmark missing');
  const vault = fm.bookmarkedPath(BOOKMARK);
  const src = join(vault, '.obsidian');
  const dst = join(vault, 'Config Backups/iOS');
  const marker = join(dst, 'backup-owner.json');
  const markerText = JSON.stringify({owner: 'obsidian-ios-config-backup-v1'});
  if (!fm.fileExists(src) || !fm.isDirectory(src)) throw Error('Source missing');
  const source = scan(src);
  if (!source.has('app.json') || !source.has('community-plugins.json')) throw Error('Source sanity check failed; no changes made');
  const enabled = JSON.parse(fm.readString(source.get('community-plugins.json')));
  if (!Array.isArray(enabled)) throw Error('Invalid community plugin list');
  for (const id of enabled) {
    if (typeof id !== 'string' || !source.has('plugins/' + id + '/manifest.json') || !source.has('plugins/' + id + '/main.js')) {
      throw Error('Enabled plugin missing installation files: ' + id);
    }
  }
  const existing = fm.fileExists(dst) ? scan(dst) : new Map();
  if (fm.fileExists(dst) && (!existing.has('backup-owner.json') || fm.readString(marker) !== markerText)) throw Error('Destination exists but is not owned by this script');
  const wanted = new Map();
  for (const [r,p] of source) {
    if (allowed(r)) wanted.set(r,p);
    else { stats.excluded++; skipped.push(r); }
  }
  // Read and compare before modifying anything. Do not delete on read failure.
  const changes = [];
  const audit = {};
  const blocked = [];
  const checkedJSON = new Map();
  const needsAudit = r => r.endsWith('.json') && !r.endsWith('/manifest.json');
  for (const [r,p] of wanted) {
    const data = read(p);
    if (needsAudit(r)) {
      const report = auditJSON(p, r, data);
      audit[r] = {included: true, ...report};
      if (report.status !== 'no matching keys') blocked.push(r);
      // Retain exactly the bytes that passed inspection for the write phase.
      checkedJSON.set(r, data);
    }
    const old = existing.get(r);
    if (old && data.toBase64String() === read(old).toBase64String()) stats.unchanged++;
    else { changes.push(r); stats.copied++; }
  }
  const obsolete = [...existing.keys()].filter(r => r !== 'backup-owner.json' && !wanted.has(r));
  stats.removed = obsolete.length;
  if (!dryRun) {
    if (blocked.length) throw Error('Backup blocked by JSON audit; run dry-run for details: ' + blocked.join(', '));
    ensureDir(dst);
    if (!fm.fileExists(marker)) fm.writeString(marker, markerText);
    for (const r of changes) {
      const target = join(dst,r);
      ensureDir(parent(target));
      const data = checkedJSON.get(r) || read(wanted.get(r));
      fm.write(target,data);
      if (read(target).toBase64String() !== data.toBase64String()) throw Error('Verification failed: ' + r);
    }
    // Only prune after every changed file has been copied and verified.
    for (const r of obsolete) fm.remove(existing.get(r));
  }
  console.log(JSON.stringify({dryRun, ...stats}, null, 2));
  console.log('Excluded files:\n' + skipped.join('\n'));
  if (dryRun) {
    for (const [r,p] of source) {
      if (wanted.has(r) || !needsAudit(r) || r.startsWith('plugins/remotely-save/')) continue;
      audit[r] = {included: false, ...auditJSON(p,r)};
    }
    console.log('Backup blockers: ' + JSON.stringify(blocked));
    console.log('JSON audit (heuristic, no values):\n' + JSON.stringify(audit, null, 2));
  }
  return {dryRun, ...stats, excludedFiles: skipped, blocked, audit};
}
try {
  const mode = args.shortcutParameter;
  if (mode != null && mode !== '' && mode !== 'dry-run' && mode !== 'backup') throw Error('Expected shortcut parameter "dry-run" or "backup"');
  const result = await main(mode !== 'backup');
  Script.setShortcutOutput(JSON.stringify(result));
} catch (e) {
  console.error(String(e));
  const n = new Notification();
  n.title = 'Obsidian config backup failed';
  n.body = String(e);
  await n.schedule();
  throw e;
}
Script.complete();
