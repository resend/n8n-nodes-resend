import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('pinned spec matches its source record', () => {
  const spec = JSON.parse(readFileSync('e2e/spec/resend.json', 'utf8'));
  const src = JSON.parse(readFileSync('e2e/spec/source.json', 'utf8'));
  expect(spec.openapi).toMatch(/^3\.1\./);
  expect(src.repo).toBe('resend/resend-openapi');
  // The file in that repo the spec was fetched from.
  expect(src.path).toBe('resend.json');
  expect(src.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(src.version).toBe(spec.info.version);
});
