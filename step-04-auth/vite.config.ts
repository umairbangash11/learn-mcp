import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Cloudflare's Vite plugin reads cloudflare.config.ts, runs the Worker in the
// real Workers runtime under `cf dev`, and builds it for `cf deploy`.
export default defineConfig({
  plugins: [cloudflare()],
});
