import postgres from 'postgres';

export type Db = postgres.Sql;
export type Tx = postgres.TransactionSql;
export type Queryable = Db | Tx;

const TIMESTAMP_OIDS = [1082, 1114, 1184];

export function createDb(url: string, options: { max?: number; onnotice?: (n: unknown) => void } = {}): Db {
  return postgres(url, {
    max: options.max ?? 10,
    transform: postgres.camel,
    onnotice: options.onnotice ?? (() => {}),
    connection: { application_name: 'hive-server' },
    types: {
      isoDate: {
        to: 1184,
        from: TIMESTAMP_OIDS,
        serialize: (value: unknown) => (value instanceof Date ? value.toISOString() : String(value)),
        parse: (value: string) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
          return pgTimestampToIso(value);
        },
      },
    },
  });
}

export function pgTimestampToIso(value: string): string {
  if (value === 'infinity' || value === '-infinity') return value;
  let v = value.replace(' ', 'T');
  const tz = /([+-]\d{2})(?::?(\d{2}))?(?::?(\d{2}))?$/.exec(v);
  if (tz && v.indexOf('T') < (tz.index ?? 0)) {
    v = `${v.slice(0, tz.index)}${tz[1]}:${tz[2] ?? '00'}`;
  } else if (!/[zZ]$/.test(v)) {
    v = `${v}Z`;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || 'postgres';
}

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(db)}`;
  return u.toString();
}
