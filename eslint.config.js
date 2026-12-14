import prettier from 'eslint-config-prettier/flat';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', '.wrangler/**', 'spike/**', 'worker-configuration.d.ts'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    ignores: ['src/guard.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/gemini', '**/gemini.ts'],
              allowTypeImports: true,
              message: 'Reach Gemini through withGemini in src/guard.ts.',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
