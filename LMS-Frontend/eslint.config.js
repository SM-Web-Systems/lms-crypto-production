import js from '@eslint/js'
import ts from '@typescript-eslint/eslint-plugin'
import { defineConfig, globalIgnores } from 'eslint/config'
import hooks from 'eslint-plugin-react-hooks'
import refresh from 'eslint-plugin-react-refresh'
import globals from 'globals'

export default defineConfig([
  // Preserve the old --ext ts,tsx scope; flat config also visits JS by default.
  globalIgnores(['dist/', '**/*.{js,cjs,mjs}']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ts.configs['flat/recommended'], hooks.configs.flat.recommended],
    languageOptions: { ecmaVersion: 2020, globals: globals.browser },
    plugins: { 'react-refresh': refresh },
    rules: {
      // ESLint 10 newly recommends this rule. Keep the ESLint 8 policy for this dependency update.
      'no-useless-assignment': 'off',
      // Keep React Compiler rules on except for these intentionally used patterns.
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/globals': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // An underscore marks a value intentionally kept or read for its side effect.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Test mocks and fixtures may stand in for partial objects; app code stays strict.
    files: ['src/__tests__/**/*.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
])
