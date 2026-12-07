// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '.cache/**', '.bashirweb/**', 'apps/dashboard/**', 'coverage/**', '**/*.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', Buffer: 'readonly', URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-restricted-imports': [
        'error',
        {
          // Core packages must stay AI-SDK free (see docs/security.md).
          paths: ['openai', '@anthropic-ai/sdk', '@google/generative-ai', '@google/genai'].map((name) => ({
            name,
            message: 'AI SDKs are not allowed in BashirWeb packages.',
          })),
        },
      ],
      // `const self = this` is used for API-group objects whose methods need the instance.
      '@typescript-eslint/no-this-alias': ['error', { allowedNames: ['self'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['packages/bashirweb/src/cli/**', 'scripts/**', 'benchmarks/**', 'examples/**', 'tests/**', 'packages/testing/src/reporters/**'],
    rules: { 'no-console': 'off', '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', fetch: 'readonly', AbortController: 'readonly' } },
  },
  {
    // Chrome extension files run in the extension context with chrome.* APIs
    // and browser globals that Node.js doesn't provide.
    files: ['packages/chrome-extension/**/*.js'],
    languageOptions: {
      globals: {
        chrome: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        window: 'readonly',
        document: 'readonly',
        Event: 'readonly',
        InputEvent: 'readonly',
        KeyboardEvent: 'readonly',
        MutationObserver: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        MessageEvent: 'readonly',
      },
    },
  },
  {
    // Agent 1 terminal is a CLI tool — console.log is its primary output.
    files: ['packages/core/agent1-terminal.mjs'],
    rules: { 'no-console': 'off' },
  },
);
