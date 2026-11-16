// The one place that talks to the Shopify Admin GraphQL API.
//
// Resource modules (purchase-orders.ts, shipments.ts, inventory.ts) call `runQuery` and
// `fetchAll`; nothing else should call `admin.graphql` directly. That gives every query the same
// behaviour: throttling is retried, failures become typed errors, and a connection is either
// read to the end or fails loudly. Nothing is ever silently truncated.

/** Structural type of `admin.graphql`, so this module needs no Shopify import and tests can fake it. */
export type AdminGraphql = (
  query: string,
  options?: { variables?: Record<string, unknown> },
) => Promise<Response>;

/** Base class: catch this to handle any Shopify API failure. */
export class ShopifyApiError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ShopifyApiError";
  }
}

/** Shopify kept throttling the query after every retry. */
export class ShopifyThrottledError extends ShopifyApiError {
  attempts: number;

  constructor(attempts: number) {
    super(`Shopify throttled the request ${attempts} times in a row`);
    this.name = "ShopifyThrottledError";
    this.attempts = attempts;
  }
}

/** The app lacks a scope or permission the query needs. */
export class ShopifyAccessError extends ShopifyApiError {
  constructor(message: string) {
    super(message);
    this.name = "ShopifyAccessError";
  }
}

/** Shopify answered with GraphQL errors (bad query, unknown field, invalid id, ...). */
export class ShopifyGraphqlError extends ShopifyApiError {
  codes: string[];

  constructor(messages: string[], codes: string[]) {
    super(messages.join("; ") || "GraphQL request failed");
    this.name = "ShopifyGraphqlError";
    this.codes = codes;
  }
}

/** The response was not what the query promises: no data, a missing cursor, a malformed value. */
export class ShopifyResponseError extends ShopifyApiError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ShopifyResponseError";
  }
}

/** A connection is larger than this app is prepared to read. */
export class ShopifyLimitError extends ShopifyApiError {
  constructor(message: string) {
    super(message);
    this.name = "ShopifyLimitError";
  }
}

export interface RunOptions {
  /** Total tries when throttled, including the first. Default 4. */
  maxAttempts?: number;
  /** Replaced in tests so they don't wait. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 4;
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface GraphqlErrorInfo {
  message: string;
  code: string;
}

/**
 * Reads GraphQL errors from either shape Shopify's client produces: the raw response body
 * (`{ errors: [...] }`) or the body attached to the error it throws
 * (`{ errors: { graphQLErrors: [...] } }`).
 */
function graphqlErrors(body: unknown): GraphqlErrorInfo[] {
  if (!isRecord(body)) return [];
  const raw = Array.isArray(body.errors)
    ? body.errors
    : isRecord(body.errors) && Array.isArray(body.errors.graphQLErrors)
      ? body.errors.graphQLErrors
      : [];
  return raw.filter(isRecord).map((error) => ({
    message:
      typeof error.message === "string" ? error.message : "Unknown error",
    code:
      isRecord(error.extensions) && typeof error.extensions.code === "string"
        ? error.extensions.code
        : "",
  }));
}

/**
 * How long to wait before retrying a throttled query: the time Shopify's leaky bucket needs to
 * refill enough for this query, from the cost data in the response, within fixed bounds.
 */
export function retryDelayMs(body: unknown): number {
  const cost =
    isRecord(body) &&
    isRecord(body.extensions) &&
    isRecord(body.extensions.cost)
      ? body.extensions.cost
      : null;
  const status =
    cost && isRecord(cost.throttleStatus) ? cost.throttleStatus : null;
  const requested = cost?.requestedQueryCost;
  const available = status?.currentlyAvailable;
  const restoreRate = status?.restoreRate;
  if (
    typeof requested !== "number" ||
    typeof available !== "number" ||
    typeof restoreRate !== "number" ||
    restoreRate <= 0
  ) {
    return 2_000;
  }
  const needed = Math.ceil(((requested - available) / restoreRate) * 1_000);
  return Math.min(Math.max(needed, MIN_RETRY_MS), MAX_RETRY_MS);
}

/**
 * Runs one query and returns its `data`. Retries while Shopify throttles it; turns every other
 * failure into a ShopifyApiError subclass. `TData` is the query's generated result type.
 */
export async function runQuery<TData>(
  graphql: AdminGraphql,
  query: string,
  variables: Record<string, unknown> = {},
  options: RunOptions = {},
): Promise<TData> {
  const maxAttempts = Math.max(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1);
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; ; attempt += 1) {
    let body: unknown;
    try {
      const response = await graphql(query, { variables });
      body = await response.json();
    } catch (error) {
      // Shopify's client throws a Response to restart authentication. That is control flow for
      // the route, not an API failure, so it passes through untouched.
      if (error instanceof Response) throw error;
      body = isRecord(error) ? error.body : undefined;
      if (graphqlErrors(body).length === 0) {
        throw new ShopifyResponseError("The request to Shopify failed", {
          cause: error,
        });
      }
    }

    const errors = graphqlErrors(body);
    if (errors.some((error) => error.code === "THROTTLED")) {
      if (attempt >= maxAttempts) throw new ShopifyThrottledError(attempt);
      await sleep(retryDelayMs(body));
      continue;
    }
    const denied = errors.find((error) => error.code === "ACCESS_DENIED");
    if (denied) throw new ShopifyAccessError(denied.message);
    if (errors.length > 0) {
      throw new ShopifyGraphqlError(
        errors.map((error) => error.message),
        errors.map((error) => error.code).filter((code) => code !== ""),
      );
    }
    if (!isRecord(body) || !isRecord(body.data)) {
      throw new ShopifyResponseError("Shopify returned no data");
    }
    return body.data as TData;
  }
}

