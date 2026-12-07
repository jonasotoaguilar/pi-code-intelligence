# Changelog

All notable changes to this package are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-07

### Added

- Runnable Pi package scaffold: explicit `pi.extensions` manifest, ESM TypeScript with no
  build step, Node `>=22.19.0` engine floor, TypeBox and Pi host pinned as peer and
  development dependencies, committed npm lockfile, no install-time scripts.
- Single auto-loaded entry point (`extensions/index.ts`) that registers handlers only and
  delegates to `lib/pi`.
- Host capability detection (`lib/pi/host/capabilities.ts`) and the read-only
  `code-intelligence doctor` command reporting host capabilities and package version.
- CI-style checks: import-boundary check for the architecture dependency table, packaged
  file allowlist check, and a credential-free Pi host smoke test.
