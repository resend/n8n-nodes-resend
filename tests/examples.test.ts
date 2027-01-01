import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  INode,
  INodeParameterResourceLocator,
  INodeParameters,
  INodeProperties,
  INodePropertyCollection,
  INodePropertyOptions,
  INodeTypeDescription,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { Resend } from '../nodes/Resend/Resend.node';
import { ResendTrigger } from '../nodes/Resend/ResendTrigger.node';

// The example workflows in examples/ are published as n8n templates. These
// checks fail when a change to the node breaks the Resend nodes in them, when
// a node reference or connection points at a node that isn't there, or when
// the sticky notes break n8n's template rules. Nodes of other packages are
// only checked for their names and connections.
const dir = join(__dirname, '..', 'examples');
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const descriptions: Record<string, INodeTypeDescription> = {
  'n8n-nodes-resend.resend': new Resend().description,
  'n8n-nodes-resend.resendTrigger': new ResendTrigger().description,
};
const STICKY = 'n8n-nodes-base.stickyNote';

type Connection = { node: string };
type Workflow = {
  nodes: INode[];
  connections: Record<string, Record<string, (Connection[] | null)[]>>;
  pinData?: Record<string, unknown>;
};

const isExpression = (value: unknown) =>
  typeof value === 'string' && value.startsWith('=');
const isObject = (value: unknown): value is INodeParameters =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const optionValues = (prop: INodeProperties) =>
  ((prop.options ?? []) as INodePropertyOptions[]).map((o) => o.value);

/**
 * Values set in `values` that `props` doesn't offer: unknown keys in
 * collections and fixed collections, option and multi-option values that
 * aren't listed, and resource locator modes the property doesn't have.
 */
function badValues(
  props: INodeProperties[],
  values: INodeParameters,
  path = '',
): string[] {
  const out: string[] = [];
  for (const prop of props) {
    const value = values[prop.name];
    if (value === undefined || isExpression(value)) continue;
    const at = `${path}${prop.name}`;
    const dynamic = Boolean(prop.typeOptions?.loadOptionsMethod);
    if (prop.type === 'options' && !dynamic) {
      // A name can appear more than once, for different versions.
      const offered = props
        .filter((p) => p.name === prop.name && p.type === 'options')
        .flatMap(optionValues);
      if (!offered.includes(value as string))
        out.push(`${at}=${String(value)}`);
    }
    if (prop.type === 'multiOptions' && !dynamic && Array.isArray(value)) {
      const offered = optionValues(prop);
      for (const v of value) {
        if (!offered.includes(v as string)) out.push(`${at}=${String(v)}`);
      }
    }
    if (prop.type === 'resourceLocator' && isObject(value)) {
      const { mode } = value as unknown as INodeParameterResourceLocator;
      if (!prop.modes?.some((m) => m.name === mode)) {
        out.push(`${at}.mode=${String(mode)}`);
      }
    }
    if (prop.type === 'collection' && isObject(value)) {
      const options = (prop.options ?? []) as INodeProperties[];
      for (const key of Object.keys(value)) {
        if (!options.some((o) => o.name === key)) out.push(`${at}.${key}`);
      }
      out.push(...badValues(options, value, `${at}.`));
    }
    if (prop.type === 'fixedCollection' && isObject(value)) {
      const groups = (prop.options ?? []) as INodePropertyCollection[];
      for (const [key, entries] of Object.entries(value)) {
        const group = groups.find((g) => g.name === key);
        if (!group) {
          out.push(`${at}.${key}`);
          continue;
        }
        for (const entry of [entries].flat()) {
          if (!isObject(entry)) continue;
          for (const field of Object.keys(entry)) {
            if (!group.values.some((v) => v.name === field)) {
              out.push(`${at}.${key}.${field}`);
            }
          }
          out.push(...badValues(group.values, entry, `${at}.${key}.`));
        }
      }
    }
  }
  return out;
}

const words = (text: string) =>
  text
    .replace(/[#*`>[\]()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;

describe.each(files)('examples/%s', (file) => {
  const workflow = JSON.parse(
    readFileSync(join(dir, file), 'utf8'),
  ) as Workflow;
  const notes = workflow.nodes.filter((n) => n.type === STICKY);
  const nodes = workflow.nodes.filter((n) => n.type !== STICKY);
  const names = new Set(nodes.map((n) => n.name));
  const resendNodes = nodes.filter((n) => descriptions[n.type]);

  it('uses the Resend node', () => {
    expect(resendNodes.length).toBeGreaterThan(0);
  });

  // `names` would hide a duplicate, which makes `$('Name')` ambiguous.
  it('has unique node names', () => {
    const all = workflow.nodes.map((n) => n.name);
    expect(all.filter((name, i) => all.indexOf(name) !== i)).toEqual([]);
  });

  it('has no credentials or pinned data', () => {
    expect(nodes.filter((n) => n.credentials).map((n) => n.name)).toEqual([]);
    expect(Object.keys(workflow.pinData ?? {})).toEqual([]);
  });

  it('connects existing nodes and references existing nodes', () => {
    const missing: string[] = [];
    for (const [from, outputs] of Object.entries(workflow.connections)) {
      if (!names.has(from)) missing.push(`connection from ${from}`);
      for (const list of Object.values(outputs)) {
        for (const connection of list.flat()) {
          if (connection && !names.has(connection.node)) {
            missing.push(`connection to ${connection.node}`);
          }
        }
      }
    }
    for (const node of nodes) {
      const json = JSON.stringify(node.parameters);
      for (const [, name] of json.matchAll(/\$\(\\?['"]([^'"\\]+)\\?['"]\)/g)) {
        if (!names.has(name)) missing.push(`${node.name} -> $('${name}')`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("follows n8n's sticky note rules", () => {
    const overview = notes.filter((n) => !n.parameters.color);
    expect(overview).toHaveLength(1);
    const content = String(overview[0].parameters.content);
    expect(content).toMatch(/### How it works[\s\S]*### Setup/);
    expect(content).toContain('n8n-nodes-resend');
    expect(words(content)).toBeGreaterThanOrEqual(100);
    expect(words(content)).toBeLessThanOrEqual(300);
    const long = notes
      .filter((n) => n.parameters.color === 7)
      .map((n) => String(n.parameters.content).replace(/^##.*$/m, ''))
      .filter((text) => words(text) >= 50);
    expect(long, 'section notes of 50 words or more').toEqual([]);
  });

  it.each(resendNodes.map((n) => [n.name, n] as const))(
    '%s has valid parameters',
    (_name, node) => {
      const description = descriptions[node.type];
      expect(node.typeVersion, 'the latest node version').toBe(
        Math.max(...[description.version].flat()),
      );
      const full = NodeHelpers.getNodeParameters(
        description.properties,
        node.parameters,
        true,
        false,
        node,
        description,
      ) as INodeParameters;
      const hidden = Object.keys(node.parameters).filter(
        (key) => !(key in full),
      );
      expect(hidden, 'parameters the node does not show').toEqual([]);
      const shown = description.properties.filter((p) =>
        NodeHelpers.displayParameter(full, p, node, description),
      );
      expect(badValues(shown, node.parameters), 'unknown values').toEqual([]);
      const issues = NodeHelpers.getNodeParametersIssues(
        description.properties,
        { ...node, parameters: full },
        description,
      );
      expect(issues?.parameters ?? {}, 'missing required parameters').toEqual(
        {},
      );
    },
  );
});
