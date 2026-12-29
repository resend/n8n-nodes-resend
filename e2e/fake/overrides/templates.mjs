import { randomUUID } from 'node:crypto';
import { notFound, validationError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import { listReply, reply } from './contacts-store.mjs';
import { recipients } from './outbox.mjs';

/**
 * The templates area: templates by id or alias, their versions (the draft
 * every edit changes, and the copy `publish` takes, which sends use), and
 * what a send with a template becomes (`templateSend`, for the emails
 * area). Placeholders (`fillPlaceholders`) are shared with broadcasts.
 *
 * A stored template is `{ object, id, current_version_id, name, alias?,
 * from?, subject?, reply_to, html, text?, variables, created_at,
 * updated_at, status, published_at, has_unpublished_versions, published }`,
 * `published` being null or the published `{ from, subject, reply_to,
 * html, text, variables }`. Each variable is `{ id, key, type,
 * fallback_value?, created_at, updated_at }`.
 */

const TEMPLATES = '/templates';

/** At most this many variables per template (Resend's docs). */
const MAX_VARIABLES = 50;
/** Variable keys Resend keeps for itself (its template docs). */
const RESERVED_KEYS = [
  'FIRST_NAME',
  'LAST_NAME',
  'EMAIL',
  'UNSUBSCRIBE_URL',
  'RESEND_UNSUBSCRIBE_URL',
  'contact',
  'this',
];
// unverified: our assumption that a key is only letters, numbers and
// underscores.
const VARIABLE_KEY = /^[A-Za-z0-9_]+$/;
/** Whether a fallback value fits each variable type, and its wording. */
const TYPES = {
  string: [(v) => typeof v === 'string', 'a string'],
  number: [(v) => typeof v === 'number' && Number.isFinite(v), 'a number'],
  boolean: [(v) => typeof v === 'boolean', 'a boolean'],
  object: [isObject, 'an object'],
  list: [Array.isArray, 'a list'],
};

// ---------- placeholders ----------

/** `{{{KEY}}}`, `{{{ KEY }}}`, `{{{contact.first_name|fallback}}}`. */
const PLACEHOLDER = /\{\{\{\s*([A-Za-z0-9_.]+)\s*(?:\|([^}]*))?\}\}\}/g;

/**
 * `source` with each `{{{key}}}` or `{{{key|fallback}}}` replaced by
 * `resolve(key, fallback)`; null and undefined render empty, objects and
 * lists as JSON.
 */
export function fillPlaceholders(source, resolve) {
  if (typeof source !== 'string') return source;
  return source.replace(PLACEHOLDER, (_, key, inline) => {
    const value = resolve(key, inline?.trim());
    if (value === undefined || value === null) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  });
}

/**
 * `source` filled from the send's `variables`, then the template
 * variables' `fallback_value`, then the placeholder's own fallback.
 */
// unverified: that the placeholder's own `{{{KEY|fallback}}}` comes after
// the declared `fallback_value`, and that a key (declared or not) with no
// value, no declared fallback and no fallback of its own renders empty.
function renderTemplate(source, variables = {}, definitions = []) {
  return fillPlaceholders(
    source,
    (key, inline) =>
      variables[key] ??
      definitions.find((d) => d.key === key)?.fallback_value ??
      inline,
  );
}

// ---------- the store ----------

/** The stored template with this id or alias. */
export function findTemplate(store, idOrAlias) {
  const templates = store.collection(TEMPLATES);
  return (
    templates.get(idOrAlias) ??
    [...templates.values()].find((t) => t.alias === idOrAlias)
  );
}

/**
 * 422 for the variables we assume Resend refuses: more than its documented
 * maximum, a reserved key (its docs list them), and, unverified (marked
 * below), a key that isn't letters, numbers and underscores, a key
 * declared twice, and a fallback value that doesn't fit the variable's
 * type.
 */
function checkVariables(variables = []) {
  if (variables.length > MAX_VARIABLES) {
    return validationError(
      `A template can have at most ${MAX_VARIABLES} variables.`,
    );
  }
  const seen = new Set();
  for (const { key, type, fallback_value } of variables) {
    // unverified: the key rule (VARIABLE_KEY) and its wording.
    if (!VARIABLE_KEY.test(key)) {
      return validationError(
        `The variable key "${key}" can only have letters, numbers and underscores.`,
      );
    }
    if (RESERVED_KEYS.includes(key)) {
      return validationError(`The variable key "${key}" is reserved.`);
    }
    // unverified: Resend's answer to one key declared twice.
    if (seen.has(key)) {
      return validationError(`The variable "${key}" is declared twice.`);
    }
    seen.add(key);
    // unverified: that Resend checks a fallback value against the
    // variable's type, and its wording when it doesn't fit.
    const [fits, wording] = TYPES[type];
    if (fallback_value !== undefined && !fits(fallback_value)) {
      return validationError(
        `The fallback value of "${key}" must be ${wording}, as its type is ${type}.`,
      );
    }
  }
  return undefined;
}

