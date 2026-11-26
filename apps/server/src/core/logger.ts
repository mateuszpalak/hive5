import pino from 'pino';

export type Logger = pino.Logger;

/** Remove credentials from URLs before logging (WS clients pass ?token=). */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:token|code|state)=)[^&#]*/gi, '$1[redacted]');
}

interface RawReq {
  method?: string;
  url?: string;
  ip?: string;
  socket?: { remoteAddress?: string };
}

export function createLogger(opts: { level: string; pretty?: boolean; name?: string }): Logger {
  return pino({
    name: opts.name ?? 'hive',
    level: opts.level,
    serializers: {
      req: (req: RawReq) => ({ method: req.method, url: redactUrl(req.url ?? ''), ip: req.ip ?? req.socket?.remoteAddress }),
      err: pino.stdSerializers.err,
    },
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'headers.authorization', 'headers.cookie', '*.token', '*.secret'],
      censor: '[redacted]',
    },
    ...(opts.pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } }
      : {}),
  });
}
