import { z } from 'zod';
import type { CanvasDocument } from '../canvas.ts';
import type { ChannelPinView, ChannelTemplateView, CreateFromTemplateResult, RenderedTemplate, TemplateInstanceView, TemplateVariableView } from '../channel-templates.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export interface ChannelPinsResponse {
  pins: ChannelPinView[];
  template: TemplateInstanceView | null;
}

const text = z.string();
const slug = z.string().max(200);
const version = z.string().max(80);
const icon = z.string().max(4000).nullable();
const visibility = tolerantEnum(['public', 'private'], 'public');
const canvas = z.looseObject({ title: text, body: text }).nullable();
const namedRef = z.array(z.looseObject({ slug, name: text }));

const variableSchema = conforms<TemplateVariableView>()(
  z.looseObject({
    key: text,
    label: text,
    required: z.boolean(),
    default: text.optional(),
    help: text.optional(),
    type: tolerantEnum(['text', 'date'], 'text').optional(),
    builtin: z.boolean(),
  }),
);

const channelTemplateSchema = conforms<ChannelTemplateView>()(
  z.looseObject({
    slug,
    name: text,
    description: text,
    icon,
    source: tolerantEnum(['builtin', 'org'], 'builtin'),
    latestVersion: version,
    installedVersion: version.nullable(),
    enabled: z.boolean(),
    type: tolerantEnum(['incident', 'feature', 'sprint', 'project', 'custom'], 'custom'),
    visibility,
    namePattern: text,
    topic: text,
    ttlDays: z.number().nullable(),
    variables: z.array(variableSchema),
    canvas,
    agents: namedRef,
    workflows: namedRef,
    automations: namedRef,
  }),
);

export const channelTemplatesResponseSchema = conforms<{ templates: ChannelTemplateView[] }>()(z.looseObject({ templates: z.array(channelTemplateSchema) }));

const renderedTemplateSchema = conforms<RenderedTemplate>()(z.looseObject({ channelName: text, topic: text, canvas, missing: z.array(text) }));

export const channelTemplatePreviewResponseSchema = conforms<{ preview: RenderedTemplate }>()(z.looseObject({ preview: renderedTemplateSchema }));

const pinSchema = conforms<ChannelPinView>()(
  z.looseObject({
    id: idSchema,
    channelId: idSchema,
    kind: tolerantEnum(['workflow', 'automation'], 'workflow'),
    slug,
    refId: idSchema.nullable(),
    label: text,
    position: z.number(),
  }),
);

const pins = z.array(pinSchema);

export const createFromTemplateResultSchema = conforms<CreateFromTemplateResult>()(
  z.looseObject({
    channel: z.looseObject({ id: idSchema, name: text }),
    canvas: unvalidatedObject<CanvasDocument>().nullable(),
    pins,
    agents: z.array(z.looseObject({ slug, id: idSchema.nullable() })),
    ttlDays: z.number().nullable(),
    warnings: z.array(text),
  }),
);

const templateInstanceSchema = conforms<TemplateInstanceView>()(z.looseObject({ slug, version, name: text, icon, createdAt: isoDateSchema }));

export const channelPinsResponseSchema = conforms<ChannelPinsResponse>()(z.looseObject({ pins, template: templateInstanceSchema.nullable() }));

export const channelUnpinResponseSchema = conforms<{ pins: ChannelPinView[] }>()(z.looseObject({ pins }));
