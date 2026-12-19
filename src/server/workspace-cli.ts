import { join, resolve } from 'node:path';
import { copyWorkspace, restoreWorkspace } from './workspace-copy.ts';

const [action, source, destination, ...extra] = process.argv.slice(2);
try {
  if (extra.length) throw new Error('Use the documented backup or restore command.');
  if (action === 'backup' && source && !destination) {
    const file = resolve(source);
    await copyWorkspace(resolve(process.env.SITESCOPE_DATA_DIR ?? '.local', 'workspace.sqlite'), file);
    console.log(`Verified workspace backup saved to ${file}`);
  } else if (action === 'restore' && source && destination) {
    const directory = resolve(destination);
    await restoreWorkspace(resolve(source), directory);
    console.log(`Verified workspace restored at ${join(directory, 'workspace.sqlite')}`);
  } else throw new Error('Usage: npm run backup -- <out.sqlite> or npm run restore -- <backup.sqlite> <new-directory>');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
