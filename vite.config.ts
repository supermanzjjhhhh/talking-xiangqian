import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig(({ mode }) => ({
  plugins: [
    cloudflare({
      remoteBindings: mode !== "e2e",
    }),
  ],
  build: {
    target: "es2022",
    outDir: "dist",
  },
}));
