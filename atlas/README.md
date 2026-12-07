# commandui: how it works

Mapped at 2026-12-07 from commit be282ca by Atlas 1.28.0.

## What this is

17 parts, mostly TypeScript (142 files), Rust (65), CSS (3), Astro (2), JavaScript (2), PowerShell (2) and HTML (1). Work enters through 9 doors; the busiest is CI, which reaches 10 parts. It deploys a site to GitHub Pages. People install the commandui-desktop desktop app. commandui-console, fuzz_persistence_io, fuzz_prompt_and_mock and fuzz_validate_plan are commands built from apps/console and fuzz (nothing ships them).

## What changed since 2026-12-05 (9ec0aa6)

- fuzz now imports runtime-persistence.
- fuzz now imports runtime-planner.
- CI's push trigger now also names `fuzz/**` and `osv-scanner.toml`.
- CI now also runs crates/runtime-core/src/time.rs, crates/runtime-persistence/src/time.rs and packages/domain/src/fuzz.test.ts.
- CI now also checks apps/console/src/main.rs, apps/desktop/src-tauri/src/lib.rs, apps/desktop/src-tauri/src/main.rs and 1 more.
- And 6 more changes to doors.
- CHANGELOG.md is now read by .github/workflows/release-desktop.yml.
- crates/runtime-persistence/ is now also read by fuzz/Cargo.toml.
- crates/runtime-planner/ is now also read by fuzz/Cargo.toml.
- And 3 more new writers and readers of places.
- fuzz is a new part, drawn from `fuzz/**`.
- 13 files added, 2 removed and 38 changed content, across 9 parts.

## What comes in

1. **CI.** On a pull request; on a push to main touching 21 paths; or by hand. Runs packaging/check-release-version.mjs, apps/console/src/app.rs, apps/console/src/event_sink.rs and 154 more; checks apps/console/src/main.rs, apps/desktop/src-tauri/src/lib.rs, apps/desktop/src-tauri/src/main.rs and 29 more.
2. **Release Desktop.** When a tag matching `v*` is pushed; or by hand. Runs packaging/check-release-version.mjs, packaging/pack-msix.ps1, apps/desktop/src-tauri/build.rs and 110 more; checks apps/desktop/src-tauri/src/lib.rs and apps/desktop/src-tauri/src/main.rs.
3. **Deploy site to GitHub Pages.** On a pull request touching 2 paths; on a push to main touching 2 paths; or by hand. Runs site/astro.config.mjs and site/src/.
4. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`37 9 * * 3`), Wednesday at 09:37 UTC; or by hand. Runs no file this map can see.
5. **commandui-desktop** (the desktop app people install). Runs apps/desktop/src-tauri/src/main.rs.
6. **commandui-console** (a command built from apps/console, which nothing ships). Runs apps/console/src/main.rs.
7. **fuzz_persistence_io** (a command built from fuzz, which nothing ships). Runs fuzz/fuzz_targets/fuzz_persistence_io.rs.
8. **fuzz_prompt_and_mock** (a command built from fuzz, which nothing ships). Runs fuzz/fuzz_targets/fuzz_prompt_and_mock.rs.
9. **fuzz_validate_plan** (a command built from fuzz, which nothing ships). Runs fuzz/fuzz_targets/fuzz_validate_plan.rs.

## What happens through CI

1. The workflow runs packaging/check-release-version.mjs in packaging, packages/api-contract/src/contracts.test.ts in api-contract, 7 files in console, 117 files in desktop, packages/domain/src/fuzz.test.ts, packages/domain/src/memoryDetectors.test.ts and packages/domain/src/workflowPersist.test.ts in domain, and 28 files in 4 more parts; it checks packages/api-contract/src/ in api-contract, apps/console/src/main.rs in console, apps/desktop/src-tauri/src/lib.rs and apps/desktop/src-tauri/src/main.rs in desktop, packages/domain/src/ in domain, crates/runtime-persistence/src/lib.rs in runtime-persistence, and 4 files in 2 more parts.
2. It writes to apps/desktop/src-tauri/gen/schemas/.
3. It uploads coverage to Codecov.

## Who reads the results

