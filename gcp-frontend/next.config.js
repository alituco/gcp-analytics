/**@type {import('next').NextConfig} */
const path = require("path");
const isProd = process.env.NODE_ENV === "production";

// Backend origin for the /api/* dev proxy rewrite (override with NEXT_PUBLIC_BACKEND_ORIGIN)
const BACKEND_ORIGIN =
  process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://localhost:4000";

const nextConfig = {
  // Option A: do NOT use static export. This allows runtime/authenticated pages.
  // output: "export",
  reactStrictMode: false,
  // Authorization codes and OAuth state must not appear in development logs.
  logging: {
    incomingRequests: {
      ignore: [
        /^\/api\/auth\/cognito\/callback(?:[/?]|$)/,
        /^\/api\/access\/(?:enrollment|invitations)(?:[/?]|$)/,
      ],
    },
  },
  experimental: {
    // Match the backend's bounded Athena timeout so CSV exports are not
    // interrupted by Next's default 30-second rewrite proxy timeout.
    proxyTimeout: 120_000,
  },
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

  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Vary", value: "Cookie, X-Access-Context, X-Act-As-User" },
        ],
      },
    ];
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
