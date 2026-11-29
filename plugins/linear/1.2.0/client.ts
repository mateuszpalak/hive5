import type { LinearIssueSnapshot, LinearPage, LinearState } from './types.ts';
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

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  priority?: number | null;
  url: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  archivedAt?: string | null;
  dueDate?: string | null;
  state?: LinearState | null;
  team?: { id: string; key: string; name: string } | null;
  project?: { id: string; name: string } | null;
  labels?: { nodes: { id: string; name: string }[] } | null;
  assignee?: { id: string; name: string; email?: string | null } | null;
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
    labels: (raw.labels?.nodes ?? []).map((l) => l.name),
    assignee: raw.assignee ? { id: raw.assignee.id, name: raw.assignee.name, email: raw.assignee.email ?? null } : null,
  };
}

/** Minimal Linear GraphQL client on top of an injected fetch. */
export class LinearClient {
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #endpoint: string;

  constructor(apiKey: string, fetchImpl: typeof fetch, endpoint = LINEAR_GRAPHQL_URL) {
    this.#apiKey = apiKey.trim();
    this.#fetch = fetchImpl;
    this.#endpoint = endpoint;
  }

  /** Personal API keys go raw in Authorization; OAuth access tokens use Bearer. */
  authorizationHeader(): string {
    return this.#apiKey.startsWith('lin_oauth') ? `Bearer ${this.#apiKey}` : this.#apiKey;
  }

