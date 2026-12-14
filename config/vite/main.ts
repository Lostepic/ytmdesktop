import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: ".vite/main",
    rolldownOptions: {
      external: ["bufferutil", "utf-8-validate"]
    }
  },
  define: {
    YTMD_DISABLE_UPDATES: process.env.NODE_ENV === "development",
    YTMD_UPDATE_FEED_OWNER: "'Lostepic'",
    YTMD_UPDATE_FEED_REPOSITORY: "'ytmdesktop'"
  }
});
