import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

/**
 * Chaos mode (`pnpm test:e2e --chaos`): the fake bends its successful
 * answers in ways Resend's spec allows, to find where the node crashes or
 * drops data. One mode per round:
 * - `dropOptional`: optional fields left out;
 * - `nulls`: fields set to `null` where the schema allows it;
 * - `extraFields`: unknown fields added to every object;
 * - `emptyLists`: lists emptied;
 * - `tinyPages`: list routes answer their first pages one item each
 *   (`TINY_PAGES`; engine.mjs);
 * - `longStrings`: long and Unicode strings;
 * - `slow`: answers held back up to `MAX_DELAY_MS` (engine.mjs).
 *
 * Every change to a body is checked against the response schema and undone
 * if it breaks it, so a chaos body is always one the spec allows. Each
 * account (a case) draws from its own generator, seeded by the round's seed
 * and the case's name (`caseRng`), so what a case gets doesn't depend on
 * which cases run beside it.
 */

export const MODES = Object.freeze([
  'dropOptional',
  'nulls',
  'extraFields',
  'emptyLists',
  'tinyPages',
  'longStrings',
  'slow',
]);

/**
 * In `tinyPages` mode, how many list responses per route per account hold
 * one item; later ones page as usual. The node waits about 1 s between
 * pages, so one-item pages all the way through a seeded 250-item list
 * would take minutes.
 */
export const TINY_PAGES = 3;

/** The longest delay `slow` mode adds to an answer. */
export const MAX_DELAY_MS = 1200;
const MIN_DELAY_MS = 100;

/**
 * Operations chaos leaves alone: n8n's OAuth2 client calls them to refresh
 * a token, not the node, and chaos is about how the node reads answers.
 */
export const CHAOS_SKIP = new Set(['POST /oauth/token']);

/**
 * Keys never dropped, nulled or rewritten: what a body is and which one.
 * Later steps and the node's own paging read the ids, and an id the fake
 * doesn't know only gets a 404, which says nothing about the node.
 */
const PROTECTED = new Set(['id', 'object']);

/** The most characters `longStrings` adds to one body. */
const LONG_BUDGET = 200_000;
const LONG_MIN = 1000;
const LONG_MAX = 8000;
const SHORT_MAX = 16;

/** Names of the unknown fields `extraFields` adds. */
const EXTRA_NAMES = [
  'chaos_field',
  'chaosField',
  'chaos-field',
  'chaos.field',
  'chaos field',
  'chäos_ünïcödé_🙂',
  'CHAOS_FIELD',
  '_chaos',
  '1chaos',
  '$chaos',
];
/** Values of the unknown fields `extraFields` adds. */
const EXTRA_VALUES = [
  'chaos',
  '',
  'ü🙂 ﷽',
  0,
  -1.5,
  true,
  false,
  null,
  [],
  {},
  [1, 'two', null, { three: 3 }],
  { nested: { deep: ['x'] } },
];
/** What `longStrings` writes, piece by piece. */
const PIECES = [
  'chaos ',
  'Ünïcödé ',
  'ß',
  'ø',
  'ñ',
  '漢字',
  'こんにちは',
  '한국어',
  '🙂',
  '👩‍💻',
  '🇳🇱',
  'שלום',
  'مرحبا',
  'é',
  '‍',
  '​',
  '\n',
  '\t',
  '"',
  "'",
  '\\',
  '<b>x</b>',
  '&amp;',
  '%s',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: text that looks like a template
  '${x}',
  '{{ $json }}',
  ' ',
];

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A repeatable generator of numbers in [0, 1) from a 32-bit seed. */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over the UTF-8 bytes of `text`: a 32-bit unsigned integer. */
export function hash32(text) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The mode of a round's seed: round `r` of seed `s` runs
 * `modeOf(s + r)`, so it is round 0 of seed `s + r`.
 */
export const modeOf = (seed) =>
  MODES[((seed % MODES.length) + MODES.length) % MODES.length];

/** A case's generator: from the round's seed and the case's name. */
export const caseRng = (seed, name) => mulberry32(hash32(`${seed}:${name}`));

