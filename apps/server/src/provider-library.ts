import { libraryBudget, readLibraryPages } from "./library-pages.js";
import {
  embyConnection,
  providerFetch,
  providerItemsPath,
  providerRequest,
  readProviderBytes,
  verifyProviderIdentity,
  type EmbyConnection,
} from "./emby-connection.js";
import { WorkLimit } from "./work-limit.js";
import { plexLibraryItems } from "./plex.js";
import type { EmbyItem } from "./emby.js";

interface EmbyItemsPage {
  StartIndex?: number;
  Items?: EmbyItem[];
  TotalRecordCount?: number;
}

export interface EmbyImage {
  bytes: Buffer;
  contentType: string;
}

function checkLibraryIds(rows: EmbyItem[], seen: Set<string>) {
  for (const row of rows) {
    if (!row || typeof row.Id !== "string" || !/^[\w-]{1,128}$/.test(row.Id) || seen.has(row.Id)) {
      throw new Error("The media library changed while refreshing. Retry the refresh.");
    }
    seen.add(row.Id);
  }
}

export async function libraryItems(
  connection: EmbyConnection = embyConnection(),
  userId = connection.profileId,
): Promise<EmbyItem[]> {
  if (connection.serverId) await verifyProviderIdentity(connection);
  if (connection.provider === "plex") return plexLibraryItems(connection);
  const items: EmbyItem[] = [];
  const seen = new Set<string>();
  await readLibraryPages<EmbyItem>({
    budget: libraryBudget(),
    limit: 500,
    async read(start, limit, signal) {
      const query = new URLSearchParams({
        Recursive: "true",
        IncludeItemTypes: "Movie,Episode",
        Fields:
          connection.provider === "jellyfin"
            ? "Path,MediaSources,MediaStreams"
            : "Path,MediaSources,SeriesName,ParentIndexNumber,IndexNumber",
        EnableImages: "false",
        EnableUserData: "false",
        StartIndex: String(start),
        Limit: String(limit),
        SortBy: "SortName",
        SortOrder: "Ascending",
      });
      const page = await providerRequest<EmbyItemsPage>(connection, providerItemsPath(connection, userId, query), {
        signal,
      });
      return { rows: page?.Items, total: page?.TotalRecordCount, offset: page?.StartIndex };
    },
    accept(rows) {
      checkLibraryIds(rows, seen);
      items.push(...rows);
    },
  });
  return items;
}

const imageReads = new WorkLimit(4, 4);
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
export async function primaryImage(itemId: string, connection = embyConnection()): Promise<EmbyImage | null> {
  return imageReads.run("artwork", async () => {
    if (connection.serverId) await verifyProviderIdentity(connection);
    const query = new URLSearchParams({ maxWidth: "480", quality: "85" });
    const path =
      connection.provider === "plex"
        ? `/library/metadata/${encodeURIComponent(itemId)}/thumb`
        : `/Items/${encodeURIComponent(itemId)}/Images/Primary?${query}`;
    const response = await providerFetch(connection, path);
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!response.ok || !contentType || !imageTypes.has(contentType)) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    return { bytes: await readProviderBytes(response, 2 * 1024 * 1024), contentType };
  });
}