/** 422 for a create or update body (`template` is the one updated). */
function checkFields(store, body, template) {
  if (body.alias !== undefined) {
    const other = findTemplate(store, body.alias);
    // unverified: Resend's status and wording for an alias in use.
    if (other && other !== template) {
      return validationError(
        `A template with the alias "${body.alias}" already exists.`,
      );
    }
  }
  return checkVariables(body.variables);
}

/**
 * Variables as stored, at the time `now`: a key the template had keeps its
 * id and `created_at`.
 */
function storeVariables(variables, previous, now) {
  return variables.map(({ key, type, fallback_value }) => {
    const old = previous.find((v) => v.key === key);
    const stored = { id: old?.id ?? randomUUID(), key, type };
    if (fallback_value !== undefined) stored.fallback_value = fallback_value;
    stored.created_at = old?.created_at ?? now;
    stored.updated_at = now;
    return stored;
  });
}

/** The content a version holds, deep-copied. */
const contentOf = (t) =>
  structuredClone({
    from: t.from,
    subject: t.subject,
    reply_to: t.reply_to,
    html: t.html,
    text: t.text,
    variables: t.variables,
  });

/** Adds a draft template made of `content` and answers it. */
function insertTemplate(store, now, { name, alias, ...content }) {
  const template = {
    object: 'template',
    id: randomUUID(),
    current_version_id: randomUUID(),
    name,
    alias,
    from: content.from,
    subject: content.subject,
    reply_to: content.reply_to ?? null,
    html: content.html,
    text: content.text,
    variables: content.variables,
    created_at: now,
    updated_at: now,
    status: 'draft',
    published_at: null,
    has_unpublished_versions: false,
    published: null,
  };
  store.collection(TEMPLATES).set(template.id, template);
  return template;
}

// ---------- views ----------

const withOptional = (view, t, keys) => {
  for (const key of keys) if (t[key] !== undefined) view[key] = t[key];
  return view;
};

/**
 * A variable as Resend answers it: the spec says `fallback_value` comes back
 * as a string, whatever the variable's type.
 */
const variableView = (v) => {
  const view = { ...v };
  const fallback = v.fallback_value;
  if (
    fallback !== undefined &&
    fallback !== null &&
    typeof fallback !== 'string'
  ) {
    // unverified: how an object or array fallback is turned into a string.
    view.fallback_value =
      typeof fallback === 'object'
        ? JSON.stringify(fallback)
        : String(fallback);
  }
  return view;
};

/** A template as `GET /templates/{id}` shows it. */
const templateView = (t) =>
  withOptional(
    {
      object: 'template',
      id: t.id,
      current_version_id: t.current_version_id,
      name: t.name,
      created_at: t.created_at,
      updated_at: t.updated_at,
      status: t.status,
      published_at: t.published_at,
      reply_to: t.reply_to === null ? null : [...t.reply_to],
      html: t.html,
      variables: t.variables.map(variableView),
      has_unpublished_versions: t.has_unpublished_versions,
    },
    t,
    ['alias', 'from', 'subject', 'text'],
  );

/** A template in a list. */
const templateListView = (t) =>
  withOptional(
    {
      id: t.id,
      name: t.name,
      status: t.status,
      published_at: t.published_at,
      created_at: t.created_at,
      updated_at: t.updated_at,
    },
    t,
    ['alias'],
  );

const answer = (t) => reply(200, { id: t.id, object: 'template' });

// ---------- sending with a template ----------

/**
 * A send with `template` as the plain email it becomes, as `{ email }`, or
 * `{ error }`: 404 for an unknown template, 422 for one never published
 * ("Only published templates can be used when sending emails") or for a
 * variable without a fallback that the send doesn't give (Resend's docs:
 * the email is not sent and a validation error is returned). The email
 * takes the published version's `from` and `reply_to` unless it has its
 * own, its subject (rendered) unless it has one, and its HTML and text,
 * rendered with the send's variables.
 */
