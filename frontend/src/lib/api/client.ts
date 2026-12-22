import { API_BASE_URL } from "./config";

/**
 * An RFC 7807 problem from the API, or a transport failure (status 0).
 * Extension members (conflicting_seat_ids, hold_id, retry_after...) are kept
 * as-is in `extensions`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly requestId: string | undefined;
  readonly extensions: Record<string, unknown>;

  constructor(init: {
    status: number;
    code: string;
    title: string;
    detail?: string;
    requestId?: string;
    extensions?: Record<string, unknown>;
  }) {
    super(init.detail ?? init.title);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.requestId = init.requestId;
    this.extensions = init.extensions ?? {};
  }

  /**
   * Worth retrying while a free-tier backend wakes up: the request never got
   * an answer, or the platform's proxy answered for a sleeping instance.
   */
  get isTransient(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

const PROBLEM_FIELDS = new Set(["type", "title", "status", "detail", "code", "request_id", "instance"]);

/** Read an error response (a problem document, or anything else) as an ApiError. */
export async function toApiError(response: Response): Promise<ApiError> {
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // A proxy error page or an empty body: fall back to the status line.
  }
  const extensions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!PROBLEM_FIELDS.has(key)) extensions[key] = value;
  }
  return new ApiError({
    status: response.status,
    code: typeof body.code === "string" ? body.code : `http_${response.status}`,
    title: typeof body.title === "string" ? body.title : response.statusText || "Request failed",
    detail: typeof body.detail === "string" ? body.detail : undefined,
    requestId: typeof body.request_id === "string" ? body.request_id : (response.headers.get("x-request-id") ?? undefined),
    extensions,
  });
}

export type ApiRequest = {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  accessToken?: string;
  idempotencyKey?: string;
};

/*
 * Only Authorization, Content-Type and Idempotency-Key are sent: the API's
 * CORS allowlist accepts exactly those, so any other custom header would
 * fail the preflight.
 */
export async function apiFetch<T>(path: string, request: ApiRequest = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (request.body !== undefined) headers["Content-Type"] = "application/json";
  if (request.accessToken) headers.Authorization = `Bearer ${request.accessToken}`;
  if (request.idempotencyKey) headers["Idempotency-Key"] = request.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: request.method ?? "GET",
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: request.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError({ status: 0, code: "network_error", title: "The API could not be reached." });
  }
  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
