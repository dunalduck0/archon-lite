import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => {
    const path = `${root}/${entry.name}`;
    if (entry.isDirectory()) return files(path);
    if (!entry.isFile()) throw new Error('Unexpected candidate input type');
    return [path];
  }))).flat();
}

const paths = [...await files('src'), ...await files('tests'), 'package.json', 'package-lock.json', 'tsconfig.json'].sort();
const manifest = createHash('sha256');
for (const path of paths) {
  manifest.update(`${path}\t${createHash('sha256').update(await readFile(path)).digest('hex')}\n`);
}
console.log(`${paths.length} files: ${manifest.digest('hex')}`);
