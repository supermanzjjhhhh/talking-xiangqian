import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  // Set CLOUDFLARE_ACCOUNT_ID env var (or rely on `cf` CLI login) when deploying.
  worker: {
    name: "talking-xiangqian",
    entrypoint: "./src/worker/index.ts",
    compatibilityDate: "2026-12-21",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    // Optional: bind your own custom domain here when deploying.
    // domains: ["your-domain.example.com"],
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
      headSamplingRate: 1,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.05,
        persist: true,
      },
    },
    env: {
      AI: bindings.ai(),
    },
  },
});
