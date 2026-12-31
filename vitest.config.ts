import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: ["tests/*.test.ts"],
          exclude: ["tests/e2e/**", "node_modules/**", "dist/**"],
        },
      },
      {
        test: {
          name: "client",
          environment: "jsdom",
          environmentOptions: {
            jsdom: {
              url: "https://xiangqian.test/",
            },
          },
          include: ["tests/client/**/*.test.ts"],
          exclude: ["node_modules/**", "dist/**"],
        },
      },
    ],
  },
});
