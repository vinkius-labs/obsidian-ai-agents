import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

export default defineConfig(
  globalIgnores([
    'node_modules',
    'dist',
    'tmp',
    '.tmp-lint',
    'esbuild.config.mjs',
    'version-bump.mjs',
    'versions.json',
    'main.js',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'test-harness',
  ]),
  {
    languageOptions: {
      globals: {
        ...globals.browser,
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.mts', 'manifest.json'],
        },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.json'],
      },
    },
  },
  ...obsidianmd.configs.recommended,
  {
    rules: {
      /* Vinkius is the brand and MB is a unit; sentence case would otherwise
       * lowercase them ("Open vinkius", "5 mb"). The recommended config passes
       * enforceCamelCaseLower: true, and a rule override replaces the whole
       * option object, so the flag rides here or is left out deliberately.
       * It is left out: the flag's camel-lower path rewrites "PDFs" to
       * "Pdfs" (the leading-token branch never consults ignoreWords, and no
       * acronym list holds the plural), and a full run with the flag produced
       * exactly that one false positive and nothing else. Loose-mode
       * preservation plus these ignoreWords keep the prose correct. */
      'obsidianmd/ui/sentence-case': ['warn', { ignoreWords: ['Vinkius', 'MB', 'KB', 'GB'] }],
    },
  },
);