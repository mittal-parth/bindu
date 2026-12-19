import type { NextConfig } from "next";
import { randomUUID } from "node:crypto";

const nextConfig: NextConfig = {
  // Next inlines the same public release identifier in the browser and server bundles.
  env: { BINDU_WEB_BUILD: randomUUID() },
  async headers() {
    return [{ source: "/sw.js", headers: [
      { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
      { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
    ] }];
  },
  experimental: { proxyClientMaxBodySize: "51mb" },
  turbopack: {
    resolveAlias: {
      dcv: "./public/nice-dcv-web-client-sdk/dcvjs-esm/dcv.js",
      "dcv-ui": "./public/nice-dcv-web-client-sdk/dcv-ui/dcv-ui.js",
    },
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  // Caddy routes this directly in deployment; local development also works
  // without a reverse proxy. No provider tokens are sent to an arbitrary URL.
  async rewrites() {
    const origin = process.env.BINDU_API_ORIGIN || "http://127.0.0.1:3001";
    return [{ source: "/api/bindu/:path*", destination: `${origin}/api/bindu/:path*` }];
  },
};
export default nextConfig;
