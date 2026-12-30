import { z } from 'zod';
import { errorMessage } from '@hive/contracts';
import type { LinearIssueSnapshot, LinearPage, LinearProject, LinearState } from './types.ts';
import { isUuid, parseTeams } from './settings.ts';

export const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';

export type LinearErrorCode = 'unauthorized' | 'ratelimited' | 'not_found' | 'bad_request' | 'network' | 'graphql';

export class LinearError extends Error {
  override name = 'LinearError';
  readonly code: LinearErrorCode;
  readonly status: number | null;
  constructor(code: LinearErrorCode, message: string, status: number | null = null) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const ISSUE_FIELDS = `
  id identifier title description priority url createdAt updatedAt archivedAt dueDate
  state { id name type color position }
  team { id key name }
  project { id name }
  labels(first: 50) { nodes { id name } }
  assignee { id name email }
`;

const nullish = <S extends z.ZodType>(schema: S) => schema.nullish().catch(null);

const stateSchema = z.looseObject({ id: z.string(), name: z.string(), type: z.string(), color: nullish(z.string()), position: nullish(z.number()) });
const teamSchema = z.looseObject({ id: z.string(), key: z.string(), name: z.string() });
const namedSchema = z.looseObject({ id: z.string(), name: z.string() });

const rawIssueSchema = z.looseObject({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: nullish(z.string()),
  priority: nullish(z.number()),
  url: z.string(),
  createdAt: nullish(z.string()),
  updatedAt: nullish(z.string()),
  archivedAt: nullish(z.string()),
  dueDate: nullish(z.string()),
  state: nullish(stateSchema),
  team: nullish(teamSchema),
  project: nullish(namedSchema),
  labels: nullish(z.looseObject({ nodes: z.array(z.unknown()) })),
  assignee: nullish(z.looseObject({ id: z.string(), name: z.string(), email: nullish(z.string()) })),
});
type RawIssue = z.output<typeof rawIssueSchema>;

const commentNodeSchema = z.looseObject({ id: z.string(), body: z.string(), createdAt: z.string(), user: nullish(z.looseObject({ name: z.string() })) });
type LinearComment = { id: string; body: string; createdAt: string; user: { name: string } | null };

const nodes = z.looseObject({ nodes: z.array(z.unknown()) });
const graphqlErrorSchema = z.looseObject({ message: z.string(), extensions: z.looseObject({ code: z.string().optional(), type: z.string().optional() }).optional() });
const graphqlBodySchema = z.looseObject({ data: z.unknown().optional(), errors: z.array(graphqlErrorSchema).optional() });

const projectSchema = z.looseObject({ id: z.string(), name: z.string(), status: nullish(z.looseObject({ type: z.string() })) });
const projectPageSchema = z.looseObject({ projects: nodes.extend({ pageInfo: z.looseObject({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }) }) });
const MAX_PROJECT_PAGES = 10;

function validItems<S extends z.ZodType>(schema: S, items: readonly unknown[]): z.output<S>[] {
  return items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function normalizeIssue(raw: RawIssue): LinearIssueSnapshot {
  return {
    id: raw.id,
    identifier: raw.identifier,
    title: raw.title,
    description: raw.description ?? '',
    priority: typeof raw.priority === 'number' ? raw.priority : 0,
    url: raw.url,
    createdAt: raw.createdAt ?? null,
    updatedAt: raw.updatedAt ?? null,
    archivedAt: raw.archivedAt ?? null,
    dueDate: raw.dueDate ?? null,
    state: raw.state ?? null,
    team: raw.team ?? null,
    project: raw.project ?? null,
    labels: validItems(namedSchema, raw.labels?.nodes ?? []).map((l) => l.name),
    assignee: raw.assignee ? { id: raw.assignee.id, name: raw.assignee.name, email: raw.assignee.email ?? null } : null,
  };
}

export class LinearClient {
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #endpoint: string;

  constructor(apiKey: string, fetchImpl: typeof fetch, endpoint = LINEAR_GRAPHQL_URL) {
    this.#apiKey = apiKey.trim();
    this.#fetch = fetchImpl;
    this.#endpoint = endpoint;
  }

  authorizationHeader(): string {
    return this.#apiKey.startsWith('lin_oauth') ? `Bearer ${this.#apiKey}` : this.#apiKey;
  }

  async request<S extends z.ZodType>(schema: S, query: string, variables: Record<string, unknown> = {}, signal?: AbortSignal): Promise<z.output<S>> {
    let res: Response;
    try {
      res = await this.#fetch(this.#endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: this.authorizationHeader() },
        body: JSON.stringify({ query, variables }),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw new LinearError('network', `No connection to Linear: ${errorMessage(err)}`);
    }
    const text = await res.text();
    const body = graphqlBodySchema.safeParse(text ? parseJson(text) : undefined);
    const json = body.success ? body.data : undefined;
    const firstError = json?.errors?.[0];
    const errCode = (firstError?.extensions?.code ?? firstError?.extensions?.type ?? '').toUpperCase();
    if (res.status === 401 || res.status === 403 || errCode === 'AUTHENTICATION_ERROR' || errCode === 'FORBIDDEN') {
      throw new LinearError('unauthorized', 'Linear rejected the API key (check the app settings)', res.status);
    }
    if (res.status === 429 || errCode === 'RATELIMITED') {
      throw new LinearError('ratelimited', 'Linear request limit exceeded, try again later', res.status);
    }
    if (firstError) {
      const notFound = /not found|entity not found|could not find/i.test(firstError.message);
      throw new LinearError(notFound ? 'not_found' : 'graphql', `Linear: ${firstError.message}`, res.status);
    }
    if (!res.ok) throw new LinearError(res.status >= 500 ? 'network' : 'bad_request', `Linear: HTTP ${res.status}`, res.status);
    if (!json || json.data === undefined) throw new LinearError('graphql', 'Linear: empty response');
    const data = schema.safeParse(json.data);
    if (!data.success) throw new LinearError('graphql', 'Linear: the answer has an unexpected format');
    return data.data;
  }

  async viewer(): Promise<{ id: string; name: string; email: string; organization: { name: string } }> {
    const data = await this.request(
      z.looseObject({ viewer: z.looseObject({ id: z.string(), name: z.string(), email: z.string(), organization: z.looseObject({ name: z.string() }) }) }),
      `query HiveViewer { viewer { id name email organization { name } } }`,
    );
    return data.viewer;
  }

  async teams(): Promise<{ id: string; key: string; name: string }[]> {
    const data = await this.request(z.looseObject({ teams: nodes }), `query HiveTeams { teams(first: 100) { nodes { id key name } } }`);
    return validItems(teamSchema, data.teams.nodes);
  }

  async listProjects(team: string): Promise<LinearProject[]> {
    const { ids, keys } = parseTeams(team);
    const teams: Record<string, unknown>[] = [];
    if (ids.length) teams.push({ id: { in: ids } });
    if (keys.length) teams.push({ key: { in: keys } });
    const filter = teams.length ? { accessibleTeams: { some: { or: teams } } } : {};
    const found: LinearProject[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
      const data: z.output<typeof projectPageSchema> = await this.request(
        projectPageSchema,
        `query HiveProjects($filter: ProjectFilter, $after: String) {
          projects(filter: $filter, first: 100, after: $after) { nodes { id name status { type } } pageInfo { hasNextPage endCursor } }
        }`,
        { filter, after },
      );
      found.push(...validItems(projectSchema, data.projects.nodes).map((p) => ({ id: p.id, name: p.name, status: p.status?.type ?? null })));
      const { hasNextPage, endCursor } = data.projects.pageInfo;
      if (!hasNextPage || !endCursor) break;
      after = endCursor;
    }
    return found;
  }

  async listIssues(team: string, opts: { updatedSince?: string | null; after?: string | null; first?: number } = {}): Promise<LinearPage> {
    const { ids, keys } = parseTeams(team);
    const teamFilters: Record<string, unknown>[] = [];
    if (ids.length) teamFilters.push({ team: { id: { in: ids } } });
    if (keys.length) teamFilters.push({ team: { key: { in: keys } } });
    const filter: Record<string, unknown> = {};
    if (teamFilters.length === 1) Object.assign(filter, teamFilters[0]);
    else if (teamFilters.length > 1) filter['or'] = teamFilters;
    if (opts.updatedSince) filter['updatedAt'] = { gt: opts.updatedSince };
    const data = await this.request(
      z.looseObject({ issues: nodes.extend({ pageInfo: z.looseObject({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }) }) }),
      `query HiveIssues($filter: IssueFilter, $first: Int!, $after: String) {
        issues(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
          nodes { ${ISSUE_FIELDS} }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { filter, first: Math.min(Math.max(opts.first ?? 50, 1), 100), after: opts.after ?? null },
    );
    const issues = validItems(rawIssueSchema, data.issues.nodes).map(normalizeIssue);
    return { issues, hasNextPage: data.issues.pageInfo.hasNextPage, endCursor: data.issues.pageInfo.endCursor };
  }

  async getIssue(idOrIdentifier: string): Promise<LinearIssueSnapshot | null> {
    try {
      const data = await this.request(z.looseObject({ issue: rawIssueSchema.nullable() }), `query HiveIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`, {
        id: idOrIdentifier,
      });
      return data.issue ? normalizeIssue(data.issue) : null;
    } catch (err) {
      if (err instanceof LinearError && err.code === 'not_found') return null;
      throw err;
    }
  }

  async issueComments(issueId: string, first = 20): Promise<LinearComment[]> {
    const data = await this.request(
      z.looseObject({ issue: z.looseObject({ comments: nodes }).nullable() }),
      `query HiveIssueComments($id: String!, $first: Int!) { issue(id: $id) { comments(first: $first) { nodes { id body createdAt user { name } } } } }`,
      { id: issueId, first },
    );
    return validItems(commentNodeSchema, data.issue?.comments.nodes ?? []).map((c) => ({ id: c.id, body: c.body, createdAt: c.createdAt, user: c.user ?? null }));
  }

  async searchIssues(team: string, query: string, first = 10): Promise<LinearIssueSnapshot[]> {
    const { ids, keys } = parseTeams(team);
    const filter: Record<string, unknown> = {
      or: [{ title: { containsIgnoreCase: query } }, { description: { containsIgnoreCase: query } }],
    };
    const teamFilters: Record<string, unknown>[] = [];
    if (ids.length) teamFilters.push({ team: { id: { in: ids } } });
    if (keys.length) teamFilters.push({ team: { key: { in: keys } } });
    const where = teamFilters.length ? { and: [filter, teamFilters.length === 1 ? teamFilters[0] : { or: teamFilters }] } : filter;
    const data = await this.request(
      z.looseObject({ issues: nodes }),
      `query HiveSearch($filter: IssueFilter, $first: Int!) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }`,
      { filter: where, first: Math.min(Math.max(first, 1), 50) },
    );
    return validItems(rawIssueSchema, data.issues.nodes).map(normalizeIssue);
  }

  async teamStates(teamIdOrKey: string): Promise<LinearState[]> {
    if (isUuid(teamIdOrKey)) {
      const data = await this.request(
        z.looseObject({ team: z.looseObject({ states: nodes }).nullable() }),
        `query HiveTeamStates($id: String!) { team(id: $id) { states(first: 100) { nodes { id name type color position } } } }`,
        { id: teamIdOrKey },
      );
      return validItems(stateSchema, data.team?.states.nodes ?? []);
    }
    const data = await this.request(
      z.looseObject({ workflowStates: nodes }),
      `query HiveStatesByKey($key: String!) { workflowStates(first: 100, filter: { team: { key: { eq: $key } } }) { nodes { id name type color position } } }`,
      { key: teamIdOrKey.toUpperCase() },
    );
    return validItems(stateSchema, data.workflowStates.nodes);
  }

  async resolveTeamId(teamIdOrKey: string): Promise<string | null> {
    if (isUuid(teamIdOrKey)) return teamIdOrKey;
    const teams = await this.teams();
    return teams.find((t) => t.key.toUpperCase() === teamIdOrKey.toUpperCase())?.id ?? null;
  }

  async updateIssue(id: string, input: Record<string, unknown>): Promise<LinearIssueSnapshot> {
    const data = await this.request(
      z.looseObject({ issueUpdate: z.looseObject({ success: z.boolean(), issue: rawIssueSchema.nullable() }) }),
      `mutation HiveIssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
      { id, input },
    );
    if (!data.issueUpdate.success || !data.issueUpdate.issue) throw new LinearError('graphql', 'Linear: could not update the issue');
    return normalizeIssue(data.issueUpdate.issue);
  }

  async createIssue(input: Record<string, unknown>): Promise<LinearIssueSnapshot> {
    const data = await this.request(
      z.looseObject({ issueCreate: z.looseObject({ success: z.boolean(), issue: rawIssueSchema.nullable() }) }),
      `mutation HiveIssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
      { input },
    );
    if (!data.issueCreate.success || !data.issueCreate.issue) throw new LinearError('graphql', 'Linear: could not create the issue');
    return normalizeIssue(data.issueCreate.issue);
  }

  async createComment(issueId: string, body: string, id?: string): Promise<{ id: string; url: string | null }> {
    const data = await this.request(
      z.looseObject({ commentCreate: z.looseObject({ success: z.boolean(), comment: z.looseObject({ id: z.string(), url: nullish(z.string()) }).nullable() }) }),
      `mutation HiveCommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }`,
      { input: { issueId, body, ...(id ? { id } : {}) } },
    );
    if (!data.commentCreate.success || !data.commentCreate.comment) throw new LinearError('graphql', 'Linear: could not add the comment');
    return { id: data.commentCreate.comment.id, url: data.commentCreate.comment.url ?? null };
  }

  async getComment(id: string): Promise<{ id: string; url: string | null; issueIdentifier: string | null } | null> {
    try {
      const data = await this.request(
        z.looseObject({ comment: z.looseObject({ id: z.string(), url: nullish(z.string()), issue: nullish(z.looseObject({ identifier: z.string() })) }).nullable() }),
        `query HiveComment($id: String!) { comment(id: $id) { id url issue { identifier } } }`,
        { id },
      );
      return data.comment ? { id: data.comment.id, url: data.comment.url ?? null, issueIdentifier: data.comment.issue?.identifier ?? null } : null;
    } catch (err) {
      if (err instanceof LinearError && err.code === 'not_found') return null;
      throw err;
    }
  }

  async findUserByEmail(email: string): Promise<{ id: string; name: string } | null> {
    const data = await this.request(
      z.looseObject({ users: nodes }),
      `query HiveUserByEmail($email: String!) { users(filter: { email: { eqIgnoreCase: $email } }, first: 1) { nodes { id name } } }`,
      { email },
    );
    return validItems(namedSchema, data.users.nodes)[0] ?? null;
  }

  async teamLabels(teamId: string): Promise<{ id: string; name: string }[]> {
    const data = await this.request(
      z.looseObject({ issueLabels: nodes }),
      `query HiveLabels($teamId: ID) { issueLabels(first: 250, filter: { or: [{ team: { id: { eq: $teamId } } }, { team: { null: true } }] }) { nodes { id name } } }`,
      { teamId },
    );
    return validItems(namedSchema, data.issueLabels.nodes);
  }
}
