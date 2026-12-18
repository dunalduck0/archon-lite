# Operator recipe: npm-ci-v1

Run the trusted Archon-Lite distribution, **never code from the target checkout**.
Use a clean Linux job under the trusted service identity with the approved Node 24
distribution (including its bundled npm), matching the pinned check image and
platform. Do not provide credentials, user npm settings, repository mounts, an
existing download cache or a workspace. Restrict egress to the approved registry.
The check image and effective runtime are verified by the runner, not by this job.

1. Use a dedicated absolute, canonical, private (`0700`) operator directory on
   trusted storage outside all worktrees. Put only `package.json` and
   `package-lock.json` copied from the trusted revision in its `inputs/` directory.
2. Independently review the revision, registry, dependency graph, compatibility
   and hashes. Write `approval.json` (`0600`) in the operator directory, not
   under `inputs/` or in an artifact. Required fields (replace placeholders):

   ```json
   {
     "repoId": 17,
     "revision": "<40 lowercase hex>",
     "manifestHash": "<SHA-256 of exact package.json bytes>",
     "lockHash": "<SHA-256 of exact package-lock.json bytes>",
     "registry": "https://registry.npmjs.org",
     "image": "node@sha256:<64 lowercase hex>",
     "node": "<exact 24.x.y>",
     "npm": "<exact x.y.z>",
     "platform": "linux-x64",
     "policy": "npm-ci-v1"
   }
   ```

3. From the trusted installation run
   `node --import tsx src/sandbox/prepare-inputs.ts /absolute/operator-directory`.
   This is not a broker command or agent tool. Exit 0 verifies a hit or seals
   a new tree. Exit 1 requires operator inspection. Never auto-retry or repair
   a partial, changed or untrusted artifact. After a hard interruption, isolate
   the failed directory and use a fresh reviewed location.

This conservative profile accepts lock v3, exact direct versions, canonical
registry tarball URLs with SHA-512 integrity and a fully installable graph.
It refuses unsupported metadata, install/prepare scripts, native build steps,
missing packages/binaries and non-contained links. The job serves only verified
tarballs to `npm ci --ignore-scripts --no-audit --no-fund` over private loopback.
Only the local registry fixture uses an HTTP loopback origin; use HTTPS otherwise.
The job discards scratch and the download cache. The key hashes the entire
approval file; even a byte change needs a new operator decision.

Keep the approval and `<key>.sha256` receipt trusted and separate from the
read-only `<key>.tree`. With the broker's stable hold, `lookupInputs` takes the
operator root, owned worktree and actual target pins. A hit identifies **only**
the tree for a read-only `node_modules` mount. Never expose the parent directory,
charge a miss to the agent, or install during a check. Removing approval denies
subsequent lookups.
