import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { CORE_CAPABILITIES, CORE_CONTRACT_REVISION } from '@hive/contracts';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { CORE_ERROR_REASONS } from './error-reasons.ts';
import { CORE_PROTOCOL_VERSION } from './protocol.ts';
import {
  CORE_EVENT_DATA_SCHEMAS,
  CORE_NOTIFICATION_SCHEMAS,
  CORE_RESULT_SCHEMAS,
  coreApprovalSchema,
  coreScreenSchema,
  coreSessionSchema,
  parseCoreFrame,
  parseCoreNotification,
  parseCoreResult,
  serverHelloResultSchema,
  tokenUsageSchema,
} from './schema.ts';

/**
 * PLQ-424 conformance: the Rust-generated JSON Schema, the sample frames built from the Rust types
 * and the zod schemas of this package agree. Regenerate both files with
 * `HIVE5_CORE_UPDATE_SCHEMA=1 cargo test --manifest-path crates/hive5-core/Cargo.toml protocol::`.
 */

type Json = Record<string, unknown>;
interface Sample {
  name: string;
  method?: string;
  frame: Json;
}

const schemaDir = join(import.meta.dirname, '../../../crates/hive5-core/schema');
const doc = JSON.parse(readFileSync(join(schemaDir, 'hive5-core.schema.json'), 'utf8')) as Json;
const samples = (JSON.parse(readFileSync(join(schemaDir, 'hive5-core.samples.json'), 'utf8')) as { samples: Sample[] }).samples;
const defs = doc['$defs'] as Record<string, Json>;
const section = (name: string) => doc[name] as Record<string, Json>;

const ajv = new Ajv2020({ strict: true, strictTypes: false, allowUnionTypes: true, validateFormats: false, allErrors: true });
/** a validator for one subschema of the document (refs resolve against its `$defs`) */
function validator(schema: Json) {
  return ajv.compile({ $schema: String(doc['$schema']), $defs: defs, ...schema });
}
const frameValidator = validator({ $ref: doc['$ref'] });
const resultValidators = new Map(Object.entries(section('x-results')).map(([m, s]) => [m, validator(s)]));

function definition(schema: Json): Json {
  const ref = schema['$ref'];
  if (typeof ref !== 'string') return schema;
  const name = ref.replace('#/$defs/', '');
  const def = defs[name];
  if (!def) throw new Error(`no $defs/${name}`);
  return def;
}

/** `anyValue`: properties of any JSON value (`true` / description only) — zod's `unknown()` also accepts a missing key */
function jsonShape(schema: Json): { keys: string[]; required: Set<string>; anyValue: Set<string> } {
  const def = definition(schema);
  const props = (def['properties'] as Record<string, unknown> | undefined) ?? {};
  const isAny = (s: unknown) => s === true || (typeof s === 'object' && s !== null && Object.keys(s).every((k) => k === 'description'));
  return {
    keys: Object.keys(props).sort(),
    required: new Set((def['required'] as string[] | undefined) ?? []),
    anyValue: new Set(
      Object.entries(props)
        .filter(([, s]) => isAny(s))
        .map(([k]) => k),
    ),
  };
}

function zodShape(schema: z.ZodObject): { keys: string[]; optional: Set<string> } {
  const entries = Object.entries(schema.shape as Record<string, z.ZodType>);
  return { keys: entries.map(([k]) => k).sort(), optional: new Set(entries.filter(([, s]) => s.safeParse(undefined).success).map(([k]) => k)) };
}

/** same property names; a field the daemon always sends may be optional in zod only when listed (older daemons omit it) */
function expectSameShape(label: string, json: Json, schema: z.ZodObject, tolerated: readonly string[] = []) {
  const j = jsonShape(json);
  const zz = zodShape(schema);
  expect(zz.keys, `${label}: property names`).toEqual(j.keys);
  for (const key of j.required) {
    if (zz.optional.has(key) && !tolerated.includes(key) && !j.anyValue.has(key)) throw new Error(`${label}.${key}: required by the daemon schema but optional in zod`);
  }
  for (const key of j.keys) {
    if (!j.required.has(key) && !zz.optional.has(key)) throw new Error(`${label}.${key}: optional on the wire but required in zod`);
  }
}