/** Throws unless `chaos` is `{ seed: integer, mode: one of MODES }`. */
export function checkChaos(chaos) {
  if (!isObject(chaos)) throw new Error('chaos must be { seed, mode }');
  if (!Number.isInteger(chaos.seed)) {
    throw new Error('chaos seed must be an integer');
  }
  if (!MODES.includes(chaos.mode)) {
    throw new Error(`chaos mode must be one of ${MODES.join(', ')}`);
  }
}

/**
 * An account's chaos: its mode, its own generator (`caseRng(seed, name)`)
 * and how many list responses each route has answered (`tinyPageSize`).
 */
export function createChaos({ seed, mode }, name = '') {
  checkChaos({ seed, mode });
  return { seed, mode, name, rng: caseRng(seed, name), pages: new Map() };
}

/**
 * The page size of a list request in `tinyPages` mode: 1 until the route
 * has given the account `TINY_PAGES` list answers (`takeTinyPage`), then
 * none (the usual).
 */
export function tinyPageSize(chaos, routeKey) {
  if (chaos?.mode !== 'tinyPages') return undefined;
  return (chaos.pages.get(routeKey) ?? 0) < TINY_PAGES ? 1 : undefined;
}

/**
 * Counts a list answer a route gave in a tiny page: only a 2xx one, so a
 * 404 or a 429 leaves the route its tiny pages.
 */
export function takeTinyPage(chaos, routeKey) {
  chaos.pages.set(routeKey, (chaos.pages.get(routeKey) ?? 0) + 1);
}

/** `slow` mode's delay for one answer: none half the time, else 100–1200 ms. */
export function chaosDelay(rng) {
  if (rng() < 0.5) return 0;
  return MIN_DELAY_MS + Math.floor(rng() * (MAX_DELAY_MS - MIN_DELAY_MS + 1));
}

const ajv = new Ajv2020({ strict: false, allErrors: false });
addFormats(ajv);
const compiled = new WeakMap();

function validatorFor(schema) {
  let validate = compiled.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    compiled.set(schema, validate);
  }
  return validate;
}

const coin = (rng) => rng() < 0.5;
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
const token = (key) => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * Visits every value under `node` before what is inside it, as
 * `visit(holder, key, pointer)`. `visit` returns true when it replaced or
 * removed the value, and the walk then leaves it.
 */
function walk(node, pointer, visit) {
  const keys = Array.isArray(node) ? [...node.keys()] : Object.keys(node);
  for (const key of keys) {
    const at = `${pointer}/${token(key)}`;
    if (visit(node, key, at)) continue;
    const child = node[key];
    if (typeof child === 'object' && child !== null) walk(child, at, visit);
  }
}

/** Every object under (and including) `root`, outermost first. */
function objectsIn(root, pointer = '', out = []) {
  if (isObject(root)) out.push({ node: root, pointer });
  if (typeof root === 'object' && root !== null) {
    for (const [key, child] of Object.entries(root)) {
      objectsIn(child, `${pointer}/${token(key)}`, out);
    }
  }
  return out;
}

/** Puts `entries` back into `holder`, in their order. */
function restore(holder, entries) {
  for (const key of Object.keys(holder)) delete holder[key];
  for (const [key, value] of entries) holder[key] = value;
}

/** About `length` characters of `PIECES`, never splitting one. */
function unicodeText(rng, length) {
  let text = '';
  while (text.length < length) text += pick(rng, PIECES);
  return text;
}

/**
 * What each mode does to a body (a clone the caller owns). `valid()` says
 * whether the body still fits the response schema; `changes` collects
 * what stayed, as `<what> <JSON pointer>`. Modes that change no body are
 * null.
 */
