import type { FastifyRequest } from 'fastify';
import { SESSION_COOKIE } from '@hive/contracts';
import type { HiveConfig } from '../config.ts';

const TAURI_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];
const DEV_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

const READING_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type OriginConfig = Pick<HiveConfig, 'isProd' | 'corsOrigins' | 'baseUrl'>;

export function isAllowedOrigin(config: OriginConfig, origin: string): boolean {
  return TAURI_ORIGINS.includes(origin) || (!config.isProd && DEV_ORIGINS.includes(origin)) || config.corsOrigins.includes(origin.toLowerCase()) || origin === new URL(config.baseUrl).origin;
}

function isOwnHost(origin: string, host: string): boolean {
  return URL.canParse(origin) && new URL(origin).host === host.toLowerCase();
}

export function isCrossSiteCookieUse(config: OriginConfig, req: Pick<FastifyRequest, 'method' | 'headers' | 'cookies' | 'host'>): boolean {
  const { origin, upgrade } = req.headers;
  if (!origin || !req.cookies[SESSION_COOKIE]) return false;
  if (READING_METHODS.has(req.method) && !upgrade) return false;
  return !isAllowedOrigin(config, origin) && !isOwnHost(origin, req.host);
}