- **apps/desktop/src-tauri/gen/schemas/** has no reader in this repository.

## The other doors

**Release Desktop** runs packaging/check-release-version.mjs, packaging/pack-msix.ps1, apps/desktop/src-tauri/build.rs and 110 more, checks apps/desktop/src-tauri/src/lib.rs and apps/desktop/src-tauri/src/main.rs, reaches api-contract, domain, runtime-core, runtime-persistence, runtime-planner and state, writes to apps/desktop/src-tauri/gen/schemas/, and creates a GitHub release.

**Deploy site to GitHub Pages** runs site/astro.config.mjs and site/src/, and deploys the site on a push to main or by hand.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**commandui-desktop** (the desktop app people install) runs apps/desktop/src-tauri/src/main.rs and reaches runtime-core, runtime-persistence and runtime-planner.

**commandui-console** (a command built from apps/console, which nothing ships) runs apps/console/src/main.rs and reaches runtime-core and runtime-planner.

**fuzz_persistence_io** (a command built from fuzz, which nothing ships) runs fuzz/fuzz_targets/fuzz_persistence_io.rs and reaches runtime-persistence.

**fuzz_prompt_and_mock** (a command built from fuzz, which nothing ships) runs fuzz/fuzz_targets/fuzz_prompt_and_mock.rs and reaches runtime-planner.

**fuzz_validate_plan** (a command built from fuzz, which nothing ships) runs fuzz/fuzz_targets/fuzz_validate_plan.rs and reaches runtime-planner.

## What breaks what

- **runtime-planner** is imported by 3 parts (console, desktop, fuzz) and sits on the path of 6 doors.
- **domain** is imported by 3 parts (api-contract, desktop, state) and sits on the path of 2 doors.
- **runtime-core** is imported by 2 parts (console, desktop) and sits on the path of 4 doors.
- **runtime-persistence** is imported by 2 parts (desktop, fuzz) and sits on the path of 4 doors.
- **api-contract** is imported by 2 parts (desktop, state) and sits on the path of 2 doors.
- **state** is imported by 1 part (desktop) and sits on the path of 2 doors.
- **desktop** is imported by no other part and sits on the path of 3 doors.
- **fuzz** is imported by no other part and sits on the path of 3 doors.

## What tends to change together

- **apps/console/src/app.rs** and **apps/console/src/model.rs** changed together in 9 of 10 commits, inside the console part.
- **apps/console/src/model.rs** and **apps/console/src/ui.rs** changed together in 9 of 10 commits, inside the console part.
- **apps/console/src/input.rs** and **apps/console/src/model.rs** changed together in 8 of 9 commits, inside the console part.
- **apps/console/src/app.rs** and **apps/console/src/ui.rs** changed together in 9 of 11 commits, inside the console part.
- **crates/runtime-core/src/pty.rs** and **crates/runtime-core/src/services/session_service.rs** changed together in 12 of 15 commits, inside the runtime-core part.

Confidence is low: fewer than 25 source files reach 10 revisions in the window.

Window: 180 days; a pair counts from 3 shared commits, since 6 source files reach 10 revisions; the floor rises to 10 when 25 do.

## What no test touches

- **ui** is imported by no test.

console is tested only by the unit tests in its own files.

runtime-persistence is tested only by the unit tests in its own files.

## Written but never read

- **apps/desktop/src-tauri/gen/schemas/** is written by apps/desktop/src-tauri/build.rs (a build script) and read by nothing else in this repository.

## Helpers that look duplicated

These are candidates from names and call order, not a judgement.

- **utc_now_rfc3339** is exported by 3 parts (runtime-core, runtime-persistence and runtime-planner); with the same name in this many parts it is most likely a shared contract, not a copy.

## Generated, never hand-edited

- **apps/desktop/src-tauri/gen/schemas/** is written by apps/desktop/src-tauri/build.rs (a build script).

## Hand-authored

People write .claude/, .github/, docs/, packaging/, the repository root, site/ and winget/; 2 writes with paths built at run time may land here.

## Where to start

.github/workflows/ci.yml → packages/api-contract/src/errors.ts

Read those in order to follow one pull request end to end.

## What this map cannot see

- 1 import could not be resolved: `apps/desktop/src/app/AppShell.honesty.test.tsx` imports `./AppShell.tsx?raw`, which is not in this repository.
- 2 writes and 2 reads use paths built at run time and are not named here.
- 3 writes go to a temporary directory, not to this repository.
- 1 read goes to a path its caller passes, not to this repository.
- Statistics confidence is low: fewer than 25 source files reach 10 revisions in the window.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
