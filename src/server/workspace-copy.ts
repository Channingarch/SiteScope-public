import { backup, DatabaseSync } from 'node:sqlite';
import { copyFile, mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';

export async function copyWorkspace(source: string, destination: string) {
  const db = new DatabaseSync(source, { readOnly: true });
  let staging: string | undefined;
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name);
    if (version < 1 || version > 3 || !['projects', 'settings'].every(table => tables.includes(table))
      || (version >= 2 && !tables.includes('audits'))
      || (version >= 3 && !['crawl_checkpoint', 'crawl_checkpoint_pages'].every(table => tables.includes(table)))) {
      throw new Error('The input is not a supported SiteScope workspace.');
    }
    staging = await mkdtemp(join(dirname(destination), '.sitescope-copy-'));
    const file = join(staging, 'snapshot.sqlite');
    await backup(db, file);
    const snapshot = new DatabaseSync(file, { readOnly: true });
    try {
      if (snapshot.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Workspace copy failed the SQLite integrity check.');
    } finally { snapshot.close(); }
    await copyFile(file, destination, constants.COPYFILE_EXCL);
  } finally {
    db.close();
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

export async function restoreWorkspace(source: string, directory: string) {
  await mkdir(directory);
  try {
    await copyWorkspace(source, join(directory, 'workspace.sqlite'));
  } catch (error) {
    await rmdir(directory).catch(() => {});
    throw error;
  }
}
