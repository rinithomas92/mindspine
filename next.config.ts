import type { NextConfig } from "next";
const config: NextConfig = {
  turbopack: { root: process.cwd() },
  serverExternalPackages: ["exceljs"],
  // Create Patient / Add Clinician embed a profile picture and (for clinicians) a practice logo
  // as base64. Two 1.5 MiB images fit under this cap with room for form fields.
  experimental: { serverActions: { bodySizeLimit: "4352kb" } },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};
export default config;
