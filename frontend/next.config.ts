import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const config: NextConfig = {
  // The SDK is the repo's own off-chain package, linked from ../off-chain:
  // let the bundler see the whole repository, not just this folder.
  turbopack: { root: fileURLToPath(new URL("..", import.meta.url)) },
  transpilePackages: ["@capflow/sdk"],
};

export default config;
