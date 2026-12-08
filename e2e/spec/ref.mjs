/** JSON Pointer and local `$ref` helpers shared by the spec and the fake. */

/** Splits a JSON Pointer into unescaped tokens (`~1` is `/`, `~0` is `~`). */
export function parsePointer(pointer) {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) {
    throw new Error(`Invalid JSON Pointer "${pointer}"`);
  }
  return pointer
    .slice(1)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/**
 * The JSON Pointer a URI fragment (after its `#`) holds: the fragment
 * percent-decoded (RFC 6901 section 6), so `/c%25d` is `/c%d`.
 */
function pointerOfFragment(fragment) {
  try {
    return decodeURIComponent(fragment);
  } catch {
    throw new Error(
      `Invalid JSON Pointer fragment "#${fragment}": malformed percent-encoding`,
    );
  }
}

/**
 * Follows a pointer inside `doc`: a JSON Pointer (`/a/b`), taken as it is,
 * or a URI fragment (`#/a/b`), percent-decoded first. Returns undefined
 * when any step is missing; throws for a pointer that is not one, such as
 * a fragment whose percent-encoding is malformed.
 */
export function resolvePointer(doc, pointer) {
  const decoded = pointer.startsWith('#')
    ? pointerOfFragment(pointer.slice(1))
    : pointer;
  return parsePointer(decoded).reduce((node, token) => node?.[token], doc);
}

/** Follows a chain of `$ref`s at the top of `schema`; `{}` when dangling. */
export function deref(doc, schema, limit = 32) {
  let node = schema;
  for (
    let i = 0;
    i < limit && node !== null && typeof node === 'object' && node.$ref;
    i++
  ) {
    node = resolvePointer(doc, node.$ref);
  }
  return node ?? {};
}
