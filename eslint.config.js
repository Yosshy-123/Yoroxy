/*
 * ESLint flat config (ESLint 9+).
 *
 *   npm run lint
 *
 * Three kinds of source live in this repo, each with different globals:
 *   - public/assets/js/**  classic browser <script>s (not modules); the
 *                          bundles under public/assets/dist/ are generated
 *                          from them and are not linted
 *   - index.js, src/**, scripts/**
 *                          Node ES modules (the HTTP server, maintenance scripts)
 *   - test/**              Node ES modules that also embed browser code inside
 *                          page.evaluate(), hence both sets of globals
 * public/scramjet/** and src/server/wisp/** are vendored Scramjet / wisp-js
 * and are not linted.
 */
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/**', 'public/scramjet/**', 'public/assets/dist/**', 'src/server/wisp/**', 'test/reports/**'],
  },
  js.configs.recommended,
  {
    rules: {
      // Unused `catch (err)` bindings are intentional throughout (best-effort
      // cross-origin / storage access); unused variables and arguments are not,
      // except arguments prefixed with `_`, which mark a parameter that
      // exists only to keep a signature's shape.
      'no-unused-vars': ['error', { caughtErrors: 'none', args: 'after-used', argsIgnorePattern: '^_' }],
      'no-useless-assignment': 'error',
    },
  },
  {
    files: ['public/assets/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
  },
  {
    files: ['index.js', 'src/**/*.js', 'scripts/**/*.mjs', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['test/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
  },
];
