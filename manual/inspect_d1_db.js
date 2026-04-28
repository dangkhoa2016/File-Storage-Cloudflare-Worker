import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');

const DATABASE_NAME = process.env.DATABASE_NAME || process.argv[2] || 'file-storage-kv-dev';

function resolveStateDirectory() {
  return path.join(projectRoot, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
}

function resolveDatabasePath() {
  const explicitPath = process.env.DATABASE_PATH;
  if (explicitPath) {
    return path.isAbsolute(explicitPath)
      ? explicitPath
      : path.resolve(projectRoot, explicitPath);
  }

  const stateDir = resolveStateDirectory();
  if (!fs.existsSync(stateDir)) {
    throw new Error(`State directory does not exist: ${stateDir}`);
  }

  const sqliteFiles = fs
    .readdirSync(stateDir)
    .filter((fileName) => fileName.endsWith('.sqlite') && fileName !== 'metadata.sqlite')
    .map((fileName) => path.join(stateDir, fileName))
    .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);

  if (sqliteFiles.length === 0) {
    throw new Error(`No SQLite data files found in ${stateDir}`);
  }

  if (sqliteFiles.length > 1) {
    console.warn(`Found ${sqliteFiles.length} SQLite files in ${stateDir}; using the most recently updated file.`);
  }

  return sqliteFiles[0];
}

function runSqlite(databasePath, sql, options = {}) {
  const { mode = 'table', headers = mode === 'table' } = options;
  const args = [databasePath];

  if (headers) {
    args.push('-cmd', '.headers on');
  }

  args.push('-cmd', `.mode ${mode}`);

  if (mode === 'table') {
    args.push('-cmd', '.nullvalue NULL');
  }

  args.push(sql);

  return execFileSync('sqlite3', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
  }).trimEnd();
}

function listSqliteObjects(databasePath, type) {
  const output = runSqlite(
    databasePath,
    `SELECT name FROM sqlite_master WHERE type='${type}' ORDER BY name;`,
    { mode: 'list', headers: false },
  );

  if (!output) {
    return [];
  }

  return output
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function printSection(databasePath, title, sql) {
  console.log(`\n== ${title} ==`);
  const output = runSqlite(databasePath, sql);
  console.log(output || '(empty)');
}

function inspectDatabase(databasePath) {
  const tables = listSqliteObjects(databasePath, 'table');
  const indexes = listSqliteObjects(databasePath, 'index');

  printSection(databasePath, 'List all tables', "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;");
  printSection(databasePath, 'List all indexes', "SELECT name FROM sqlite_master WHERE type='index' ORDER BY name;");

  if (tables.includes('files')) {
    printSection(databasePath, 'Schema of files table', 'PRAGMA table_info(files);');
  }

  if (indexes.includes('idx_files_owner_active')) {
    printSection(databasePath, 'Schema of idx_files_owner_active', 'PRAGMA index_info(idx_files_owner_active);');
  }

  if (tables.includes('files')) {
    printSection(databasePath, 'All records in files', 'SELECT * FROM files;');
  }

  if (tables.includes('file_contents')) {
    printSection(databasePath, 'All records in file_contents', 'SELECT * FROM file_contents;');
  }

  if (tables.includes('users')) {
    printSection(databasePath, 'All records in users', 'SELECT * FROM users;');
  }

  if (tables.includes('user_storage_settings')) {
    printSection(databasePath, 'All records in user_storage_settings', 'SELECT * FROM user_storage_settings;');
  }
}

try {
  const databasePath = resolveDatabasePath();

  console.log(`Target database name: ${DATABASE_NAME}`);
  console.log(`Resolved SQLite path: ${databasePath}`);

  inspectDatabase(databasePath);
} catch (error) {
  console.error('Failed to inspect local SQLite database.');
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
