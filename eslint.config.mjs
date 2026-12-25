import js from '@eslint/js';
import next from '@next/eslint-plugin-next';
import {defineConfig, globalIgnores} from 'eslint/config';
import hooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import ts from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['.next/**', '.local/**', 'src/generated/**', 'next-env.d.ts']),
  {files: ['**/*.{js,mjs}'], extends: [js.configs.recommended], languageOptions: {globals: globals.node}},
  {files: ['**/*.{ts,tsx}'], extends: [js.configs.recommended, ...ts.configs.recommended]},
  {files: ['src/**/*.{ts,tsx}'], extends: [next.configs['core-web-vitals'], hooks.configs.flat.recommended]},
  {
    files: ['src/components/**/*.{ts,tsx}', 'src/i18n/**/*.{ts,tsx}'],
    rules: {'no-restricted-imports': ['error', {patterns: [{
      group: ['@/server/*', '@/env/server', '@/generated/*', '@prisma/*', 'better-auth', 'resend'],
      message: 'Keep infrastructure and secrets behind server-only modules.'
    }]}]}
  }
]);
