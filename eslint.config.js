/*
 * ESLint flat config.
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
 * The vendored bundles in public/scramjet/ are not linted;
 * public/scramjet/sw.js is this repository's own service worker
 * entry and is. src/server/wisp/** is linted with the rest of
 * src/**: it is hand-patched here, so it stands under the same
 * rules, its two ASCII-range regexes carrying the stated
 * no-control-regex directives R-SUP-01 pins. Because sw.js
 * stays linted, the scramjet bundles are
 * ignored by enumeration below rather than by glob; the R-SUP-01
 * structure spec checks the enumeration names exactly the vendored
 * .js files besides sw.js, the ignores list as a whole is the
 * stated one, the recommended rule set applies unscoped and
 * unaltered, the only rule overrides are the no-unused-vars one
 * and the browser-floor list below, and each element's
 * languageOptions are exactly the stated ones for its sources,
 * so adding a vendored bundle
 * (or un-linting anything else) means updating that check deliberately too.
 * That check imports this file in the test process, so this
 * file must not branch on the execution context: it carries
 * no route to the process object (no process, globalThis or
 * environment read, no import beyond the two below), and
 * R-SUP-01 refuses one standing here - the config the lint
 * CLI resolves is the config the spec judges.
 */
import js from '@eslint/js';
import globals from 'globals';

/* Representative APIs newer than the browser floor the build
 * targets (Chrome 111, Firefox 121, Safari 16.2;
 * scripts/build-assets.mjs). The esbuild target rewrites syntax
 * and CSS for that floor but passes API names through, and CI
 * runs current browsers, so without this list a casual
 * Object.groupBy would lint, build and test clean and break
 * only at the floor. The list is a casual-edit stop, not a
 * catalogue of everything newer than the floor: it names the
 * well-known statics and globals a shell edit would reach for,
 * in their plain spelling only. A deliberate feature-detected
 * use updates this list and the R-SUP-01 pin in the same
 * change. */
const browserFloorRules = {
  'no-restricted-properties': ['error',
    { object: 'Object', property: 'groupBy' },
    { object: 'Map', property: 'groupBy' },
    { object: 'Promise', property: 'withResolvers' },
    { object: 'Promise', property: 'try' },
    { object: 'Array', property: 'fromAsync' },
    { object: 'RegExp', property: 'escape' },
  ],
  'no-restricted-globals': ['error',
    { name: 'Float16Array' },
    { name: 'DisposableStack' },
  ],
};

export default [
  {
    ignores: [
      'node_modules/**',
      'public/scramjet/controller.api.js',
      'public/scramjet/controller.inject.js',
      'public/scramjet/controller.sw.js',
      'public/scramjet/libcurl.js',
      'public/scramjet/scramjet.js',
      'public/assets/dist/**',
      'test/reports/**',
    ],
  },
  js.configs.recommended,
  {
    rules: {
      // Unused `catch (err)` bindings are intentional throughout (best-effort
      // cross-origin / storage access); unused variables and arguments are not,
      // except arguments prefixed with `_`, which mark a parameter that
      // exists only to keep a signature's shape.
      'no-unused-vars': ['error', { caughtErrors: 'none', args: 'after-used', argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['public/assets/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: browserFloorRules,
  },
  {
    files: ['public/scramjet/sw.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.serviceworker, $scramjetController: 'readonly' },
    },
    rules: browserFloorRules,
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
