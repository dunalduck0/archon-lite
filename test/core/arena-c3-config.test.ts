import assert from "node:assert/strict";
import test from "node:test";
import { resolveArenaCaptureConfig, resolveArenaRepository } from "../e2e/arena-c3-config.ts";

test("C3 captures use one isolated repository for session, API and Bob targets by default", () => {
  assert.deepEqual(resolveArenaCaptureConfig({}), {
    repository: "dunalduck0/archon-lite-arena-c3",
    owner: "dunalduck0",
    name: "archon-lite-arena-c3",
    bobRepository: "dunalduck0/archon-lite-arena-c3",
  });
  assert.deepEqual(resolveArenaCaptureConfig({
    C3_CAPTURE_REPOSITORY: "fixture-owner/fixture-repo",
    C3_CAPTURE_BOB_REPOSITORY: "fixture-owner/bob-repo",
  }), {
    repository: "fixture-owner/fixture-repo",
    owner: "fixture-owner",
    name: "fixture-repo",
    bobRepository: "fixture-owner/bob-repo",
  });
  assert.equal(resolveArenaCaptureConfig({ C3_CAPTURE_REPOSITORY: "fixture-owner/fixture-repo" }).bobRepository,
    "fixture-owner/fixture-repo");
});

test("C3 targets reject malformed input and retired shared repositories before any API or shell work", () => {
  for (const raw of ["", "../repo", "-option/repo", "owner/repo/name", "https://github.com/owner/repo",
    "owner/repo.git", " owner/repo", "owner/repo\n", "owner/repo;echo", "owner/..",
    "dunalduck0/archon-lite-arena", "dunalduck2/archon-lite-arena-bob"]) {
    assert.throws(() => resolveArenaRepository(raw), Error, raw);
  }
});
