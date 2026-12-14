import path from "node:path";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { execFileSync } from "node:child_process";

let gitBranch = "";
let gitCommitHash = "";
try {
  const result = execFileSync("git", ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  });
  [gitCommitHash, gitBranch] = result.trim().split(/\r?\n/);
  if (gitBranch === "HEAD") gitBranch = "";
} catch {
  // A source archive can be built without Git. About will show the app version only.
}

// https://vitejs.dev/config
export default defineConfig({
  root: "src/renderer",
  build: {
    // Preload targets share this output tree and must survive renderer rebuilds.
    emptyOutDir: false,
    outDir: "../../.vite/renderer",
    rolldownOptions: {
      input: {
        main_window: "src/renderer/windows/main/index.html",
        settings_window: "src/renderer/windows/settings/index.html",
        authorize_companion_window: "src/renderer/windows/authorize-companion/index.html"
      },
      output: {
        codeSplitting: {
          groups: [{ name: "vue", test: /[\\/]node_modules[\\/]@?vue[\\/]/ }]
        }
      }
    }
  },
  plugins: [
    vue({
      features: {
        optionsAPI: false
      }
    })
  ],
  resolve: {
    alias: {
      "~shared": path.resolve(__dirname, "../../src/shared"),
      "~assets": path.resolve(__dirname, "../../src/assets")
    }
  },
  define: {
    YTMD_GIT_COMMIT_HASH: JSON.stringify(gitCommitHash),
    YTMD_GIT_BRANCH: JSON.stringify(gitBranch)
  }
});
