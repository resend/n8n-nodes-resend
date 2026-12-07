/**
 * Maps every spec operation to a route with a generic handler kind.
 *
 * Kinds: list | create | get | update | delete | link | unlink | action.
 */

const isParam = (segment) => /^\{[^}]+\}$/.test(segment);
const paramName = (segment) => segment.slice(1, -1);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function resolveRef(spec, schema) {
  let node = schema;
  for (let i = 0; i < 20 && node && typeof node.$ref === 'string'; i++) {
    node = node.$ref
      .slice(2)
      .split('/')
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce((n, token) => n?.[token], spec);
  }
  return node;
}

/** True when `schema` is (or composes) an object with a `data` array. */
function hasDataArray(spec, schema, depth = 0) {
  const node = resolveRef(spec, schema);
  if (!node || depth > 6) return false;
  const data = resolveRef(spec, node.properties?.data);
  if (data && (data.type === 'array' || data.items)) return true;
  return (node.allOf ?? []).some((s) => hasDataArray(spec, s, depth + 1));
}

function returnsList(spec, op) {
  const schema = op.responses?.['200']?.content?.['application/json']?.schema;
  if (!schema) return false;
  // Without the spec a $ref cannot be followed; `List*` names mark lists.
  if (!spec && typeof schema.$ref === 'string') {
    return /\/List[^/]*$/.test(schema.$ref);
  }
  return hasDataArray(spec ?? {}, schema);
}

/**
 * A link joins two resources: `/a/{x}/b/{y}` that is only ever written
 * (no GET on it), such as a contact's segment membership.
 */
function isLinkPath(segments, hasGet) {
  const n = segments.length;
  return (
    n >= 4 &&
    !hasGet &&
    isParam(segments[n - 1]) &&
    !isParam(segments[n - 2]) &&
    isParam(segments[n - 3])
  );
}

function classify({ method, segments, spec, op, hasGet, hasParamChild }) {
  const lastIsParam = isParam(segments[segments.length - 1]);
  if (isLinkPath(segments, hasGet)) {
    if (method === 'POST' || method === 'PUT') return 'link';
    if (method === 'DELETE') return 'unlink';
  }
  if (lastIsParam) {
    if (method === 'GET') return 'get';
    if (method === 'PATCH' || method === 'PUT') return 'update';
    if (method === 'DELETE') return 'delete';
    return 'action';
  }
  if (method === 'GET' && returnsList(spec, op)) return 'list';
  if (method === 'POST' && hasParamChild) return 'create';
  return 'action';
}

function collectionOf(kind, segments) {
  const parts = [...segments];
  if (kind === 'list' || kind === 'create') return `/${parts.join('/')}`;
  if (!isParam(parts[parts.length - 1])) {
    parts.pop();
    if (parts.length > 0 && isParam(parts[parts.length - 1])) parts.pop();
  } else {
    parts.pop();
  }
  return `/${parts.join('/')}`;
}

/** `spec` is optional; with it, list detection follows `$ref`s exactly. */
export function buildRoutes(operations, spec) {
  const templates = operations.map((o) => o.path);
  const getPaths = new Set(
    operations.filter((o) => o.method === 'GET').map((o) => o.path),
  );
  return operations.map((operation) => {
    const { method, path, op } = operation;
    const segments = path.split('/').filter(Boolean);
    const hasParamChild = templates.some((other) => {
      if (!other.startsWith(`${path}/`)) return false;
      const rest = other.slice(path.length + 1).split('/');
      return rest.length === 1 && isParam(rest[0]);
    });
    const kind = classify({
      method,
      segments,
      spec,
      op,
      hasGet: getPaths.has(path),
      hasParamChild,
    });
    const last = segments[segments.length - 1];
    const route = {
      key: operation.key,
      method,
      template: path,
      regex: new RegExp(
        `^/${segments
          .map((s) => (isParam(s) ? '([^/]+)' : escapeRegex(s)))
          .join('/')}/?$`,
      ),
      params: segments.filter(isParam).map(paramName),
      kind,
      collection: collectionOf(kind, segments),
      operation,
    };
    if (isParam(last)) route.itemParam = paramName(last);
    return route;
  });
}

/** Segment-wise comparison: at the first difference a literal wins. */
function specificity(a, b) {
  const sa = a.template.split('/');
  const sb = b.template.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const pa = isParam(sa[i]);
    const pb = isParam(sb[i]);
    if (pa !== pb) return pa ? 1 : -1;
  }
  return 0;
}

export function matchRoute(routes, method, pathname) {
  const found = [];
  for (const route of routes) {
    if (route.method !== method.toUpperCase()) continue;
    const m = route.regex.exec(pathname);
    if (m) found.push({ route, m });
  }
  if (found.length === 0) return null;
  found.sort((x, y) => specificity(x.route, y.route));
  const { route, m } = found[0];
  const params = {};
  route.params.forEach((name, i) => {
    try {
      params[name] = decodeURIComponent(m[i + 1]);
    } catch {
      params[name] = m[i + 1];
    }
  });
  return { route, params };
}
