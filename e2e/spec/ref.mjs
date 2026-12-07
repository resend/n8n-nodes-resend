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
 * Follows a pointer (with or without a leading `#`) inside `doc`.
 * Returns undefined when any step is missing.
 */
export function resolvePointer(doc, pointer) {
  return parsePointer(pointer.replace(/^#/, '')).reduce(
    (node, token) => node?.[token],
    doc,
  );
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
