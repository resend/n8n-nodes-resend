#!/usr/bin/env node
// A static scan of the node's TypeScript sources for the Resend API
// endpoints they call. It reads nodes/**/*.ts and credentials/**/*.ts as
// text (no build) and never contacts anything.
//
//   node scripts/node-endpoints.mjs      prints "METHOD /path  (file)" lines
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Transport helpers: [name, index of the method argument or null (GET)]. */
const HELPERS = [
  ['apiRequest', 0],
  ['apiRequestMultipart', 0],
  ['resendApiRequest', 0],
  ['requestList', null],
];

function* tsFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* tsFiles(full);
    else if (entry.name.endsWith('.ts')) yield full;
  }
}

/** The index just past the string or template literal starting at `i`. */
function skipLiteral(src, i) {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== quote) {
    if (src[j] === '\\') j++;
    else if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
      j = skipBalanced(src, j + 1) - 1;
    }
    j++;
  }
  return j + 1;
}

/** The index just past the bracket group opening at `i`. */
function skipBalanced(src, i) {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '"' || ch === "'" || ch === '`') {
      j = skipLiteral(src, j);
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch) && --depth === 0) return j + 1;
    j++;
  }
  return j;
}

/** The call's top-level arguments (source text), `open` being its `(`. */
function splitArgs(src, open) {
  const end = skipBalanced(src, open) - 1;
  const args = [];
  let start = open + 1;
  let j = start;
  while (j < end) {
    const ch = src[j];
    if (ch === '"' || ch === "'" || ch === '`') {
      j = skipLiteral(src, j);
      continue;
    }
    if ('([{'.includes(ch)) {
      j = skipBalanced(src, j);
      continue;
    }
    if (ch === ',') {
      args.push(src.slice(start, j).trim());
      start = j + 1;
    }
    j++;
  }
  const last = src.slice(start, end).trim();
  if (last) args.push(last);
  return args;
}

/** `/contacts/${encodeURIComponent(x)}?a=1` -> `/contacts/{}` */
function normalizePath(path) {
  let out = '';
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '$' && path[i + 1] === '{') {
      out += '{}';
      i = skipBalanced(path, i + 1) - 1;
    } else out += path[i];
  }
  return out.split('?')[0];
}

/** Top-level index of `ch` in `src` from `from` (strings and groups skipped). */
function topLevelIndex(src, ch, from = 0) {
  let j = from;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') {
      j = skipLiteral(src, j);
      continue;
    }
    if (c === ch) return j;
    if ('([{'.includes(c)) {
      j = skipBalanced(src, j);
      continue;
    }
    j++;
  }
  return -1;
}

/** `{ params: [{ name, init }], rets }` (every `return`'s expression) for `function name(...)`. */
function parseFunction(src, name) {
  const m = new RegExp(`\\bfunction\\s+${name}\\s*\\(`).exec(src);
  if (!m) return undefined;
  const open = m.index + m[0].length - 1;
  const params = splitArgs(src, open).map((p) => {
    const eq = topLevelIndex(p, '=');
    const head = (eq < 0 ? p : p.slice(0, eq)).trim();
    return {
      name: head.split(':')[0].trim(),
      init: eq < 0 ? undefined : p.slice(eq + 1).trim(),
    };
  });
  const bodyOpen = topLevelIndex(src, '{', skipBalanced(src, open));
  if (bodyOpen < 0) return undefined;
  const body = src.slice(bodyOpen, skipBalanced(src, bodyOpen));
  const rets = [];
  for (const r of body.matchAll(/\breturn\s+/g)) {
    const from = r.index + r[0].length;
    const end = topLevelIndex(body, ';', from);
    rets.push(body.slice(from, end < 0 ? undefined : end).trim());
  }
  if (rets.length === 0) return undefined;
  return { params, rets };
}

/** Every product of one value per list. */
const product = (lists) =>
  lists.reduce((acc, l) => acc.flatMap((a) => l.map((v) => a + v)), ['']);

/**
 * The paths an expression can evaluate to, as strings (a `?:` gives both
 * branches), or undefined when it isn't a path we can follow. `${...}`
 * parts that aren't paths themselves (ids) become `{}`.
 */
