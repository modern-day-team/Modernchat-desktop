import { globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import pluginOxlint from "eslint-plugin-oxlint";
import skipFormatting from "eslint-config-prettier/flat";

// 桌面端配置：React 19 + TS 前端（oxlint 负责 correctness，eslint 补 TS 规则）。
export default tseslint.config(
  {
    name: "desktop/files-to-lint",
    files: ["src/**/*.{ts,tsx,mts}"],
  },

  globalIgnores(["**/dist/**", "**/src-tauri/target/**", "**/node_modules/**"]),

  tseslint.configs.recommended,

  ...pluginOxlint.buildFromOxlintConfigFile(".oxlintrc.json"),

  skipFormatting,
);
