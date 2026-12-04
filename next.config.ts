import type { NextConfig } from "next";

const e2eDist = process.env.NEXT_DIST_DIR;
const distDir = e2eDist === ".next-e2e-setup" || e2eDist === ".next-e2e-desk" ? e2eDist : undefined;

const nextConfig: NextConfig = {
  ...(distDir ? { distDir } : {}),
  serverExternalPackages: ["unpdf", "mammoth"],
  experimental: {
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
