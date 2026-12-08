import { randomUUID } from 'node:crypto';
import { fakeError, validationError } from '../errors.mjs';
import { isMissing } from '../validate.mjs';
import { reply } from './contacts-store.mjs';
import { canHostInbox, findDomainByName } from './domains-store.mjs';
import {
  addressError,
  cursorPage,
  draftsOf,
  findInbox,
  fromNameError,
  INBOXES,
  inboxAt,
  inboxListView,
  inboxView,
  insertInbox,
  labelNotFound,
  labelsOf,
  labelView,
  normalizeInboxAddress,
  randomColor,
  threadsOf,
} from './inboxes-store.mjs';

/**
 * Inboxes, their agent settings and their labels (inboxes-store.mjs). An
 * inbox takes an address on one of the account's domains that can take
 * it (`canHostInbox`), unique ignoring case.
 */

/** Labels an inbox can have (the Create Label docs). */
const MAX_LABELS = 100;

/** 422 when another label of `labels` is called `name`, ignoring case. */
// unverified: the wording.
function nameTaken(labels, name, self) {
  const wanted = name.toLowerCase();
  const other = [...labels.values()].find(
    (label) => label !== self && label.name.toLowerCase() === wanted,
  );
  return other
    ? validationError(`A label named "${name}" already exists in this inbox.`)
    : undefined;
}

/** The path's label as `{ inbox, labels, label }`, or `{ error }`. */
function labelAt(ctx) {
  const { inbox, error } = inboxAt(ctx);
  if (error) return { error };
  const labels = labelsOf(ctx.store, inbox);
  const label = labels.get(ctx.params.label_id);
  return label
    ? { inbox, labels, label }
    : { error: labelNotFound(ctx.params.label_id) };
}

const agentView = (agent) => ({
  object: 'inbox_agent',
  instructions: agent.instructions,
  tone: agent.tone,
  actions: [...agent.actions],
});