const MUTATORS = {
  dropOptional({ root, valid, rng, changes }) {
    walk(root, '', (holder, key, at) => {
      if (Array.isArray(holder) || PROTECTED.has(key) || !coin(rng)) {
        return false;
      }
      const entries = Object.entries(holder);
      delete holder[key];
      if (valid()) {
        changes.push(`drop ${at}`);
        return true;
      }
      restore(holder, entries);
      return false;
    });
  },

  nulls({ root, valid, rng, changes }) {
    walk(root, '', (holder, key, at) => {
      const value = holder[key];
      if (Array.isArray(holder) || PROTECTED.has(key) || value === null) {
        return false;
      }
      if (!coin(rng)) return false;
      holder[key] = null;
      if (valid()) {
        changes.push(`null ${at}`);
        return true;
      }
      holder[key] = value;
      return false;
    });
  },

  extraFields({ root, valid, rng, changes }) {
    // The same fields on every object, so a list's items stay alike: an
    // item a node leaves out on purpose (a limit) has nothing the kept
    // ones lack.
    const names = [...EXTRA_NAMES];
    const extras = Array.from({ length: 1 + Math.floor(rng() * 3) }, () => [
      names.splice(Math.floor(rng() * names.length), 1)[0],
      pick(rng, EXTRA_VALUES),
    ]);
    const added = extras.map(([name]) => name);
    for (const { node, pointer } of objectsIn(root)) {
      if (added.some((name) => Object.hasOwn(node, name))) continue;
      for (const [name, value] of extras) node[name] = structuredClone(value);
      if (valid()) {
        changes.push(`extra ${pointer || '/'} ${added.join(', ')}`);
        continue;
      }
      for (const name of added) delete node[name];
    }
  },

  emptyLists({ root, valid, rng, changes }) {
    walk(root, '', (holder, key, at) => {
      const value = holder[key];
      if (!Array.isArray(value) || value.length === 0 || !coin(rng)) {
        return false;
      }
      holder[key] = [];
      if (valid()) {
        changes.push(`empty ${at}`);
        return true;
      }
      holder[key] = value;
      return false;
    });
  },

  longStrings({ root, valid, rng, changes }) {
    let budget = LONG_BUDGET;
    walk(root, '', (holder, key, at) => {
      const value = holder[key];
      if (typeof value !== 'string' || !coin(rng)) return false;
      if (!Array.isArray(holder) && PROTECTED.has(key)) return false;
      // A long string where it fits the budget and the schema, else a
      // short Unicode one (a field with a maxLength), else as it was (a
      // format, enum or pattern).
      const length = LONG_MIN + Math.floor(rng() * (LONG_MAX - LONG_MIN + 1));
      const tries = [
        () => (length <= budget ? unicodeText(rng, length) : undefined),
        () => unicodeText(rng, 1 + Math.floor(rng() * SHORT_MAX)),
      ];
      for (const make of tries) {
        const text = make();
        if (text === undefined) continue;
        holder[key] = text;
        if (valid()) {
          if (text.length > SHORT_MAX) budget -= text.length;
          changes.push(`long ${at} ${text.length}`);
          return true;
        }
      }
      holder[key] = value;
      return false;
    });
  },

  tinyPages: null,
  slow: null,
};

/**
 * `mutateResponse` with a log: `{ body, changes }`, `changes` being what
 * the mode changed (`null /data/0/first_name`, `drop /last_event`, ...).
 * `schema` is the response's JSON schema with its `$ref`s inlined
 * (`validator.responseSchema`). A body that doesn't fit it to begin with
 * comes back as it was.
 */
export function mutateWithChanges(body, schema, rng, mode) {
  if (!Object.hasOwn(MUTATORS, mode)) {
    throw new Error(`Unknown chaos mode "${mode}"`);
  }
  const root = structuredClone(body);
  const changes = [];
  const mutator = MUTATORS[mode];
  if (!mutator || !isObject(schema) || typeof root !== 'object' || !root) {
    return { body: root, changes };
  }
  const validate = validatorFor(schema);
  if (!validate(root)) return { body: root, changes };
  mutator({ root, valid: () => validate(root), rng, changes });
  return { body: root, changes };
}

/**
 * A copy of `body` bent in `mode`'s way within `schema`, drawing from
 * `rng`; `body` is never changed. `tinyPages` and `slow` change how the
 * fake answers (the page size, a delay), not the body, which comes back
 * as it was.
 */
export const mutateResponse = (body, schema, rng, mode) =>
  mutateWithChanges(body, schema, rng, mode).body;
