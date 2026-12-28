import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

const WILDCARD_ADDRESS = /^(https?):\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::([1-9]\d{0,4}))?\/?$/;
const LABEL_BYTES = 16;
const LABEL = /^p[0-9a-f]{32}$/;
const LOCAL = 'localhost';

const isLocal = (domain: string) => domain === LOCAL || domain.endsWith(`.${LOCAL}`);
const lastTwoLabels = (host: string) => host.split('.').slice(-2).join('.');

export function newPreviewLabel(): string {
  return `p${randomBytes(LABEL_BYTES).toString('hex')}`;
}

export class PreviewAddress {
  readonly #scheme: string;
  readonly #domain: string;
  readonly #port: string;

  private constructor(scheme: string, domain: string, port: string) {
    this.#scheme = scheme;
    this.#domain = domain;
    this.#port = port;
  }

  static parse(value: string): PreviewAddress | null {
    const [, scheme, domain, port] = WILDCARD_ADDRESS.exec(value.trim().toLowerCase()) ?? [];
    if (!scheme || !domain || isIP(domain)) return null;
    if (scheme === 'http' && !isLocal(domain)) return null;
    if (!domain.includes('.') && domain !== LOCAL) return null;
    return new PreviewAddress(scheme, domain, port ? `:${port}` : '');
  }

  get secure(): boolean {
    return this.#scheme === 'https';
  }

  owns(host: string): boolean {
    if (this.#domain === LOCAL) return this.labelOf(host) !== null;
    return host === this.#domain || host.endsWith(`.${this.#domain}`);
  }

  labelOf(host: string): string | null {
    const label = host.endsWith(`.${this.#domain}`) ? host.slice(0, -this.#domain.length - 1) : '';
    return LABEL.test(label) ? label : null;
  }

  originOf(label: string): string {
    return `${this.#scheme}://${label}.${this.#domain}${this.#port}`;
  }

  sharesSiteWith(hiveHost: string): boolean {
    return this.owns(hiveHost) || lastTwoLabels(hiveHost) === lastTwoLabels(`${newPreviewLabel()}.${this.#domain}`);
  }
}
