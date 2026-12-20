# Arena c4 release workflow

- For c4 v0.4, start from released c4 v0.3 (`91f1b86`). Do not create, update, or merge pull requests for this release.
- Subordinate agents do not commit or push. They leave their work in the working tree and report the verification performed and any blockers.
- Only the contestant may commit or push. After verifying the integrated release against the active design, the contestant may create one release commit and push it only to `refs/heads/arena/c4-sol`. If verification is incomplete or fails, do not publish.
