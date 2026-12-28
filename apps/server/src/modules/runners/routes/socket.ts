import { DEVICE_TOKEN_PREFIX } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { RUNNER_CLOSE } from '../hub.ts';
import type { DeviceRecord } from '../repo.ts';
import type { RunnersRuntime } from '../runtime.ts';

const PREVIEW_CONNECTION_HEADER = 'x-hive5-preview-connection';

type Refused = { close: keyof typeof RUNNER_CLOSE; reason: string };

async function connectingDevice(rt: RunnersRuntime, req: FastifyRequest): Promise<{ device: DeviceRecord } | Refused> {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const device = token.startsWith(DEVICE_TOKEN_PREFIX) && token.length < 200 ? await rt.repo.byTokenHash(rt.hashToken(token)) : null;
  if (!device) return { close: 'unauthorized', reason: 'unauthorized' };
  if (!(await rt.repo.withActiveOwner([device.id])).has(device.id)) return { close: 'revoked', reason: 'the owner has no access to the organization' };
  return { device };
}

export function registerRunnerSocket(rt: RunnersRuntime): void {
  const { ctx, repo, hub } = rt;
  ctx.rootApp.get('/ws/runner', { websocket: true, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (socket, req) => {
    const early: string[] = [];
    const buffer = (raw: Buffer) => early.push(raw.toString());
    socket.on('message', buffer);
    const caller = await connectingDevice(rt, req);
    if ('close' in caller) return socket.close(RUNNER_CLOSE[caller.close], caller.reason);
    const { device } = caller;
    socket.off('message', buffer);
    hub.attach(device.id, socket, (hello) => {
      void repo
        .touch(device.id, { runnerVersion: hello.runnerVersion, os: hello.os })
        .then(async () => {
          await rt.signalWorkspace(device.id, 'hello');
          await rt.announce(device.id);
        })
        .catch((err) => ctx.log.warn({ err }, 'device hello failed'));
    });
    for (const raw of early) socket.emit('message', Buffer.from(raw));
    await repo.touch(device.id, {});
  });

  ctx.rootApp.get('/ws/runner/preview', { websocket: true, config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } }, async (socket, req) => {
    socket.pause();
    socket.on('error', () => socket.terminate());
    const caller = await connectingDevice(rt, req);
    const connectionId = String(req.headers[PREVIEW_CONNECTION_HEADER] ?? '');
    if (!('device' in caller) || !hub.tunnels.accept(caller.device.id, connectionId, socket)) socket.terminate();
    else socket.resume();
  });
}
