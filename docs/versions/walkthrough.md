# Current live acceptance index

This index supplements the [historical Edge walkthrough](evidence/e2e/README.md).
It links actual committed evidence, not a claim that one run proved everything.
The independent round-5 report passed S1–S3, S5–S6, S8/S8B/S9 and U1–U4/R1.
It found S7, fixed and freshly exercised on the subsequent frozen
`cbe8266b37ffca198169564f88a8adc30dce005d` build. Independent retesting of
later delivery remains separate from those reports.

**Latest frozen delivery:** `f1c1c2faf939184265ed9b18d7a38de373aa03db`
at <https://192.168.1.55:4343>. The [fresh restart-authorship proof](evidence/e2e-restart-authorship/README.md)
closes the remaining S2 live path: Alice's original PR54 is updated and
committed as Alice after the actual restart while Bob holds the turn, then
genuinely approved and merged. Bob's queued task finishes under Bob. The same
restart preserves another stopped run until Alice resumes/answers.
[Delivery 41](evidence/41-restart-authorship.json) retains the producer error
and same-checkpoint continuation; there was no second deployment.

The earlier [trusted-reviewer walkthrough](evidence/e2e-final-delivery/README.md)
shows Alice's real trusted-reviewer request, same-PR repair and approved-head
merge, the Home mark and Bob's exact pipeline. [Delivery 40](evidence/40-final-delivery.json)
records preserved sessions/configuration and exact-source CI. Production
`src/` is byte-identical to the S7 fix; this finishes fixture, tooling and
documentation work. This green-CI review repair does not replace the earlier
actual failing-CI S8 or three-repair S8B evidence.

| Target scenario | Latest evidence and limits |
|---|---|
| S1: shared admitted workspace | [Alice/Bob pages](evidence/e2e/README.md#s1-shared-session); independent round-5 pass. A fresh third-account sign-in is a separate human step, not replaced by anonymous denial. |
| S2: authored turns and queue | [Fresh live PR-after-restart proof](evidence/e2e-restart-authorship/README.md#s2-restart-authorship): real running container, Bob queued/Stop 403, one PR with Alice-authored pre/post-restart commits, genuine approved-head merge and Bob result. |
| S3: Stop, Answer and Resume | [Fresh stopped/restart/Resume](evidence/e2e-restart-authorship/README.md#s3-stop-resume) and independent round-5 pass. Only original submitters have controls. |
| S4: genuine service-side revoke | **UNTESTED — explicitly deferred by the user.** Service-double rejection tests are not a live revoke. |
| S5: Sessions and Memory | [Live tool workflow](evidence/e2e/README.md#s5-shared-memory), independent round-5 pass; independent-pool PostgreSQL admission/update rollback proof. |
| S6: restart recovery | [Actual server interruption](evidence/e2e/README.md#s6-restart-recovery), independent round-5 pass. No shared-host reboot was performed. |
| S7: dev-container isolation and persistence | [Actual removal/Resume](evidence/e2e/README.md#s7-container-removal); [fresh Bob shell/isolation and Alice literal argv](evidence/e2e-round5-shell/README.md), [delivery 38](evidence/38-round5-shell-delivery.json). S7 round-5 regression fixed; new independent acceptance is not invented. |
| S8: CI/review repair to safe merge | [PR23 actual missing-banner failure through same-PR merge](evidence/e2e-round4/README.md); [PR25 three repairs then fourth-request block](evidence/e2e-round4-budget/README.md). Independently verified in round 5. |
| S9: no unsafe merge | Independent round-5 pass plus scoped current-head/uncertain-result regression tests and historical lost-response [evidence 09](evidence/09-v16-live-proof.txt). A successful ordinary merge is not a new lost-response test. |
| U4: live multi-PR status | [Fresh pending to passing/passing/failing without reload](evidence/e2e-round4-ci/README.md); independent round-5 pass. |

Use the [operator/user guide](../user-guide.md) for daily operation and
[fixture guide](../test-repository.md) for reproducible isolated acceptance.
Do not run the historical destructive full walkthrough against a build owned
by an independent tester. New proof targets default to the isolated C3 repo;
historical URLs remain unchanged.
