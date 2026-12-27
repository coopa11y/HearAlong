import { hearAlongFetch } from "./request.js";
import { matchesResponse } from "./responseContract.js";

interface ApiError {
  error?: string;
  code?: string;
  replacementConfirmation?: string;
}

export class SetupRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly replacementConfirmation?: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function requestError(response: Response) {
  const data = (await response.json().catch(() => null)) as ApiError | null;
  return new SetupRequestError(
    typeof data?.error === "string"
      ? data.error
      : `HearAlong returned HTTP ${response.status}. Check the server status.`,
    response.status,
    typeof data?.replacementConfirmation === "string" ? data.replacementConfirmation : undefined,
    typeof data?.code === "string" ? data.code : "http_error",
  );
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const writing = Boolean(init?.method && init.method !== "GET");
  // Large linked libraries can require a full 60-second provider enumeration plus identity checks.
  const libraryRead = !writing && url.split("?")[0] === "/api/library";
  const timeout = AbortSignal.timeout(writing ? 30_000 : libraryRead ? 90_000 : 15_000);
  const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
  try {
    const response = await hearAlongFetch(url, { ...init, headers, signal, cache: "no-store" });
    if (!response.ok) throw await requestError(response);
    if (response.status === 204 && matchesResponse(url, undefined)) return undefined as T;
    const value: unknown = await response.json();
    if (!matchesResponse(url, value)) throw new SyntaxError();
    return value as T;
  } catch (error) {
    if (error instanceof SetupRequestError || init?.signal?.aborted) throw error;
    if (writing)
      throw new SetupRequestError(
        "The server did not confirm the change. Check the current settings or activity before trying again.",
        0,
        undefined,
        "outcome_unknown",
      );
    if (error instanceof SyntaxError)
      throw new SetupRequestError(
        "Unexpected response from HearAlong. Reload the page to reconnect.",
        0,
        undefined,
        "invalid_response",
      );
    throw new SetupRequestError(
      timeout.aborted
        ? "HearAlong did not respond in time. Check the connection and try again."
        : "Cannot reach HearAlong. Check the server connection and try again.",
      0,
      undefined,
      timeout.aborted ? "timeout" : "unreachable",
    );
  }
}

export const body = (value: unknown): string => JSON.stringify(value);
