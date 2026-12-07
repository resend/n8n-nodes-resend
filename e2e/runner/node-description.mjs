import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The Resend node's description from the built package in `distDir`. */
export function loadNodeDescription(distDir = join(ROOT, 'dist')) {
  const require = createRequire(import.meta.url);
  const { Resend } = require(
    join(distDir, 'nodes', 'Resend', 'Resend.node.js'),
  );
  return new Resend().description;
}

/** The highest version the node declares. */
export const latestVersion = (description) =>
  Array.isArray(description.version)
    ? Math.max(...description.version)
    : description.version;

/** One `@version` entry: a plain version, or `{ _cnd: { gte: 2.1 } }`. */
function versionMatches(entry, version) {
  if (typeof entry === 'number') return entry === version;
  const cnd = entry?._cnd;
  if (!cnd) return false;
  return Object.entries(cnd).every(([op, value]) => {
    switch (op) {
      case 'eq':
        return version === value;
      case 'gte':
        return version >= value;
      case 'gt':
        return version > value;
      case 'lte':
        return version <= value;
      case 'lt':
        return version < value;
      case 'between':
        return version >= value.from && version <= value.to;
      default:
        return false;
    }
  });
}

/**
 * Whether `displayOptions` lets the property show for `values` (the
 * parameters it depends on, plus `@version`). Conditions on parameters
 * that `values` doesn't name are ignored.
 */
function shows(displayOptions, values) {
  const holds = (name, allowed) => {
    if (name === '@version') {
      return allowed.some((entry) => versionMatches(entry, values['@version']));
    }
    if (!(name in values)) return undefined;
    return allowed.includes(values[name]);
  };
  for (const [name, allowed] of Object.entries(displayOptions?.show ?? {})) {
    if (holds(name, allowed) === false) return false;
  }
  for (const [name, hidden] of Object.entries(displayOptions?.hide ?? {})) {
    if (holds(name, hidden) === true) return false;
  }
  return true;
}

/**
 * Every operation the node shows for each resource at `version`, as
 * `{ resource, operation, label }`.
 */
export function listNodeOperations(description, version) {
  const resourceProp = description.properties.find(
    (p) =>
      p.name === 'resource' && shows(p.displayOptions, { '@version': version }),
  );
  const out = [];
  for (const resource of resourceProp?.options ?? []) {
    if (!shows(resource.displayOptions, { '@version': version })) continue;
    const values = { resource: resource.value, '@version': version };
    const seen = new Set();
    for (const prop of description.properties) {
      if (prop.name !== 'operation' || !prop.displayOptions?.show?.resource) {
        continue;
      }
      if (!shows(prop.displayOptions, values)) continue;
      for (const option of prop.options ?? []) {
        if (seen.has(option.value)) continue;
        if (!shows(option.displayOptions, values)) continue;
        seen.add(option.value);
        out.push({
          resource: resource.value,
          operation: option.value,
          label: option.name,
        });
      }
    }
  }
  return out;
}