function resolveExpr(expr, ctx, env = {}, depth = 0) {
  const text = expr.trim();
  if (depth > 8 || !text) return undefined;
  const q = topLevelIndex(text, '?');
  if (q > 0) {
    const colon = topLevelIndex(text, ':', q + 1);
    const branches = [text.slice(q + 1, colon), text.slice(colon + 1)];
    const got = branches.map((b) => resolveExpr(b, ctx, env, depth + 1));
    return got.every(Boolean) ? got.flat() : undefined;
  }
  const literal = /^(['"`])([\s\S]*)\1$/.exec(text);
  if (literal) {
    if (literal[1] !== '`') return [literal[2]];
    const parts = [];
    const body = literal[2];
    let i = 0;
    let chunk = '';
    while (i < body.length) {
      if (body[i] === '$' && body[i + 1] === '{') {
        const end = skipBalanced(body, i + 1);
        parts.push([chunk]);
        const inner = body.slice(i + 2, end - 1);
        const got = resolveExpr(inner, ctx, env, depth + 1);
        parts.push(
          got?.every((v) => v === '' || v.startsWith('/')) ? got : ['{}'],
        );
        chunk = '';
        i = end;
      } else chunk += body[i++];
    }
    parts.push([chunk]);
    return product(parts);
  }
  if (/^\w+$/.test(text)) {
    // A parameter the caller gave something we can't follow is null.
    if (text in env) return env[text] ?? undefined;
    // Only a name declared once, and for `let` never assigned again, has
    // one value; anything else is left unresolved.
    const decls = [
      ...ctx.src.matchAll(
        new RegExp(`\\b(const|let|var)\\s+${text}\\b[^=;]*=\\s*`, 'g'),
      ),
    ];
    if (decls.length !== 1) return undefined;
    const [decl] = decls;
    const from = decl.index + decl[0].length;
    if (decl[1] !== 'const') {
      const outside = ctx.src.slice(0, decl.index) + ctx.src.slice(from);
      if (new RegExp(`(?<![\\w.])${text}\\s*[+\\-]?=(?![=>])`).test(outside)) {
        return undefined;
      }
    }
    const end = topLevelIndex(ctx.src, ';', from);
    return resolveExpr(ctx.src.slice(from, end), ctx, env, depth + 1);
  }
  const call = /^(\w+)\(/.exec(text);
  if (call && skipBalanced(text, call[0].length - 1) === text.length) {
    // A name defined twice with different bodies is ambiguous.
    const defs = ctx.functions.get(call[1]);
    if (defs?.length !== 1) return undefined;
    const [fn] = defs;
    const args = splitArgs(text, call[0].length - 1);
    const bound = {};
    fn.params.forEach((p, i) => {
      const source = args[i] ?? p.init;
      const got =
        source === undefined
          ? undefined
          : resolveExpr(source, ctx, env, depth + 1);
      bound[p.name] = got ?? null;
    });
    const got = fn.rets.map((r) => resolveExpr(r, ctx, bound, depth + 1));
    return got.every(Boolean) ? got.flat() : undefined;
  }
  return undefined;
}

/** `functions`: name -> distinct parsed definitions, over every source. */
function indexFunctions(sources) {
  const functions = new Map();
  for (const src of sources) {
    for (const m of src.matchAll(/\bfunction\s+(\w+)\s*\(/g)) {
      const fn = parseFunction(src, m[1]);
      if (!fn) continue;
      const list = functions.get(m[1]) ?? [];
      if (!list.some((f) => JSON.stringify(f) === JSON.stringify(fn))) {
        list.push(fn);
      }
      functions.set(m[1], list);
    }
  }
  return functions;
}

/** `{ found, unresolved }` for the calls to the transport helpers. */
function fromHelperCalls(ctx, file) {
  const { src } = ctx;
  const found = [];
  const unresolved = [];
  for (const [name, methodIndex] of HELPERS) {
    const re = new RegExp(`\\b${name}(?:\\.call)?\\(`, 'g');
    for (let m = re.exec(src); m; m = re.exec(src)) {
      // The declaration `function name(` is not a call.
      if (/function\s+$/.test(src.slice(0, m.index))) continue;
      const open = m.index + m[0].length - 1;
      const args = splitArgs(src, open);
      if (m[0].includes('.call')) args.shift(); // `this`
      const method =
        methodIndex === null
          ? 'GET'
          : /^(['"`])(\w+)\1$/.exec(args[methodIndex] ?? '')?.[2];
      const pathArg = args[methodIndex === null ? 0 : 1] ?? '';
      const paths = method ? resolveExpr(pathArg, ctx) : undefined;
      if (!paths?.every((p) => p.startsWith('/'))) {
        const line = src.slice(0, m.index).split('\n').length;
        unresolved.push({
          file,
          line,
          call: src
            .slice(m.index, skipBalanced(src, open))
            .replace(/\s+/g, ' '),
        });
        continue;
      }
      for (const path of paths) {
        found.push({ method: method.toUpperCase(), path: normalizePath(path) });
      }
    }
  }
  return { found, unresolved };
}

/** Literal `https://api.resend.com/...` URLs with a nearby `method:`. */
function fromLiteralUrls(ctx) {
  const { src } = ctx;
  const found = [];
  const re =
    /(['"`])(?:https:\/\/api\.resend\.com|\$\{RESEND_API_BASE\})(\/[^'"`]*)\1/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const before = src.slice(Math.max(0, m.index - 300), m.index);
    const after = src.slice(m.index, m.index + 300);
    const pick =
      /method:\s*['"`](\w+)['"`]/.exec(after) ??
      [...before.matchAll(/method:\s*['"`](\w+)['"`]/g)].at(-1);
    if (!pick) continue;
    found.push({
      method: pick[1].toUpperCase(),
      path: normalizePath(m[2]),
    });
  }
  return found;
}

/**
 * OAuth2 credentials extending n8n's `oAuth2Api` against Resend's server URL:
 * n8n's built-in OAuth2 machinery exchanges and refreshes tokens at
 * `POST /oauth/token`.
 */
function fromOAuthCredentials(base) {
  const dir = join(base, 'credentials');
  if (!existsSync(dir)) return [];
  const found = [];
  for (const abs of [...tsFiles(dir)].sort()) {
    const src = readFileSync(abs, 'utf8');
    if (
      /extends\s*=\s*\[[^\]]*['"]oAuth2Api['"]/.test(src) &&
      /(?:https:\/\/api\.resend\.com|RESEND_API_BASE)/.test(src)
    ) {
      found.push({
        method: 'POST',
        path: '/oauth/token',
        file: relative(base, abs),
      });
    }
  }
  return found;
}

/**
 * Scans `nodes/**\/*.ts` (and `credentials/**\/*.ts` for OAuth2 token
 * endpoints) under `root`. Returns `{ endpoints, unresolved }`:
 * `endpoints` is `Array<{ method, path, file }>`, de-duplicated (`file` is
 * the first file, relative to `root`, that calls it; `${...}` in a path
 * becomes `{}`); `unresolved` is `Array<{ file, line, call }>`, the calls to
 * a transport helper whose method or path the scan could not follow (so
 * their endpoint, if any, is missing from `endpoints`).
 */
export function scanNodeEndpoints(root = '.') {
  const base = resolve(root);
  const seen = new Map();
  const unresolved = [];
  const files = [...tsFiles(join(base, 'nodes'))].sort();
  const sources = files.map((file) => readFileSync(file, 'utf8'));
  const functions = indexFunctions(sources);
  for (const [i, abs] of files.entries()) {
    const file = relative(base, abs);
    const ctx = { src: sources[i], functions };
    const calls = fromHelperCalls(ctx, file);
    unresolved.push(...calls.unresolved);
    for (const { method, path } of [...calls.found, ...fromLiteralUrls(ctx)]) {
      const key = `${method} ${path}`;
      if (!seen.has(key)) seen.set(key, { method, path, file });
    }
  }
  for (const entry of fromOAuthCredentials(base)) {
    const key = `${entry.method} ${entry.path}`;
    if (!seen.has(key)) seen.set(key, entry);
  }
  return { endpoints: [...seen.values()], unresolved };
}

/** The endpoints `scanNodeEndpoints` found: `Array<{ method, path, file }>`. */
export const extractNodeEndpoints = (root = '.') =>
  scanNodeEndpoints(root).endpoints;

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { endpoints, unresolved } = scanNodeEndpoints(join(HERE, '..'));
  for (const e of endpoints) console.log(`${e.method} ${e.path}  (${e.file})`);
  console.log(`${endpoints.length} endpoints`);
  for (const u of unresolved) {
    console.log(`unresolved: ${u.file}:${u.line}  ${u.call}`);
  }
  if (unresolved.length) process.exitCode = 1;
}