// unverified: the wordings, and that the subject is rendered (the old
// live run saw a rendered subject).
export function templateSend(store, email) {
  const template = findTemplate(store, email.template.id);
  if (!template) return { error: notFound('Template not found') };
  const version = template.published;
  if (!version) {
    return {
      error: validationError(
        `The template "${email.template.id}" is not published. Only published templates can be used when sending emails.`,
      ),
    };
  }
  const variables = email.template.variables ?? {};
  const missing = version.variables.find(
    (v) => v.fallback_value === undefined && variables[v.key] === undefined,
  );
  if (missing) {
    return {
      error: validationError(
        `Missing template variable \`${missing.key}\`: it has no fallback value, so the send must give it.`,
      ),
    };
  }
  const render = (source) =>
    renderTemplate(source, variables, version.variables);
  const { template: _, ...out } = email;
  out.template_id = template.id;
  out.from ??= version.from;
  out.subject ??= render(version.subject);
  out.reply_to ??= version.reply_to ?? undefined;
  out.html = render(version.html);
  if (typeof version.text === 'string') out.text = render(version.text);
  return { email: out };
}

// ---------- overrides ----------

const templateMissing = () => notFound('Template not found');

/** The template a path's `id` names by id or alias, or a 404. */
function templateAt(ctx) {
  const template = findTemplate(ctx.store, ctx.params.id);
  return template ? { template } : { error: templateMissing() };
}

export const overrides = {
  'POST /templates'(ctx) {
    const body = ctx.body;
    const error = checkFields(ctx.store, body);
    if (error) return error;
    const now = ctx.clock.iso();
    const template = insertTemplate(ctx.store, now, {
      name: body.name,
      alias: body.alias,
      from: body.from,
      subject: body.subject,
      reply_to: body.reply_to === undefined ? null : recipients(body.reply_to),
      html: body.html,
      text: body.text,
      variables: storeVariables(body.variables ?? [], [], now),
    });
    return reply(201, { id: template.id, object: 'template' });
  },

  'GET /templates'(ctx) {
    const templates = [...ctx.store.collection(TEMPLATES).values()];
    return listReply(ctx.query, templates, templateListView);
  },

  'GET /templates/{id}'(ctx) {
    const { template, error } = templateAt(ctx);
    return error ?? reply(200, templateView(template));
  },

  'PATCH /templates/{id}'(ctx) {
    const { template, error } = templateAt(ctx);
    if (error) return error;
    const body = ctx.body ?? {};
    const bad = checkFields(ctx.store, body, template);
    if (bad) return bad;
    const now = ctx.clock.iso();
    for (const key of ['name', 'alias', 'from', 'subject', 'html', 'text']) {
      if (body[key] !== undefined) template[key] = body[key];
    }
    if (body.reply_to !== undefined) {
      template.reply_to = recipients(body.reply_to);
    }
    if (body.variables !== undefined) {
      template.variables = storeVariables(
        body.variables,
        template.variables,
        now,
      );
    }
    template.updated_at = now;
    // unverified: every edit makes a new current version, and leaves a
    // published template with an unpublished one (Resend's docs: sends use
    // the published version until it is published again).
    template.current_version_id = randomUUID();
    if (template.published) template.has_unpublished_versions = true;
    return answer(template);
  },

  'DELETE /templates/{id}'(ctx) {
    const { template, error } = templateAt(ctx);
    if (error) return error;
    ctx.store.collection(TEMPLATES).delete(template.id);
    return reply(200, { object: 'template', id: template.id, deleted: true });
  },

  'POST /templates/{id}/publish'(ctx) {
    const { template, error } = templateAt(ctx);
    if (error) return error;
    template.status = 'published';
    // unverified: publishing again moves `published_at`.
    template.published_at = ctx.clock.iso();
    template.has_unpublished_versions = false;
    template.published = contentOf(template);
    return answer(template);
  },

  'POST /templates/{id}/duplicate'(ctx) {
    const { template, error } = templateAt(ctx);
    if (error) return error;
    const now = ctx.clock.iso();
    // unverified: the copy's name, that it is a draft without the alias,
    // and that it copies the latest edit rather than the published version.
    const content = contentOf(template);
    const copy = insertTemplate(ctx.store, now, {
      ...content,
      name: `${template.name} (copy)`,
      variables: storeVariables(content.variables, [], now),
    });
    return answer(copy);
  },
};
