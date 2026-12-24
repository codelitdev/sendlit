import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Bundles the API for its Docker image (apps/api/Dockerfile), so the image
 * carries the code the API runs instead of the whole dependency tree.
 *
 * `bun scripts/build.ts <outdir>` writes a copy of `apps/api` that holds only:
 * - `dist/`: the bundled entry points, with source maps so stack traces still
 *   name the original files and lines;
 * - a one-line file at each entry point's original path, so commands such as
 *   `bun apps/api/src/db/migrate.ts` are the same as in the repository;
 * - `drizzle/`: the SQL migrations and their journal;
 * - `node_modules/swagger-ui-dist`: the static files behind the API docs page.
 */

const root = resolve(import.meta.dir, "..");

/** Everything someone runs in the container: the service, its one-shot jobs
 * and the operator CLIs. A new command must be added here to be shipped. */
const ENTRYPOINTS = [
  "src/index.ts",
  "src/db/migrate.ts",
  "src/bootstrap-cli.ts",
  "scripts/abuse.ts",
  "scripts/billing.ts",
  "scripts/token.ts",
];

/** Dependencies that look for files next to themselves, which a bundle does
 * not have. The build fails if an upgrade changes the code replaced here. */
const PATCHES: { file: RegExp; find: string; replace: string }[] = [
  {
    // The worker behind synchronous XMLHttpRequest. The API only parses HTML
    // with jsdom and never runs scripts; jsdom handles a missing worker.
    file: /\/jsdom\/lib\/jsdom\/living\/xhr\/XMLHttpRequest-impl\.js$/,
    find: 'require.resolve ? require.resolve("./xhr-sync-worker.js") : null',
    replace: "null",
  },
  {
    // The library version ioredis reports to Redis (shown by CLIENT LIST).
    file: /\/ioredis\/built\/utils\/index\.js$/,
    find: 'await fs_1.promises.readFile(filePath, "utf8")',
    replace: 'JSON.stringify(require("../../package.json"))',
  },
];

const outdir = process.argv[2] && resolve(process.argv[2]);
if (!outdir) {
  console.error("Usage: bun scripts/build.ts <outdir>");
  process.exit(1);
}
await rm(outdir, { recursive: true, force: true });

const applied = new Set<RegExp>();
const result = await Bun.build({
  entrypoints: ENTRYPOINTS.map((entry) => join(root, entry)),
  root,
  outdir: join(outdir, "dist"),
  target: "bun",
  splitting: true,
  sourcemap: "linked",
  // Names stay readable: some libraries, and error reports, use them.
  minify: { syntax: true, whitespace: true, identifiers: false },
  // Read NODE_ENV when the container runs, not when the image is built.
  define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
  // Served from disk by swagger-ui-express.
  external: ["swagger-ui-dist"],
  plugins: [
    {
      name: "bundled-dependency-patches",
      setup(build) {
        for (const { file, find, replace } of PATCHES) {
          build.onLoad({ filter: file }, async ({ path }) => {
            const source = await Bun.file(path).text();
            if (!source.includes(find)) {
              throw new Error(`${path} no longer contains: ${find}`);
            }
            applied.add(file);
            return { contents: source.replace(find, () => replace), loader: "js" };
          });
        }
      },
    },
  ],
});
const missed = PATCHES.filter(({ file }) => !applied.has(file));
if (missed.length > 0) {
  throw new Error(`No bundled file matched ${missed.map((p) => p.file).join(", ")}`);
}

// Source maps embed every original source, which is most of their size and is
// not needed to resolve a file and line.
for (const output of result.outputs) {
  if (output.kind !== "sourcemap") continue;
  const map = await Bun.file(output.path).json();
  // Bun rejects a map without this field, so blank the entries instead.
  map.sourcesContent = map.sources.map(() => "");
  await writeFile(output.path, JSON.stringify(map));
}

for (const entry of ENTRYPOINTS) {
  const target = join(outdir, entry);
  const bundled = join(outdir, "dist", entry.replace(/\.ts$/, ".js"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `import "${relative(dirname(target), bundled)}";\n`);
}

await cp(join(root, "package.json"), join(outdir, "package.json"));
await cp(join(root, "drizzle"), join(outdir, "drizzle"), {
  recursive: true,
  // Snapshots are only for generating the next migration.
  filter: (path) => !path.endsWith("_snapshot.json"),
});

const swaggerUi = dirname(
  Bun.resolveSync(
    "swagger-ui-dist/package.json",
    dirname(Bun.resolveSync("swagger-ui-express", root)),
  ),
);
await cp(swaggerUi, join(outdir, "node_modules/swagger-ui-dist"), {
  recursive: true,
  dereference: true,
  // Not loaded by the docs page: builds for bundlers, and source maps.
  filter: (path) => !/\.map$|\.es-bundle|-es-bundle|sizes\..*\.txt$/.test(path),
});
