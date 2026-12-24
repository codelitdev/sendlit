/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // The dashboard doesn't use next/image. Turning the optimizer off lets the
  // Docker image leave out sharp and libvips. Turn it back on, and remove the
  // sharp excludes below, before using it.
  images: { unoptimized: true },
  // Files Next.js traces into the standalone output but never loads here.
  outputFileTracingExcludes: {
    "*": [
      "../../node_modules/.bun/sharp@*/**",
      "../../node_modules/.bun/@img+*/**",
      "../../node_modules/.bun/node_modules/{sharp,@img}/**",
      // Metrics for next/font fallbacks, read only while building.
      "../../node_modules/.bun/next@*/node_modules/next/dist/server/capsize-font-metrics.json",
      // Only loaded when experimental React features are turned on.
      "../../node_modules/.bun/next@*/node_modules/next/dist/compiled/next-server/*-experimental.runtime.prod.js",
    ],
  },
  allowedDevOrigins: process.env.DEV_ALLOWED_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  env: {
    ITEMS_PER_PAGE: process.env.ITEMS_PER_PAGE || "10",
  },
  transpilePackages: [
    "@sendlit/api-contract",
    "@sendlit/email-editor",
    "@sendlit/email-blocks",
    "@codelitdev/design-system",
  ],
};

export default nextConfig;
