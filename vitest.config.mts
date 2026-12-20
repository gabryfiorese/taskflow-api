import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "file:./test.db",
      JWT_SECRET:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      JWT_ACCESS_EXPIRES_IN: "15m",
      REFRESH_TOKEN_TTL_DAYS: "7",
    },
  },
});
