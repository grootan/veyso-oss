import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.vite/**",
      "storage/**",
      "work/**",
      "outputs/**",
      "prisma/migrations/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
    },
    rules: {
      // An unused parameter is often deliberate (a handler signature, a
      // discarded first argument); an underscore prefix says so.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "no-console": ["warn", { allow: ["info", "warn", "error"] }],
      eqeqeq: ["error", "smart"],
    },
  },
  {
    // Tests reach into internals and assert on shapes; the strictest rules get
    // in the way there without buying anything.
    files: ["tests/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // The browser extension is plain JS loaded unpacked by Chrome — no build
    // step — so it gets the extension globals rather than the Node ones.
    files: ["apps/extension/**/*.js"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.webextensions },
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
    },
    rules: { "no-console": ["warn", { allow: ["info", "warn", "error"] }] },
  },
  {
    // Node scripts that drive a browser: they run under Node, but the callbacks
    // they pass to `page.evaluate` execute in the page and reference `chrome`
    // and `document`, so both sets of globals are legitimate here.
    files: ["apps/extension/test/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, ...globals.webextensions },
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
    },
    rules: { "no-console": "off" },
  },
  {
    files: ["apps/cli/**/*.ts", "scripts/**/*.js"],
    rules: { "no-console": "off" },
  },
);