describe('hive5-core JSON Schema ↔ zod', () => {
  it('announces the same protocol, contract revision and capabilities', () => {
    expect(doc['x-protocol']).toBe(CORE_PROTOCOL_VERSION);
    expect(doc['x-contractRevision']).toBe(CORE_CONTRACT_REVISION);
    expect(doc['x-capabilities']).toEqual([...CORE_CAPABILITIES]);
  });

  it('covers the same methods, notifications and event types', () => {
    expect(Object.keys(section('x-results')).sort()).toEqual(Object.keys(CORE_RESULT_SCHEMAS).sort());
    expect(Object.keys(section('x-notifications')).sort()).toEqual(Object.keys(CORE_NOTIFICATION_SCHEMAS).sort());
    expect(Object.keys(section('x-events')).sort()).toEqual(Object.keys(CORE_EVENT_DATA_SCHEMAS).sort());
  });

  it('describes the shared objects with the same fields', () => {
    expectSameShape('CoreSession', { $ref: '#/$defs/CoreSession' }, coreSessionSchema);
    expectSameShape('CoreApproval', { $ref: '#/$defs/CoreApproval' }, coreApprovalSchema);
    expectSameShape('CoreScreen', { $ref: '#/$defs/CoreScreen' }, coreScreenSchema);
    expectSameShape('TokenUsage', { $ref: '#/$defs/TokenUsage' }, tokenUsageSchema);
    expectSameShape('HelloResult', section('x-results')['server.hello']!, serverHelloResultSchema, ['contractRevision', 'capabilities']);
    for (const [type, schema] of Object.entries(section('x-events'))) expectSameShape(`event ${type}`, schema, CORE_EVENT_DATA_SCHEMAS[type as keyof typeof CORE_EVENT_DATA_SCHEMAS]);
    for (const [method, schema] of Object.entries(section('x-notifications')))
      expectSameShape(`notification ${method}`, schema, CORE_NOTIFICATION_SCHEMAS[method as keyof typeof CORE_NOTIFICATION_SCHEMAS]);
  });

  it('uses the one ErrorReason list (PLQ-425) and the same detach reasons', () => {
    expect((defs['ErrorReason'] as { enum: string[] }).enum).toEqual([...CORE_ERROR_REASONS]);
    expect((defs['DetachReason'] as { enum: string[] }).enum).toEqual(CORE_NOTIFICATION_SCHEMAS['session.detached'].shape.reason.options);
  });

  it('knows every agent event type the daemon sends', () => {
    const agentEvent = defs['AgentEvent'] as { oneOf: { properties: { type: { const: string } } }[] };
    const rustTypes = agentEvent.oneOf.map((v) => v.properties.type.const);
    const zodTypes = (CORE_EVENT_DATA_SCHEMAS['agent.event'].shape.event.options as z.ZodObject[]).map((o) => (o.shape['type'] as z.ZodLiteral<string>).value);
    for (const t of rustTypes) expect(zodTypes).toContain(t);
  });

  it('has samples for every notification and event type', () => {
    const names = new Set(samples.map((s) => s.name));
    for (const type of Object.keys(CORE_EVENT_DATA_SCHEMAS)) expect(names).toContain(`event ${type}`);
    for (const method of Object.keys(CORE_NOTIFICATION_SCHEMAS).filter((m) => m !== 'event')) expect(names).toContain(`notification ${method}`);
  });

  describe.each(samples.map((s) => [s.name, s] as const))('sample %s', (_name, sample) => {
    it('passes the JSON Schema and the zod schemas', () => {
      expect(frameValidator(sample.frame), JSON.stringify(frameValidator.errors)).toBe(true);
      const frame = parseCoreFrame(sample.frame);
      expect(frame.status).toBe('ok');
      if (frame.status !== 'ok') return;
      if (frame.value.kind === 'notification') {
        const n = parseCoreNotification(frame.value.method, frame.value.params);
        expect(n.status, n.status === 'invalid' ? n.issues : '').toBe('ok');
        if (n.status === 'ok') expect(n.value.method).not.toBe('unknown');
      }
      if (sample.method) {
        expect(frame.value.kind).toBe('result');
        const v = resultValidators.get(sample.method)!;
        const result = sample.frame['result'];
        expect(v(result), JSON.stringify(v.errors)).toBe(true);
        const parsed = parseCoreResult(sample.method, result);
        expect(parsed.status, parsed.status === 'invalid' ? parsed.issues : '').toBe('ok');
      }
    });
  });

  it('both reject the same broken frames', () => {
    const created = structuredClone(samples.find((s) => s.name === 'event session.created')!.frame) as { params: { event: { data: { session: Json } } } };
    delete created.params.event.data.session['cwd'];
    expect(frameValidator(created)).toBe(false);
    expect(parseCoreNotification('event', created.params).status).toBe('invalid');

    const status = structuredClone(samples.find((s) => s.name === 'event session.status')!.frame) as { params: { event: { data: Json } } };
    status.params.event.data['status'] = 'sleeping';
    expect(frameValidator(status)).toBe(false);
    expect(parseCoreNotification('event', status.params).status).toBe('invalid');

    const hello = structuredClone(samples.find((s) => s.method === 'server.hello')!.frame['result']) as Json;
    delete hello['daemonId'];
    expect(resultValidators.get('server.hello')!(hello)).toBe(false);
    expect(parseCoreResult('server.hello', hello).status).toBe('invalid');

    const overflow = { jsonrpc: '2.0', method: 'events.overflow', params: { subscriptionId: 'sub_1', lastSeq: -1 } };
    expect(frameValidator(overflow)).toBe(false);
    expect(parseCoreNotification(overflow.method, overflow.params).status).toBe('invalid');
  });

  it('tolerates what an additive change may bring', () => {
    const hello = { ...(samples.find((s) => s.method === 'server.hello')!.frame['result'] as Json), newField: 1, capabilities: ['json-schema', 'teleport'] };
    expect(parseCoreResult('server.hello', hello).status).toBe('ok');
    expect(parseCoreNotification('workspace.changed', { anything: true })).toEqual({ status: 'ok', value: { method: 'unknown', name: 'workspace.changed' } });
    const future = { subscriptionId: 's', event: { seq: 9, ts: 't', type: 'session.teleported', data: {} } };
    expect(parseCoreNotification('event', future)).toEqual({ status: 'unknown', kind: 'session.teleported' });
    const futureAgent = { subscriptionId: 's', event: { seq: 9, ts: 't', sessionId: 's1', type: 'agent.event', data: { turn: 1, event: { type: 'hologram' } } } };
    expect(parseCoreNotification('event', futureAgent)).toEqual({ status: 'unknown', kind: 'agent.event:hologram' });
  });
});
