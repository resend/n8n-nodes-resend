import { describe, expect, it } from 'vitest';
import { deref, resolvePointer } from '../../e2e/spec/ref.mjs';

/** RFC 6901's example document (section 5). */
const DOC = {
  foo: ['bar', 'baz'],
  '': 0,
  'a/b': 1,
  'c%d': 2,
  'e^f': 3,
  'g|h': 4,
  'i\\j': 5,
  'k"l': 6,
  ' ': 7,
  'm~n': 8,
};

describe('resolvePointer', () => {
  it("percent-decodes a URI fragment, as RFC 6901's section 6 examples do", () => {
    const examples = {
      '#': DOC,
      '#/foo': ['bar', 'baz'],
      '#/foo/0': 'bar',
      '#/': 0,
      '#/a~1b': 1,
      '#/c%25d': 2,
      '#/e%5Ef': 3,
      '#/g%7Ch': 4,
      '#/i%5Cj': 5,
      '#/k%22l': 6,
      '#/%20': 7,
      '#/m~0n': 8,
    };
    for (const [fragment, value] of Object.entries(examples)) {
      expect(resolvePointer(DOC, fragment), fragment).toEqual(value);
    }
  });

  it('takes a bare JSON Pointer as it is, without decoding it', () => {
    const doc = { 'c%25d': 'as written', 'c%d': 'decoded' };
    expect(resolvePointer(doc, '/c%25d')).toBe('as written');
    expect(resolvePointer(doc, '#/c%25d')).toBe('decoded');
    // `%d` is no escape, so only a fragment would be malformed.
    expect(resolvePointer(DOC, '/c%d')).toBe(2);
  });

  it('throws for a fragment whose percent-encoding is malformed', () => {
    for (const fragment of ['#/c%d', '#/%', '#/%E0%A4%A', '#/%zz']) {
      expect(() => resolvePointer(DOC, fragment), fragment).toThrow(
        `Invalid JSON Pointer fragment "${fragment}": malformed percent-encoding`,
      );
    }
  });

  it('still returns undefined for a step that is missing', () => {
    expect(resolvePointer(DOC, '#/nope')).toBeUndefined();
    expect(resolvePointer(DOC, '#/foo/5')).toBeUndefined();
    expect(resolvePointer(DOC, '#/foo/0/x')).toBeUndefined();
  });
});

describe('deref', () => {
  it('follows a local $ref with encoded characters', () => {
    const spec = {
      components: { schemas: { 'Big Thing': { type: 'object' } } },
      alias: { $ref: '#/components/schemas/Big%20Thing' },
    };
    expect(deref(spec, { $ref: '#/alias' })).toEqual({ type: 'object' });
  });
});
