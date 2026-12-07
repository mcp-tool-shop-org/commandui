# Contributing to CommandUI

Thank you for your interest in contributing to CommandUI.

## Development setup

Prerequisites:
- Node.js 22+ and `pnpm` 10 (`corepack enable`)
- Rust stable toolchain (`rustup`)
- On Linux: GTK/WebKit2GTK system libraries required by Tauri v2 (see `.github/workflows/ci.yml`)

Install JavaScript workspace dependencies:

```bash
pnpm install
```

## Verification before opening a pull request

Run the TypeScript type-check and test suite (including property-based fuzz tests):

```bash
pnpm verify
```

Run the Rust workspace test suite (including fuzz corpus regression tests):

```bash
cargo test --workspace
```

Check version alignment across manifests and packaging files:

```bash
node packaging/check-release-version.mjs --self
```

Verify dependency health:

```bash
pnpm audit --audit-level=high
```

## Pull request guidelines

- Target `main` with small, focused pull requests.
- Keep new or changed code covered by tests (`codecov.yml` enforces 90% coverage for Rust, TypeScript, and PR patches).
- Regenerate `atlas/` when adding, removing, or moving source files (`npx --yes @dogfood-lab/atlas@1.28.0 map`).
- Do not commit binaries, local database files, secrets, or machine-specific paths.

## Security disclosures

Do **not** open a public issue for security vulnerabilities. Follow [SECURITY.md](SECURITY.md) to report vulnerabilities privately via GitHub Security Advisories.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
