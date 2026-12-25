# 0015: Bundled Docker images on a minimal Bun base

- Status: accepted
- Date: 2026-12-25

## Context

The API image was 309 MB compressed (1.45 GB on disk). Almost all of it was
`node_modules`: `bun install --filter @sendlit/api` also installs the peer
dependencies of its packages and everything the email editor needs, including
Next.js, SWC, esbuild and icon sets the API never loads. The dashboard image
was 104 MB (393 MB on disk), mostly Node.js and two copies of libvips for an
image optimizer it doesn't use.

## Decision

- **The API ships a bundle.** `apps/api/scripts/build.ts` bundles every command
  someone runs in the container and leaves a one-line file at each command's
  original path, so `bun apps/api/src/index.ts`, `src/db/migrate.ts` and the
  operator CLIs are called as before. Source maps ship too (without the
  sources), so stack traces name the original files and lines.
- **Both images use the same base**: Bun's musl build, the Alpine packages it
  needs, a shell and CA certificates, on `scratch`. The dashboard runs on Bun
  instead of Node.js, like the rest of the platform. A host running both images
  stores the base once.
- **`next/image` optimization is off**, and sharp is left out.
- **Published layers use zstd**, which is about an eighth smaller than gzip.

## Consequences

- A new command that must run in the container has to be added to `ENTRYPOINTS`
  in `apps/api/scripts/build.ts`.
- A dependency that reads files next to its own code doesn't work in a bundle
  as is. Add it to `PATCHES`, or keep it external and copy it as is done for
  `swagger-ui-dist`. The build fails if a patched dependency changes.
- Development tools (drizzle-kit, tests, the OpenAPI generator) are not in the
  image. Run them from a checkout.
- Using `next/image` optimization means removing the sharp excludes in
  `apps/web/next.config.mjs` and shipping sharp's musl binaries again.
- Pulling the published images needs Docker 23+ or containerd 1.5+.
- What is left is mostly the Bun binary (about 30 MB of 37 MB compressed).
