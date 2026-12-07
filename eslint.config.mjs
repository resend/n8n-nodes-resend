import { config } from '@n8n/node-cli/eslint';

export default [
  { ignores: ['tsdown.config.ts', 'vitest.config.ts', 'tests/**'] },
  ...config,
  {
    files: ['nodes/Resend/ResendTrigger.node.ts'],
    rules: {
      '@n8n/community-nodes/single-credential-per-node': 'off',
    },
  },
];
