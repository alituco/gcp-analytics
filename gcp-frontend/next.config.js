/**@type {import('next').NextConfig} */
const path = require("path");
const isProd = process.env.NODE_ENV === "production";

// For local parity with hosted, default backend to :4001 (override with NEXT_PUBLIC_BACKEND_ORIGIN as needed)
const BACKEND_ORIGIN =
  process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://127.0.0.1:4001";

const nextConfig = {
  // Option A: do NOT use static export. This allows runtime/authenticated pages.
  // output: "export",
  reactStrictMode: false,
  // trailingSlash is mainly useful for static export; keep disabled for normal Next hosting.
  trailingSlash: false,
  basePath: isProd ? "" : undefined,
  assetPrefix: isProd ? "" : undefined,
  images: {
    loader: "imgix",
    path: "/",
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  sassOptions: {
    includePaths: [path.join(__dirname, "public/assets/scss")],
    silenceDeprecations: ["legacy-js-api"],
    quietDeps: true,
  },

  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${BACKEND_ORIGIN}/api/:path*`,
      },
    ];
  },

  // exportPathMap is only for `next export` and must be removed for normal builds.
};

module.exports = nextConfig;