export const overrides = {
  /** Newest first. */
  'GET /inboxes'(ctx) {
    const inboxes = [...ctx.store.collection(INBOXES).values()].reverse();
    return cursorPage(
      ctx.query,
      inboxes,
      (inbox) => inboxListView(ctx.store, inbox),
      'an inbox',
    );
  },

  'POST /inboxes'(ctx) {
    const { email_address: rawAddress, forwarding = false } = ctx.body;
    const address = normalizeInboxAddress(rawAddress);
    const problem = addressError(address) ?? fromNameError(ctx.body.from_name);
    if (problem) return problem;
    const domainName = address.split('@')[1];
    const domain = findDomainByName(ctx.store, domainName);
    // unverified: the wording of these 422s and of the 409, and the 409's
    // name; the docs give the statuses and when.
    if (!domain) {
      return validationError(
        `The ${domainName} domain is not one of your verified domains. Add and verify it on https://resend.com/domains`,
      );
    }
    if (!canHostInbox(domain, ctx.clock.now(), { forwarding })) {
      return validationError(
        forwarding
          ? `The ${domain.name} domain needs its DKIM and SPF records verified.`
          : `The ${domain.name} domain needs receiving enabled, with its MX record verified or pending. Set \`forwarding\` to true to receive without one.`,
      );
    }
    if (findInbox(ctx.store, address)) {
      return fakeError(
        409,
        'validation_error',
        `The address ${address} is already in use by an inbox.`,
      );
    }
    const inbox = insertInbox(ctx.store, ctx.clock, domain, {
      ...ctx.body,
      email_address: address,
      forwarding,
    });
    return reply(201, { object: 'inbox', id: inbox.id });
  },

  'GET /inboxes/{inbox_id}'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    return error ?? reply(200, inboxView(ctx.store, inbox));
  },

  /** `name` is trimmed; an empty `from_name` removes it (the docs). */
  'PATCH /inboxes/{inbox_id}'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const { name, from_name: fromName } = ctx.body;
    if (typeof name === 'string' && name.trim() === '') {
      // unverified: the wording.
      return validationError(
        'The `name` must be between 1 and 64 characters after trimming.',
      );
    }
    const problem = fromNameError(fromName);
    if (problem) return problem;
    if (name !== undefined) inbox.name = name.trim();
    if (fromName !== undefined) inbox.from_name = fromName || null;
    inbox.updated_at = ctx.clock.iso();
    return reply(200, { object: 'inbox', id: inbox.id });
  },

  /** With its labels, threads and drafts. */
  'DELETE /inboxes/{inbox_id}'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    ctx.store.collection(INBOXES).delete(inbox.id);
    for (const collectionOf of [labelsOf, threadsOf, draftsOf]) {
      collectionOf(ctx.store, inbox).clear();
    }
    return reply(200, { object: 'inbox', id: inbox.id, deleted: true });
  },

  'GET /inboxes/{inbox_id}/agent'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    return error ?? reply(200, agentView(inbox.agent));
  },

  /**
   * Sets the fields sent: `null` clears `instructions` or `tone`, and
   * `actions` replaces the list. Instructions are kept trimmed.
   */
  // unverified: that Resend keeps the instructions trimmed, and that the
  // agent's id stays the same.
  'PATCH /inboxes/{inbox_id}/agent'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const { instructions, tone, actions } = ctx.body;
    if (typeof instructions === 'string' && instructions.trim() === '') {
      // unverified: the wording.
      return validationError(
        'The `instructions` must be between 1 and 4000 characters, not counting whitespace at the start and end.',
      );
    }
    const { agent } = inbox;
    if (instructions !== undefined) {
      agent.instructions = instructions === null ? null : instructions.trim();
    }
    if (tone !== undefined) agent.tone = tone;
    if (actions !== undefined) agent.actions = [...new Set(actions)];
    return reply(200, { object: 'inbox_agent', id: agent.id });
  },

  /** Oldest first. */
  'GET /inboxes/{inbox_id}/labels'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const labels = [...labelsOf(ctx.store, inbox).values()];
    return reply(200, {
      object: 'list',
      data: labels.map((label) => ({
        ...labelView(label),
        created_at: label.created_at,
      })),
    });
  },

  /** Colors are kept upper case; a label without one gets a random one. */
  'POST /inboxes/{inbox_id}/labels'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const labels = labelsOf(ctx.store, inbox);
    if (labels.size >= MAX_LABELS) {
      // unverified: the wording.
      return validationError(`An inbox can have at most ${MAX_LABELS} labels.`);
    }
    const { name, color } = ctx.body;
    const trimmed = name.trim();
    if (trimmed === '') {
      // unverified: the wording.
      return validationError(
        'The `name` must be between 1 and 64 characters after trimming.',
      );
    }
    const taken = nameTaken(labels, trimmed);
    if (taken) return taken;
    const label = {
      id: randomUUID(),
      name: trimmed,
      color: (color ?? randomColor()).toUpperCase(),
      created_at: ctx.clock.iso(),
    };
    labels.set(label.id, label);
    return reply(201, { object: 'inbox_label', id: label.id });
  },

  /**
   * The spec marks this body optional, as it does Send Draft's, which may
   * have none; without one (`isMissing`), the fake answers as the engine
   * does for a body the spec requires.
   */
  // unverified: Resend's answer to an update without a body.
  'PATCH /inboxes/{inbox_id}/labels/{label_id}'(ctx) {
    const { labels, label, error } = labelAt(ctx);
    if (error) return error;
    if (isMissing(ctx.body)) {
      return validationError('request body is required');
    }
    const { name, color } = ctx.body;
    if (name !== undefined) {
      const trimmed = name.trim();
      if (trimmed === '') {
        // unverified: the wording.
        return validationError(
          'The `name` must be between 1 and 64 characters after trimming.',
        );
      }
      const taken = nameTaken(labels, trimmed, label);
      if (taken) return taken;
      label.name = trimmed;
    }
    if (color !== undefined) label.color = color.toUpperCase();
    return reply(200, { object: 'inbox_label', id: label.id });
  },

  /** And off every thread that has it (the docs). */
  'DELETE /inboxes/{inbox_id}/labels/{label_id}'(ctx) {
    const { inbox, labels, label, error } = labelAt(ctx);
    if (error) return error;
    labels.delete(label.id);
    for (const thread of threadsOf(ctx.store, inbox).values()) {
      thread.labels = thread.labels.filter((id) => id !== label.id);
    }
    return reply(200, { object: 'inbox_label', id: label.id, deleted: true });
  },
};
