// The contract's own schemas, bundled into check.mjs, and a validator for the part of JSON Schema 2020-12 they use
// ($ref to #/$defs, type, const, enum, required, properties, additionalProperties, items, oneOf, anyOf, not,
// contains, minItems, uniqueItems, minLength, maxLength, pattern, minimum, maximum, propertyNames). AHP's own
// frames are checked by AHP's library and reducers, not here.

import fire from '../schema/saint-elmo.schema.json';
import registry from '../schema/registry.schema.json';
import report from '../schema/report.schema.json';

type Schema = Record<string, any>;
const DOCS: Record<string, Schema> = { 'fire': fire, registry, report };

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  return actual === t || (t === 'number' && actual === 'integer');
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function check(root: Schema, schema: Schema | boolean, value: unknown, path: string, out: string[]): void {
  if (schema === true) return;
  if (schema === false) { out.push(`${path}: not allowed`); return; }
  if (schema.$ref) {
    const name = String(schema.$ref).replace('#/$defs/', '');
    const target = root.$defs?.[name];
    if (!target) { out.push(`${path}: unknown $ref ${schema.$ref}`); return; }
    check(root, target, value, path, out);
  }
  if (schema.type !== undefined) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(t => typeMatches(value, t))) { out.push(`${path}: expected ${types.join('|')}, got ${typeOf(value)}`); return; }
  }
  if ('const' in schema && !equal(schema.const, value)) out.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e: unknown) => equal(e, value))) out.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${path}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${path}: too long`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${path}: doesn't match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path}: needs ${schema.minItems} item(s)`);
    if (schema.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) out.push(`${path}: items repeat`);
    if (schema.items) value.forEach((v, i) => check(root, schema.items, v, `${path}/${i}`, out));
    if (schema.contains && !value.some(v => validateWith(root, schema.contains, v).length === 0)) out.push(`${path}: lacks a required item`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in obj)) out.push(`${path}: missing ${key}`);
    const props: Record<string, Schema> = schema.properties ?? {};
    for (const [key, v] of Object.entries(obj)) {
      if (props[key]) check(root, props[key], v, `${path}/${key}`, out);
      else if (schema.additionalProperties !== undefined) check(root, schema.additionalProperties, v, `${path}/${key}`, out);
      if (schema.propertyNames) check(root, schema.propertyNames, key, `${path}/(key ${key})`, out);
    }
  }
  if (schema.oneOf) {
    const passing = schema.oneOf.filter((s: Schema) => validateWith(root, s, value).length === 0).length;
    if (passing !== 1) out.push(`${path}: matches ${passing} of the allowed forms, not exactly one`);
  }
  if (schema.anyOf && !schema.anyOf.some((s: Schema) => validateWith(root, s, value).length === 0)) out.push(`${path}: matches none of the allowed forms`);
  if (schema.not && validateWith(root, schema.not, value).length === 0) out.push(`${path}: is a form that isn't allowed`);
}

function validateWith(root: Schema, schema: Schema | boolean, value: unknown): string[] {
  const out: string[] = [];
  check(root, schema, value, '', out);
  return out;
}

/** Problems with value against doc#def ([] when it validates). */
export function validate(doc: 'fire' | 'registry' | 'report', def: string | null, value: unknown): string[] {
  const root = DOCS[doc];
  const schema = def ? { $ref: `#/$defs/${def}` } : root;
  return validateWith(root, schema, value).slice(0, 8).map(p => `${def ?? doc}${p}`);
}

export const extensionSchema = fire;
