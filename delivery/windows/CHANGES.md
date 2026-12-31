# Changes and limits for local delivery

[中文](CHANGES.zh.md) · [User guide](README.md) · [Recovery](RECOVERY.md)

## Identify the build

The development package version is `0.2.1-rc.3`. This directory is a local verification build. Identify a specific copy by `release`, `revision`, `node`, `browser`, `lock` and the file inventory `digest` in `release.json`. Use `pcs --data check-install` for the version, manifest hash and file check. Different builds may share a version number.

## Features
- Manage project memory shows seven days of shadow counts and downloads a content-free comparison. Use `pcs --data shadow-summary` to check for gaps. Automatic injection remains off by default.
- The bookshelf can delete a project after confirmation and refuses deletion while tasks are active. Restore from an exported file or the backup guide afterwards.
- The graph can show a local koi pond with a separate settings page that saves season, weather, speed, transparency, saturation and local fish records. Fish and preferences stay in the current browser and never read project or model data.
- Owners can review and deliver a local text report from the board. The inbox links each outstanding decision to its task. Older builds may refuse histories containing report decisions. Keep the application and the pre-upgrade snapshot.

- In Project data, review transport requests and missing usage. Inspect original memory excerpts, pause or resume access, pin a fact or confirm removal.
- Export project evidence. Preview, import, inspect, save or remove a read-only copy in a workspace with no existing project. Unchecked import and removal receipts appear in the inbox.
- Create a synthetic sample and reconcile source rows, hashes and differences independently. Offline diagnostics use fixed categories and aggregate counts.
- Snapshot format 2 in the self-contained package records the creating program's manifest hash. Format 1 remains readable. Session preview uses the current migration chain and retains previous generations. Older programs may reject projects with an imported history or paused memory. Roll back with the old program and a snapshot taken before upgrading.

- The upgrade preview checks each saved primary Session against its workspace directory and compares the stored compression with `targetCompression`. Use [Recovery](RECOVERY.md) to select uncompressed storage when needed.

- The Windows folder keeps private dependencies close to their consumers when every affected package needs the same copy. Installation checks still verify every file and reject missing launcher targets or trial materials.

## Scope

Use Windows x64, one local owner and a loopback address. Real requests require authorization for the selected endpoint. Three configured tiers do not establish successful cross-model switching. Controlled tests are blocked without full confinement. Manual inspection cannot replace mandatory execution receipts. New-user recognition, task evaluation, consecutive trials and release decisions have separate acceptance records. Future extensions, cloud service, external guests and device control remain outside this release scope.

## Licenses and notices

The directory includes `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`. The repository list also covers other distributions. Links into the full source tree may be unavailable here. See `packages.json` for actual runtime dependencies and their notice files or inherited project licenses. The runtime license is in `runtime/LICENSE`. Office components retain their supplied notices and source materials.

For missing package files, the assembler matches the exact package, version and declared license against a local catalog. It verifies each supplemental text by SHA-256 and records its source in `packages.json`. A changed declaration or damaged file stops assembly. An unknown version stays on the review list.

`notice-review.json` lists missing or conflicting notices. For standardwebhooks 1.1.1, the JavaScript manifest declares MIT while the upstream root includes Apache-2.0. The supplement includes both texts for review. The installation check does not grant distribution rights.
