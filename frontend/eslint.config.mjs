import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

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
]);

export default eslintConfig;
