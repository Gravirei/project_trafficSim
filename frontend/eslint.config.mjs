import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import gwI18n from './eslint-rules/index.mjs';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    // Vendored browser bundles served as-is.
    'public/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
  {
    // Next 16 enables React Compiler's experimental hooks rules as errors.
    // This codebase predates them; adopting them needs a dedicated refactor.
    rules: {
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    // Display text comes from the message files. Tests may hold literals.
    files: ['src/components/**/*.{ts,tsx}', 'src/app/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    plugins: { 'gw-i18n': gwI18n },
    rules: { 'gw-i18n/no-literal-string': 'error' },
  },
]);

export default eslintConfig;
