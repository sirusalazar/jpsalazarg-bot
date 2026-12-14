import prettier from 'eslint-config-prettier/flat';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', '.wrangler/**', 'spike/**', 'worker-configuration.d.ts'] },
  ...tseslint.configs.recommended,
  prettier,
);
