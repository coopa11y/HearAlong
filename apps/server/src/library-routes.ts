import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ManagedAccount } from "@hearalong/shared";
import { hasProviderGrant, primaryImage } from "./emby.js";
import { embyConnection } from "./emby-connection.js";
import { DisabledProfileError } from "./linked-profile.js";
import { configuredPrimaryLanguage, type LibraryCatalog } from "./library.js";
import { canSeeLibraryArtwork, safeEmbyId, visibleEmbyLibrary, visiblePlexLibrary } from "./library-scope.js";
import {
  plexProfile,
  plexProfileCanSeeItem,
  plexProfileConnection,
  verifyPlexProfileConnection,
} from "./plex-profile.js";
import { browseAdmission, MediaBusyError, WorkLimit } from "./work-limit.js";
import { playbackPreferences } from "./setup/playback-preferences.js";
import type { SetupAuth } from "./setup/auth.js";
import { mediaServerKey } from "./media-server-scope.js";
import { routeAudience } from "./setup/route-audience.js";

type BrowseQuery = {
  primaryLanguage?: string;
  companion?: string;
  trackType?: string;
  mediaType?: string;
  search?: string;
  offset?: string;
  limit?: string;
};
const unavailable = { error: "HearAlong could not verify access to your media library. Try again shortly." };

export function registerLibraryRoutes(
  app: FastifyInstance,
  catalogs: LibraryCatalog | (() => LibraryCatalog),
  auth: SetupAuth,
): void {
  const getCatalog = typeof catalogs === "function" ? catalogs : () => catalogs;
  const artworkReads = new WorkLimit(4, 2);
  function stillAuthorized(request: FastifyRequest, account: ManagedAccount, source: string) {
    const current = auth.account(request);
    return (
      current?.id === account.id &&
      current.role === account.role &&
      current.embyUserId === account.embyUserId &&
      current.grantSource === account.grantSource &&
      embyConnection().source === source
    );
  }

  app.get<{ Querystring: BrowseQuery }>("/api/library", routeAudience("profile-read"), async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    try {
      return await browseAdmission.run(`${account.id}:${mediaServerKey() ?? "default"}`, async () => {
        const catalog = getCatalog();
        const connection = embyConnection();
        const profile = connection.provider === "plex" ? plexProfile(account) : undefined;
        const scope =
          account.role === "listener" && account.embyUserId && hasProviderGrant(account, connection)
            ? await (profile
                ? visiblePlexLibrary(connection, plexProfileConnection(connection, profile))
                : visibleEmbyLibrary(account.embyUserId))
            : undefined;
        if (account.role === "listener" && !scope)
          return reply.code(403).send({ error: "Browse requires a profile linked to this media server." });
        if (!stillAuthorized(request, account, connection.source) || reply.raw.destroyed)
          return reply.code(403).send(unavailable);
        const preferences = playbackPreferences(auth, account);
        const { primaryLanguage, companion, trackType, mediaType, search, offset, limit } = request.query;
        const language =
          (typeof primaryLanguage === "string" && primaryLanguage) || configuredPrimaryLanguage(preferences);
        const result = await catalog.queryPage(
          {
            primaryLanguage: language,
            ...(typeof companion === "string" ? { companion } : {}),
            ...(trackType === "description" || trackType === "standard" ? { trackType } : {}),
            ...(typeof mediaType === "string" ? { mediaType } : {}),
            ...(typeof search === "string" ? { search: search.slice(0, 256) } : {}),
            offset: Number(offset ?? 0),
            limit: Number(limit ?? 100),
          },
          connection.source,
          scope,
        );
        if (!stillAuthorized(request, account, connection.source) || reply.raw.destroyed)
          return reply.code(403).send(unavailable);
        if (!result) {
          if (!catalog.isScanning())
            return reply
              .code(503)
              .send({ error: "The library index is not ready. Ask an administrator to refresh it." });
          return {
            items: [],
            total: 0,
            mediaTypeCounts: { movies: 0, episodes: 0 },
            hasMore: false,
            contentTypes: [],
            primaryLanguage: language,
            primaryLanguages: [],
            companionLanguages: [],
            scanning: true,
            lastScanAt: null,
          };
        }
        return result;
      });
    } catch (error) {
      if (error instanceof DisabledProfileError) return reply.code(403).send({ error: error.message });
      if (error instanceof MediaBusyError) reply.header("Retry-After", "2");
      return reply.code(503).send(unavailable);
    }
  });

  app.get<{ Params: { itemId: string } }>(
    "/api/library/artwork/:itemId",
    routeAudience("profile-read"),
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const account = auth.account(request);
      const connection = embyConnection();
      const [provider, itemId, extra] = request.params.itemId.split(":");
      if (extra !== undefined || provider !== connection.provider) return reply.code(404).send();
      if (!account || !safeEmbyId(itemId)) return reply.code(404).send();
      try {
        return await artworkReads.run(account.id, async () => {
          let imageConnection = connection;
          if (account.role === "listener") {
            if (
              !account.embyUserId ||
              !hasProviderGrant(account, connection) ||
              !getCatalog().isFromSource(connection.source)
            )
              return reply.code(404).send();
            const profile = connection.provider === "plex" ? plexProfile(account) : undefined;
            if (profile) {
              imageConnection = plexProfileConnection(connection, profile);
              await verifyPlexProfileConnection(imageConnection);
              if (!(await plexProfileCanSeeItem(imageConnection, itemId))) return reply.code(404).send();
            } else if (!(await canSeeLibraryArtwork(connection, account.embyUserId, itemId)))
              return reply.code(404).send();
            if (!stillAuthorized(request, account, connection.source)) return reply.code(404).send();
          }
          const image = await primaryImage(itemId, imageConnection);
          // primaryImage validates and normalizes the upstream content type.
          if (!image || !stillAuthorized(request, account, connection.source)) return reply.code(404).send();
          return reply.type(image.contentType).send(image.bytes);
        });
      } catch {
        return reply.code(404).send();
      }
    },
  );

  app.get("/api/library/scan-status", async (request, reply) => {
    if (auth.account(request)?.role !== "admin")
      return reply.code(403).send({ error: "Administrator access is required." });
    return getCatalog().scanStatus();
  });

  app.post("/api/library/refresh", async (request, reply) => {
    if (auth.account(request)?.role !== "admin")
      return reply.code(403).send({ error: "Administrator access is required." });
    const catalog = getCatalog();
    if (catalog.isScanning())
      return reply.code(409).send({ error: "A library refresh is already running for this media server." });
    void catalog.refresh(true).catch(() => request.log.error("Could not refresh the selected media library."));
    return reply.code(202).send({ status: "scanning" });
  });
}
