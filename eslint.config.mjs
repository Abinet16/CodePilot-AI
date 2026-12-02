import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // .claude/ holds local Claude Code worktrees: full copies of the repo that must not be linted twice.
    ignores: ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/coverage/**", "**/next-env.d.ts", ".claude/**", "**/test-results/**"],
  },
  {
    // Benchmark fixtures are deliberately buggy (and one carries a prompt injection); they are data, not code.
    ignores: ["tests/agent-evals/cases/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // Tool config files (jest.config.js etc.) are CommonJS running in Node.
    files: ["**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { module: "writable", require: "readonly", process: "readonly", __dirname: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // antd's index module runs code on import, so bundlers cannot tree-shake it and one
    // `import { Button } from "antd"` ships every component. Import each from antd/es/<component>.
    files: ["apps/web/src/**/*.ts", "apps/web/src/**/*.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { paths: [{ name: "antd", message: "Import from antd/es/<component> (types may come from antd).", allowTypeImports: true }] },
      ],
    },
  },
  {
    // NestJS relies on runtime class references for dependency injection.
    files: ["apps/api/**/*.ts", "apps/worker/**/*.ts"],
    rules: { "@typescript-eslint/consistent-type-imports": "off" },
  },
  {
    // Server code logs through @codepilot/observability (structured, context-tagged, secret-masked).
    files: ["apps/api/src/**/*.ts", "apps/worker/src/**/*.ts", "packages/*/src/**/*.ts", "services/*/src/**/*.ts"],
    ignores: ["**/*.spec.ts"],
    rules: { "no-console": "error" },
  },
);
