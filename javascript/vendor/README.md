# Vendor Directory

Holds a dependency as a tarball only when the workspace needs a build that is
not on npm yet.

Vendored now: `langwatch-3.0.0-dev.otel3.tgz`
(sha256 `a200b5211299ee503bc5a6907f326409b1e95b356612a10ca5d1bce4c1f70cdc`),
the langwatch TypeScript SDK on OpenTelemetry JS 3.x, built from
langwatch/langwatch#9686 at `b3657b0764`. Every published langwatch up to
2.x still runs OpenTelemetry JS 2.x and registers its tracer provider through
a different copy of `@opentelemetry/api` than this package, so the workspace
is tested against the 3.0 build it is meant to run with. The published
`langwatch` range in `/javascript/package.json` requires 3.x; the override
only pins the workspace to this dev build until 3.0 is on npm. Point back at npm `langwatch@^3.0.0`
once it is published.

## Vendoring an unreleased build

1. In the source repo (`sdks/typescript` in langwatch/langwatch), set a
   prerelease version in `package.json` without committing it, run
   `pnpm run build` and `pnpm pack`, then restore `package.json`.
2. Copy the `.tgz` here and point the `langwatch` entry in `pnpm.overrides`
   in `/javascript/package.json` at `file:vendor/<tarball>`.
3. `pnpm install`, then commit the tarball and the lockfile together.
4. Once the version is on npm, remove that override, delete the tarball and
   run `pnpm install`, so the same code is not vendored twice.
