// ESLint 9 flat configuration for the admin web app. `npm run lint` runs ESLint directly (the interactive `next lint` setup wizard cannot run unattended).
// ESLint's recommended rules + typescript-eslint's recommended rules (syntax-level, no type-aware linting); type correctness is enforced by `next build` / tsc.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The code carries `eslint-disable` comments for the React-hooks and Next rule sets; those plugins are not installed, so these empty stand-ins let the
// comments resolve (they check nothing). Install eslint-plugin-react-hooks / @next/eslint-plugin-next to enforce them for real.
const noop = { meta: { type: "suggestion", schema: [] }, create: () => ({}) };
const standIn = (...names) => ({ rules: Object.fromEntries(names.map((n) => [n, noop])) });

export default tseslint.config(
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts", "out/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { "react-hooks": standIn("exhaustive-deps"), "@next/next": standIn("no-img-element") },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  {
    // Existing code that predates this lint setup and is reported rather than failed: loose `any`s, one lazy require(), and regexes written with literal
    // runs of spaces. New code should avoid them; turn these to "error" once they have been cleaned up.
    files: ["**/*.ts", "**/*.tsx"],
    rules: { "@typescript-eslint/no-explicit-any": "warn", "@typescript-eslint/no-require-imports": "warn", "no-regex-spaces": "warn" },
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
  {
    // Tests: loosely typed test doubles are normal here.
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
