import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// No incremental cache: every page reads live chain state through /api/chain.
export default defineCloudflareConfig({});
