import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  serverExternalPackages: ["vgpu", "@vgpu/adapter-node", "@vgpu/core", "webgpu", "sharp"],
  outputFileTracingIncludes: {
    "/api/mcp": [
      "./node_modules/webgpu/dist/linux-x64.dawn.node",
      "./node_modules/webgpu/dist/darwin-universal.dawn.node",
      "./vendor/lavapipe/*",
      "./vendor/fonts/*",
    ],
  },
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.wgsl": {
        loaders: ["@vgpu/wgsl/loader-webpack"],
        as: "*.js",
      },
    },
  },
  webpack(config) {
    config.module.rules.push({
      test: /\.wgsl$/,
      loader: "@vgpu/wgsl/loader-webpack",
    });
    return config;
  },
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/well-known/oauth-protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/:path*",
        destination: "/api/well-known/oauth-protected-resource",
      },
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/well-known/oauth-authorization-server",
      },
      {
        source: "/.well-known/openid-configuration",
        destination: "/api/well-known/oauth-authorization-server",
      },
    ];
  },
};

export default nextConfig;
