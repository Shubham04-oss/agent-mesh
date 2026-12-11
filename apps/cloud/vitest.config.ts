import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // The Workers runtime module does not exist under Node; tests use a minimal stub.
      "cloudflare:workers": fileURLToPath(new URL("./src/test/cloudflare-workers-stub.ts", import.meta.url)),
    },
  },
});
