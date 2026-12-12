// Lint rules that encode the conventions this project already follows, so the
// first run is green and a new violation is a real signal rather than noise.
import js from '@eslint/js'
import globals from 'globals'
import prettier from 'eslint-config-prettier'

export default [
  {
    ignores: [
      'node_modules/**',
      'meetings*/**',
      'models/**',
      'logs/**',
      'samples/**',
      'docs/**',
      'sidecar/**',
      'tools/loopback-spike/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // The browser half runs in the page, not in Node.
    files: ['client.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
    },
  },
  {
    rules: {
      // Many call sites legitimately ignore a return value or a positional argument.
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      // Best-effort cleanup and telemetry are deliberately silent; see the calls.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-control-regex': 'off',
      // The `let payload = {}` + try/parse + return-400 pattern is repeated at
      // every route; the dedup pass replaces those with one body reader, which
      // empties this rule's report. It stays a warning until then.
      'no-useless-assignment': 'warn',
      eqeqeq: ['warn', 'smart'],
    },
  },
  prettier,
]
