import { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { Id } from '@hive/contracts';
import { moduleOff, type ModuleContext, WEBHOOK_RATE_LIMIT } from '../../sdk.ts';
import type { LinearBridge } from './bridge.ts';
import { MODULE_ID } from './types.ts';

export const LINEAR_WEBHOOK_PATH = '/api/plugins/linear/webhook';
const STATUS_PATH = '/api/tasks/linear/status';
const PROJECTS_PATH = '/api/tasks/linear/projects';
const SYNC_PATH = '/api/tasks/linear/sync';

type RawRequest = FastifyRequest & { rawBody?: string };

export function registerLinearRoutes(ctx: ModuleContext, linear: LinearBridge): void {
  const { auth, rootApp } = ctx;
  const orgOf = async (req: FastifyRequest): Promise<Id> => {
    const orgId = auth.org(req).id;
    if (!(await linear.isOn(orgId))) throw moduleOff(MODULE_ID);
    return orgId;
  };

  rootApp.get(STATUS_PATH, { preHandler: auth.requireOrgRole('member') }, async (req) => ({ status: await linear.status(await orgOf(req)) }));

  rootApp.get(PROJECTS_PATH, { preHandler: auth.requireOrgRole('admin') }, async (req) => linear.projects(await orgOf(req)));

  rootApp.post(SYNC_PATH, { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const orgId = await orgOf(req);
    const result = await linear.syncOrg(orgId);
    return { result, status: await linear.status(orgId) };
  });

  if (rootApp.hasRoute({ method: 'POST', url: LINEAR_WEBHOOK_PATH })) return;
  rootApp.post(
    LINEAR_WEBHOOK_PATH,
    {
      config: WEBHOOK_RATE_LIMIT,
      bodyLimit: 2 * 1024 * 1024,
      preParsing: async (req: FastifyRequest, _reply, payload) => {
        const chunks: Buffer[] = [];
        for await (const chunk of payload) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
        const raw = Buffer.concat(chunks);
        (req as RawRequest).rawBody = raw.toString('utf8');
        return Readable.from([raw]);
      },
    },
    async (req, reply) => {
      const res = await linear.handleWebhook({
        headers: req.headers,
        rawBody: (req as RawRequest).rawBody ?? '',
        body: req.body,
        query: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
      });
      return reply.status(res.status).send(res.body);
    },
  );
}