export interface Connection<TNode> {
  nodes: TNode[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}

/**
 * The cursor to continue a connection whose first page came from another query. A page that
 * says there is more but gives no cursor is an error: starting over would duplicate rows.
 */
export function nextCursor(
  what: string,
  pageInfo: { hasNextPage: boolean; endCursor?: string | null },
): string {
  if (!pageInfo.endCursor) {
    throw new ShopifyResponseError(`${what}: next page has no cursor`);
  }
  return pageInfo.endCursor;
}

export interface FetchAllOptions {
  /** Start after this cursor (when the first page was already read by another query). */
  after?: string | null;
  /** Safety cap. Exceeding it throws a ShopifyLimitError instead of looping forever. */
  maxPages?: number;
}

const DEFAULT_MAX_PAGES = 100;

/**
 * Reads a connection to its end. `fetchPage` runs the query for one cursor and returns the
 * connection, or null/undefined if the parent object does not exist.
 */
export async function fetchAll<TNode>(
  what: string,
  fetchPage: (
    after: string | null,
  ) => Promise<Connection<TNode> | null | undefined>,
  options: FetchAllOptions = {},
): Promise<TNode[]> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const nodes: TNode[] = [];
  let after = options.after ?? null;

  for (let page = 1; ; page += 1) {
    if (page > maxPages) {
      throw new ShopifyLimitError(`${what}: more than ${maxPages} pages`);
    }
    const connection = await fetchPage(after);
    if (!connection) {
      throw new ShopifyResponseError(`${what}: not found`);
    }
    nodes.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) return nodes;
    if (!connection.pageInfo.endCursor) {
      throw new ShopifyResponseError(`${what}: next page has no cursor`);
    }
    after = connection.pageInfo.endCursor;
  }
}

/** Money as Shopify sends it: a decimal string and a currency. Never converted to a float. */
export interface Money {
  amount: string;
  currencyCode: string;
}

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** Validates a MoneyV2 value from a response. */
export function toMoney(value: unknown, what: string): Money | null {
  if (value === null || value === undefined) return null;
  if (
    !isRecord(value) ||
    typeof value.currencyCode !== "string" ||
    !DECIMAL.test(String(value.amount))
  ) {
    throw new ShopifyResponseError(`${what}: malformed money value`);
  }
  return { amount: String(value.amount), currencyCode: value.currencyCode };
}

/**
 * A variant title as the app uses it. A product without options has one variant, which Shopify
 * names "Default Title"; the admin never shows that name, so it becomes null here, as does a
 * blank title. Every module that reads a variant title maps it through this function.
 *
 * A real variant that a merchant named exactly "Default Title" is treated the same way. That
 * is accepted: telling the two apart needs an extra field on every query.
 */
export function toVariantTitle(
  value: string | null | undefined,
): string | null {
  const title = value?.trim() ?? "";
  return title === "" || title === "Default Title" ? null : title;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
