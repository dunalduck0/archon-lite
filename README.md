# Archon-Lite

Self-hosted coding agent for a small team. Release 1 provides a private workspace that admitted members sign in to with GitHub; Sessions arrive in Release 2. The only browser interface is Sessions; the application is deployed on Ubuntu, not Windows.

## Development and gate

Use Node.js 24 and npm. From the repository root:

```sh
npm ci
npm run gate
```

The gate typechecks, builds and tests. Integration tests require real PostgreSQL 17; they never fake it. For a standalone local PostgreSQL 17, set `PGHOST`, `PGPORT` (default `5432`), `PGUSER=archon`, `PGDATABASE=archon` and `PGPASSWORD` or `PGPASSWORD_FILE`. The gate's superuser credentials are test-only; it creates separate runtime and migration roles. `PGMIGRATE_PASSWORD` and `PGAPP_PASSWORD` can override the disposable test defaults. Web-only tests can run with `npm run build && node --test tests/web/*.test.mjs` and still require that database. To force the public registry if a developer npmrc points elsewhere, set `npm_config_registry=https://registry.npmjs.org` and `npm_config_replace_registry_host=npmjs`; CI and Docker set both explicitly. The gate rejects non-SHA-512 integrity values and non-public tarballs except the explicitly pinned GitHub release assets for `dunalduck0/redact`; npm's default rewriting of non-npm hosts is disabled so those assets retain their original URL.

## PostgreSQL 17 and CI mirror

Both deployment and CI use the official `postgres:17-bookworm` multi-platform image, pinned to `sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8`. The application image is `node:24-bookworm-slim`, pinned in `deploy/Dockerfile`. No PostgreSQL 16 or pgvector image is required. The CI **PostgreSQL mirror** job uses `skopeo copy --all` to preserve that digest and all architectures in `ghcr.io/dunalduck0/archon-lite/postgres:17-bookworm`. Publication is restricted to a push of `main`, with its login action pinned by commit SHA. Feature branches and PRs only read the mirror; if a digest is not mirrored yet, **Linux Verification Gate (Offline + Docker/Postgres Integration)** uses the same official digest directly. The main push publishes before tests; if the mirror is missing on a feature branch, no branch can publish it. The gate runs the policy hooks, `npm ci` and `npm run gate` with real PostgreSQL 17, and verifies private socket authentication and deployment checks. The mirror is linked to this repository through GitHub Actions on first publication; if GitHub does not automatically link it, the package owner must grant this repository Actions **Read** access in Package settings → Manage Actions access. Set the package public if fork PRs must pull it; fork tokens cannot publish to this package. The mirror job is idempotent and verifies the index digest after copying. For a new digest, update both `deploy/compose.yaml` and `.github/workflows/ci.yml` together.

`pg_textsearch` compatibility checked against its [upstream README](https://github.com/timescale/pg_textsearch#postgresql-version-compatibility): it supports PostgreSQL 17, 18 and 19; Linux prebuilt binaries exist for amd64 and arm64. The host is x86_64 (amd64); the chosen official PostgreSQL 17 image is multi-platform, including amd64 and arm64. Source builds use `pg_config`/PGXS and matching PostgreSQL 17 development headers (`postgresql-server-dev-17`), `make` and a compiler; the official runtime image alone is not a build environment. The extension must be in `shared_preload_libraries` and the server restarted, then `CREATE EXTENSION pg_textsearch` in the target database. R1 does not install or enable it; R5 should build it into a dedicated PostgreSQL 17 image with matching headers or use a compatible prebuilt binary, verify it on amd64 and preserve the digest. The version and ABI must match PostgreSQL 17.

## Operations

See [the operator guide](docs/operations.md) for setup, secrets and their recipients, GitHub sign-in and admission, deployment, live checks, backup, isolated restoration and rollback. The database is private; the app uses a restricted runtime role and separate credentials are used only for setup and migrations.
