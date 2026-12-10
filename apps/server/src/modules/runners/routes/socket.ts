import { DEVICE_TOKEN_PREFIX } from '@hive/contracts';
import { RUNNER_CLOSE } from '../hub.ts';
import type { RunnersRuntime } from '../runtime.ts';

export function registerRunnerSocket(rt: RunnersRuntime): void {
  const { ctx, repo, hub } = rt;
  ctx.rootApp.get('/ws/runner', { websocket: true, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (socket, req) => {
    const early: string[] = [];
    const buffer = (raw: Buffer) => early.push(raw.toString());
    socket.on('message', buffer);
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const device = token.startsWith(DEVICE_TOKEN_PREFIX) && token.length < 200 ? await repo.byTokenHash(rt.hashToken(token)) : null;
    if (!device) {
      socket.close(RUNNER_CLOSE.unauthorized, 'unauthorized');
      return;
    }
    if (!(await ctx.identity.getOrgRole(device.ownerId, device.orgId))) {
      socket.close(RUNNER_CLOSE.revoked, 'owner left the organization');
      return;
    }
    socket.off('message', buffer);
    hub.attach(device.id, socket, (hello) => {
      void repo
        .touch(device.id, { runnerVersion: hello.runnerVersion, os: hello.os })
        .then(async () => {
          const fresh = await repo.get(device.id);
          if (fresh) await rt.pushSettings(fresh, true);
          await rt.announce(device.id);
        })
        .catch((err) => ctx.log.warn({ err }, 'device hello failed'));
    });
    await repo.touch(device.id, {});
    for (const raw of early) socket.emit('message', Buffer.from(raw));
  });
}
