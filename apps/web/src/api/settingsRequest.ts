import { hearAlongFetch } from "./request.js";

interface ApiError {
  error?: string;
  replacementConfirmation?: string;
}

export class SetupRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly replacementConfirmation?: string,
  ) {
    super(message);
  }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await hearAlongFetch(url, {
    ...init,
    headers,
    cache: "no-store",
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new SetupRequestError(
      body?.error ?? "HearAlong could not complete this request.",
      response.status,
      body?.replacementConfirmation,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const body = (value: unknown): string => JSON.stringify(value);
