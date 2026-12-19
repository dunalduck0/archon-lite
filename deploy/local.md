# Local development

## Windows snapshot capture

Run from the root of the authorized Windows worktree with **Git and Node 24**
on `PATH`. Node runs this TypeScript file directly. No npm, npx, tsx or
`node_modules` is needed. Set `$approvedPin` to the independently approved
full 40-character commit ID. Pass each intended **untracked** file separately,
using exact repository-relative names with `/`, not directories or globs:

```powershell
node tests\development\delta.ts $approvedPin 'tests/fixtures/new file.bin' 'notes.txt'
```

Omit the path arguments if no untracked files belong in the snapshot. The pin
must match HEAD. Index membership selects tracked paths, including staged
renames; the bytes come from disk, including further edits, CRLF and deletions.
Windows uses index executable modes and `100644` for new untracked files.
Unselected untracked files stay out. Missing or ignored selections, ambiguous
names, links, unsupported index states and changed inputs fail the run.

The test checks the raw blob export against the pinned Git tree, builds a
binary patch in a disposable Git database, and applies it both there and to a
separate export without Git metadata. It compares paths, modes and SHA-256
byte hashes to the Windows inventory, then removes the temporary files. Only
the pin and counts are printed on success. Exit 1 means no verified snapshot;
resolve the reported condition and rerun. No transfer or installation occurs.

The separate Linux regression still uses locked dependencies:
`npx vitest run --project unit tests/unit/development/delta.test.ts`.
