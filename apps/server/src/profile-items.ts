import { mediaProviderName } from "@hearalong/shared";
import {
  providerItemsPath,
  providerRequest,
  ProviderHttpError,
  ProviderResponseTooLarge,
  type EmbyConnection,
} from "./emby-connection.js";

const preferredLimit = 5000;
const legacyLimit = 1000;
const minimumLimit = 125;
const maximumItems = 250_000;
const hintLifetime = 10 * 60_000;
const hints = new Map<string, { limit: number; expires: number }>();

type ItemList = { Items?: Array<{ Id?: string }>; TotalRecordCount?: number };
export const safeEmbyId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,128}$/.test(id);

export function scopedGet<T>(connection: EmbyConnection, pathname: string, budget: AbortSignal): Promise<T> {
  return providerRequest<T>(connection, pathname, { signal: AbortSignal.any([budget, AbortSignal.timeout(10_000)]) });
}

function startingLimit(source: string): number {
  const hint = hints.get(source);
  return hint && hint.expires > Date.now() ? hint.limit : preferredLimit;
}

function saveLimit(source: string, limit: number) {
  // This stores transport capacity, not the result of any authorization check.
  hints.delete(source);
  hints.set(source, { limit, expires: Date.now() + hintLifetime });
  if (hints.size > 16) hints.delete(hints.keys().next().value!);
}

function smallerLimit(limit: number, error: unknown): number | undefined {
  if (limit > minimumLimit && error instanceof ProviderResponseTooLarge)
    return Math.max(minimumLimit, Math.floor(limit / 2));
  if (limit > legacyLimit && error instanceof ProviderHttpError && [400, 413, 422].includes(error.status))
    return legacyLimit;
}

async function profilePage(
  connection: EmbyConnection,
  userId: string,
  start: number,
  limit: number,
  budget: AbortSignal,
) {
  const query = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Movie,Episode",
    GroupItemsIntoCollections: "false",
    EnableImages: "false",
    EnableUserData: "false",
    SortBy: "SortName",
    SortOrder: "Ascending",
    StartIndex: String(start),
    Limit: String(limit),
  });
  return scopedGet<ItemList | null>(connection, providerItemsPath(connection, userId, query), budget);
}

export async function visibleProfileItemIds(connection: EmbyConnection, userId: string, budget: AbortSignal) {
  const ids = new Set<string>();
  let offset = 0,
    limit = startingLimit(connection.source),
    pageCount = 0;
  let expectedTotal: number | undefined;
  const provider = mediaProviderName(connection.provider);
  while (offset <= maximumItems) {
    budget.throwIfAborted();
    let page: ItemList | null;
    try {
      page = await profilePage(connection, userId, offset, limit, budget);
    } catch (error) {
      budget.throwIfAborted();
      const lower = smallerLimit(limit, error);
      if (!lower) throw error;
      limit = lower;
      saveLimit(connection.source, limit);
      continue; // Retry this offset; no data has been accepted from the failed response.
    }
    if (!Array.isArray(page?.Items) || page.Items.length > limit)
      throw new Error(`${provider} returned an invalid profile item list.`);
    const total = page.TotalRecordCount;
    const end = offset + page.Items.length;
    if (
      end > maximumItems ||
      (pageCount > 0 && total !== expectedTotal) ||
      (total !== undefined && (!Number.isSafeInteger(total) || total > maximumItems || total < end))
    ) {
      throw new Error(`${provider} returned an invalid item count.`);
    }
    pageCount++;
    expectedTotal = total;
    for (const item of page.Items) {
      if (!safeEmbyId(item?.Id) || ids.has(connection.provider + ":" + item.Id))
        throw new Error("The profile item list changed while loading.");
      ids.add(connection.provider + ":" + item.Id);
    }
    if (total !== undefined ? total === end : page.Items.length === 0) return { ids, pageCount };
    if (end === offset) throw new Error(`${provider} returned an incomplete profile item list.`);
    if (total !== undefined && page.Items.length < limit) {
      // The provider may enforce a smaller maximum of its own. Advance by the rows actually returned.
      limit = page.Items.length;
      if (limit >= minimumLimit) saveLimit(connection.source, limit);
    }
    offset = end;
  }
  throw new Error(`The ${provider} profile exceeds the supported catalog size.`);
}
