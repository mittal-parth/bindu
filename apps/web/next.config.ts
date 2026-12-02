import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
  // Caddy routes this directly in deployment; local development also works
  // without a reverse proxy. No provider tokens are sent to an arbitrary URL.
  async rewrites() {
    const origin = process.env.BINDU_API_ORIGIN || "http://127.0.0.1:3001";
    return [{ source: "/api/bindu/:path*", destination: `${origin}/api/bindu/:path*` }];
  },
};
export default nextConfig;