  async request<T>(query: string, variables: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await this.#fetch(this.#endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: this.authorizationHeader() },
        body: JSON.stringify({ query, variables }),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw new LinearError('network', `Brak połączenia z Linear: ${(err as Error).message}`);
    }
    const text = await res.text();
    let json: { data?: T; errors?: { message: string; extensions?: { code?: string; type?: string } }[] } | undefined;
    try {
      json = text ? (JSON.parse(text) as typeof json) : undefined;
    } catch {
      json = undefined;
    }
    const firstError = json?.errors?.[0];
    const errCode = (firstError?.extensions?.code ?? firstError?.extensions?.type ?? '').toUpperCase();
    if (res.status === 401 || res.status === 403 || errCode === 'AUTHENTICATION_ERROR' || errCode === 'FORBIDDEN') {
      throw new LinearError('unauthorized', 'Linear odrzucił klucz API (sprawdź ustawienia aplikacji)', res.status);
    }
    if (res.status === 429 || errCode === 'RATELIMITED') {
      throw new LinearError('ratelimited', 'Przekroczono limit zapytań Linear — spróbuj później', res.status);
    }
    if (firstError) {
      const notFound = /not found|entity not found|could not find/i.test(firstError.message);
      throw new LinearError(notFound ? 'not_found' : 'graphql', `Linear: ${firstError.message}`, res.status);
    }
    if (!res.ok) throw new LinearError(res.status >= 500 ? 'network' : 'bad_request', `Linear: HTTP ${res.status}`, res.status);
    if (!json || json.data === undefined) throw new LinearError('graphql', 'Linear: pusta odpowiedź');
    return json.data;
  }

  async viewer(): Promise<{ id: string; name: string; email: string; organization: { name: string } }> {
    const data = await this.request<{ viewer: { id: string; name: string; email: string; organization: { name: string } } }>(
      `query HiveViewer { viewer { id name email organization { name } } }`,
    );
    return data.viewer;
  }

  async teams(): Promise<{ id: string; key: string; name: string }[]> {
    const data = await this.request<{ teams: { nodes: { id: string; key: string; name: string }[] } }>(
      `query HiveTeams { teams(first: 100) { nodes { id key name } } }`,
    );
    return data.teams.nodes;
  }

  /** Issues of the configured team(s), updated after `updatedSince`, oldest update first. */
  async listIssues(team: string, opts: { updatedSince?: string | null; after?: string | null; first?: number } = {}): Promise<LinearPage> {
    const { ids, keys } = parseTeams(team);
    const teamFilters: Record<string, unknown>[] = [];
    if (ids.length) teamFilters.push({ team: { id: { in: ids } } });
    if (keys.length) teamFilters.push({ team: { key: { in: keys } } });
    const filter: Record<string, unknown> = {};
    if (teamFilters.length === 1) Object.assign(filter, teamFilters[0]);
    else if (teamFilters.length > 1) filter['or'] = teamFilters;
    if (opts.updatedSince) filter['updatedAt'] = { gt: opts.updatedSince };
    const data = await this.request<{ issues: { nodes: RawIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
      `query HiveIssues($filter: IssueFilter, $first: Int!, $after: String) {
        issues(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
          nodes { ${ISSUE_FIELDS} }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { filter, first: Math.min(Math.max(opts.first ?? 50, 1), 100), after: opts.after ?? null },
    );
    // Linear orders by updatedAt (newest first): callers page through every result before they
    // advance their "updated since" watermark.
    const issues = data.issues.nodes.map(normalizeIssue);
    return { issues, hasNextPage: data.issues.pageInfo.hasNextPage, endCursor: data.issues.pageInfo.endCursor };
  }

  /** Issue by id or identifier ("ENG-123"); null when it does not exist. */
  async getIssue(idOrIdentifier: string): Promise<LinearIssueSnapshot | null> {
    try {
      const data = await this.request<{ issue: RawIssue | null }>(`query HiveIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`, {
        id: idOrIdentifier,
      });
      return data.issue ? normalizeIssue(data.issue) : null;
    } catch (err) {
      if (err instanceof LinearError && err.code === 'not_found') return null;
      throw err;
    }
  }

  async issueComments(issueId: string, first = 20): Promise<{ id: string; body: string; createdAt: string; user: { name: string } | null }[]> {
    const data = await this.request<{ issue: { comments: { nodes: { id: string; body: string; createdAt: string; user: { name: string } | null }[] } } | null }>(
      `query HiveIssueComments($id: String!, $first: Int!) { issue(id: $id) { comments(first: $first) { nodes { id body createdAt user { name } } } } }`,
      { id: issueId, first },
    );
    return data.issue?.comments.nodes ?? [];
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
    const data = await this.request<{ issues: { nodes: RawIssue[] } }>(
      `query HiveSearch($filter: IssueFilter, $first: Int!) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }`,
      { filter: where, first: Math.min(Math.max(first, 1), 50) },
    );
    return data.issues.nodes.map(normalizeIssue);
  }

  async teamStates(teamIdOrKey: string): Promise<LinearState[]> {
    if (isUuid(teamIdOrKey)) {
      const data = await this.request<{ team: { states: { nodes: LinearState[] } } | null }>(
        `query HiveTeamStates($id: String!) { team(id: $id) { states(first: 100) { nodes { id name type color position } } } }`,
        { id: teamIdOrKey },
      );
      return data.team?.states.nodes ?? [];
    }
    const data = await this.request<{ workflowStates: { nodes: LinearState[] } }>(
      `query HiveStatesByKey($key: String!) { workflowStates(first: 100, filter: { team: { key: { eq: $key } } }) { nodes { id name type color position } } }`,
      { key: teamIdOrKey.toUpperCase() },
    );
    return data.workflowStates.nodes;
  }

  async resolveTeamId(teamIdOrKey: string): Promise<string | null> {
    if (isUuid(teamIdOrKey)) return teamIdOrKey;
    const teams = await this.teams();
    return teams.find((t) => t.key.toUpperCase() === teamIdOrKey.toUpperCase())?.id ?? null;
  }

  async updateIssue(id: string, input: Record<string, unknown>): Promise<LinearIssueSnapshot> {
    const data = await this.request<{ issueUpdate: { success: boolean; issue: RawIssue | null } }>(
      `mutation HiveIssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
      { id, input },
    );
    if (!data.issueUpdate.success || !data.issueUpdate.issue) throw new LinearError('graphql', 'Linear: nie udało się zaktualizować zgłoszenia');
    return normalizeIssue(data.issueUpdate.issue);
  }

  async createIssue(input: Record<string, unknown>): Promise<LinearIssueSnapshot> {
    const data = await this.request<{ issueCreate: { success: boolean; issue: RawIssue | null } }>(
      `mutation HiveIssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
      { input },
    );
    if (!data.issueCreate.success || !data.issueCreate.issue) throw new LinearError('graphql', 'Linear: nie udało się utworzyć zgłoszenia');
    return normalizeIssue(data.issueCreate.issue);
  }

  /** `id` (UUID) makes the call idempotent: Linear refuses a second comment with the same id. */
  async createComment(issueId: string, body: string, id?: string): Promise<{ id: string; url: string | null }> {
    const data = await this.request<{ commentCreate: { success: boolean; comment: { id: string; url?: string | null } | null } }>(
      `mutation HiveCommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }`,
      { input: { issueId, body, ...(id ? { id } : {}) } },
    );
    if (!data.commentCreate.success || !data.commentCreate.comment) throw new LinearError('graphql', 'Linear: nie udało się dodać komentarza');
    return { id: data.commentCreate.comment.id, url: data.commentCreate.comment.url ?? null };
  }

  /** Comment by id; null when it does not exist. */
  async getComment(id: string): Promise<{ id: string; url: string | null; issueIdentifier: string | null } | null> {
    try {
      const data = await this.request<{ comment: { id: string; url?: string | null; issue?: { identifier: string } | null } | null }>(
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
    const data = await this.request<{ users: { nodes: { id: string; name: string }[] } }>(
      `query HiveUserByEmail($email: String!) { users(filter: { email: { eqIgnoreCase: $email } }, first: 1) { nodes { id name } } }`,
      { email },
    );
    return data.users.nodes[0] ?? null;
  }

  async teamLabels(teamId: string): Promise<{ id: string; name: string }[]> {
    const data = await this.request<{ issueLabels: { nodes: { id: string; name: string }[] } }>(
      `query HiveLabels($teamId: ID) { issueLabels(first: 250, filter: { or: [{ team: { id: { eq: $teamId } } }, { team: { null: true } }] }) { nodes { id name } } }`,
      { teamId },
    );
    return data.issueLabels.nodes;
  }
}
