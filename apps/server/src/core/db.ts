import postgres from 'postgres';

/**
 * The shared postgres (porsager) client.
 *
 * - Column names are mapped snake_case → camelCase in results, and camelCase → snake_case in the
 *   `sql(obj)` / `sql(obj, 'col')` helpers (postgres.camel transform).
 * - timestamptz / timestamp / date are returned as ISO-8601 strings (matching `IsoDate` in
 *   @hive/contracts) instead of Date objects.
 * - jsonb is parsed to JS values; pass objects with `sql.json(value)` or `${value}::jsonb`.
 */
export type Db = postgres.Sql<{}>;
export type Tx = postgres.TransactionSql<{}>;
/** Something you can run queries with: the pool or a transaction. */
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
          // date-only columns stay as YYYY-MM-DD
          if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
          return pgTimestampToIso(value);
        },
      },
    },
  }) as unknown as Db;
}

/**
 * "2026-11-25 23:30:00.123+00" / "2026-11-25 23:30:00" → "2026-11-25T23:30:00.123Z".
 * timestamp without time zone is treated as UTC by convention. Infinity values pass through.
 */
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

/** Parse a database name out of a postgres URL. */
export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || 'postgres';
}

/** Same URL pointing at another database. */
export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(db)}`;
  return u.toString();
}
