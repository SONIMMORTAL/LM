import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // One-off CommonJS maintenance scripts — they are meant to use require().
    "scripts/**",
    // three.js's Basis transcoder, copied unchanged (served to KTX2Loader, not our code).
    "public/room/basis/**",
  ]),
]);

export default eslintConfig;
