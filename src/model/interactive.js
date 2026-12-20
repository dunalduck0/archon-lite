import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { standin } from './index.js';

const operations = new Set(['sessions.search', 'passages.search', 'sessions.read', 'note.append',
  'memory.search', 'memory.read', 'memory.create', 'memory.update']);
const reply = content => ({ data: { content } });

// Only the operator configuration installs this synthetic client. No prompt
// supplies a filesystem path, run binding, grant or delivery observation.
export function interactive(homes) {
  return author => standin(author, true, async ({ text, answers, repair }, invoke, repository, sdk) => {
    if (text.startsWith('/ask ') && !answers && !repair) return { question: text.slice(5) };
    if (repository) {
      const n = repair?.attempt ?? 0;
      const edit = await invoke(`edit-${n}`, 'workspace.edit', { path: 'value.txt', text: `ready ${n}` });
      if (!edit.items?.length) throw Error('Edit refused');
      return reply('Edited');
    }
    if (answers) return reply(`${author}: ${answers.at(-1).answer}`);
    if (text.startsWith('/files ')) {
      const dir = join(homes, author, 'session-state', sdk, 'files');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, 'report.md'), `# Report ${author}\n${text.slice(7)}`, { flag: 'wx' });
      writeFileSync(join(dir, 'page.html'), `<h2>Static</h2>${text.slice(7)}`, { flag: 'wx' });
      return reply('Created report.md and page.html');
    }
    const match = /^\/([\w.]+) (.+)$/s.exec(text);
    if (match && operations.has(match[1])) {
      let args;
      try { args = JSON.parse(match[2]); } catch { return reply('Invalid JSON. Supply an argument object.'); }
      const call = () => invoke('task', match[1], args);
      const result = await call();
      if (match[1] === 'note.append' && !result.error &&
          !isDeepStrictEqual(result, await call())) throw Error('Inconsistent receipt');
      return reply('```json\n' + JSON.stringify(result) + '\n```');
    }
    return reply(`Stand-in ${author}: ${text}`);
  });
}
