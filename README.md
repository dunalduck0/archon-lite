# archon-lite
Compact, local-first, Linux-first coding-agent harness running 24/7 on Ubuntu 26 Server (sessions-only), accessed via browser over LAN / Tailscale HTTPS.

## CI Prerequisite: GHCR pgvector Mirror

GitHub Actions runners share outbound IP addresses and frequently hit Docker Hub anonymous pull rate limits when pulling `pgvector/pgvector:pg16`. To keep `npm run gate:integration` reliable in CI, `docker-compose.test.yml` pins the multi-arch image from GHCR (`ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:...`).

Whenever setting up the repository for the first time or bumping the pinned `pgvector:pg16` digest, mirror the image to GHCR from an operator machine:

1. **Install prerequisites** (`skopeo` and authenticated GitHub CLI `gh` with `write:packages` scope):
   ```bash
   sudo apt-get update && sudo apt-get install -y skopeo
   gh auth refresh -h github.com -s write:packages
   ```
2. **Run the mirror script** (reads the pinned digest from `docker-compose.test.yml`, copies all architectures with preserved digests, verifies the pushed manifest digest, and logs out of `ghcr.io`):
   ```bash
   npm run ops:mirror-pgvector
   ```
   Optional overrides: `npm run ops:mirror-pgvector -- --digest sha256:<64-hex> --owner <owner>`.
3. **Grant CI read access to the GHCR package**:
   In GitHub Packages for `archon-lite/pgvector`, either link the package to `dunalduck0/archon-lite` with **Read** access (Package settings -> Manage Actions access) or set the package visibility to **Public** so `GITHUB_TOKEN` in `.github/workflows/ci.yml` can pull it.

