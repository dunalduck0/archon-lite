import assert from "node:assert/strict";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

const repository = "dunalduck0/archon-lite-arena-c3";
const identity = createIdentityStore(resolveIdentityConfigFromEnv());
await identity.migrate();
try {
  const token = await identity.requireCredential("371530974", "githubToken");
  async function request(endpoint: string, method = "GET"): Promise<Response> {
    const response = await fetch(`https://api.github.com${endpoint}`, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    });
    console.log(JSON.stringify({ producer: "test/e2e/accept-c3-collaborator.ts",
      actor: "dunalduck2", caller: "operator-setup", method, endpoint, status: response.status }));
    assert.ok(response.ok, `Bob invitation setup failed with HTTP ${response.status}; no fallback identity was used.`);
    return response;
  }
  const profile = await (await request("/user")).json() as { id: number; login: string };
  assert.equal(profile.id, 371530974);
  assert.equal(profile.login, "dunalduck2");
  for (let page = 1; page <= 10; page++) {
    const invitations = await (await request(`/user/repository_invitations?per_page=100&page=${page}`)).json() as
      Array<{ id: number; repository: { full_name: string } }>;
    const invitation = invitations.find((item) => item.repository.full_name === repository);
    if (invitation) {
      assert.ok(Number.isSafeInteger(invitation.id) && invitation.id > 0);
      await request(`/user/repository_invitations/${invitation.id}`, "PATCH");
      break;
    }
    if (invitations.length < 100) break;
    assert.ok(page < 10, "Invitation list exceeded the bounded setup search");
  }
  const access = await (await request(`/repos/${repository}`)).json() as { permissions?: { push?: boolean } };
  assert.equal(access.permissions?.push, true, "Bob does not have write access to the isolated test repository");
  console.log(JSON.stringify({ repository, actor: profile.login, writeAccessVerified: true, newSignIn: false }));
} finally {
  await identity.dispose();
}
