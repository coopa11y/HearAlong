export function createCatalogFixture({ ownerMode, setupStatus, json, trackRequests }) {
  const tracks = {
    english: [{ index: 1, label: "English 5.1", language: "en", languageLabel: "English", audioDescription: false }],
    ad: [
      {
        index: 2,
        label: "English Audio Description",
        language: "en",
        languageLabel: "English",
        audioDescription: true,
      },
      ...(ownerMode
        ? [{ index: 4, label: "Fixture commentary", language: "en", languageLabel: "English", audioDescription: false }]
        : []),
    ],
    spanish: [{ index: 3, label: "Spanish", language: "es", languageLabel: "Spanish", audioDescription: false }],
  };

  const items = [
    movie("prairie-signal", "Prairie Signal", tracks.ad, "ready"),
    movie("quiet-harbor", "Quiet Harbor", [], "missing"),
    {
      ...movie("northern-line", "Northern Line", tracks.spanish, "ready"),
      primaryTracks: [...tracks.english, ...tracks.spanish],
    },
    movie("open-sky", "Open Sky", tracks.ad, "ready"),
    episode({
      id: "cedar-valley-1",
      title: "A New Trail",
      seriesName: "Cedar Valley",
      seasonNumber: 1,
      episodeNumber: 1,
      companionTracks: tracks.ad,
    }),
    episode({
      id: "cedar-valley-2",
      title: "Crossing Paths",
      seriesName: "Cedar Valley",
      seasonNumber: 1,
      episodeNumber: 2,
      companionTracks: tracks.ad,
    }),
    episode({
      id: "cedar-valley-3",
      title: "The Long Way Home",
      seriesName: "Cedar Valley",
      seasonNumber: 2,
      episodeNumber: 1,
      companionTracks: [],
    }),
    episode({
      id: "second-wind-1",
      title: "First Light",
      seriesName: "Second Wind",
      seasonNumber: 1,
      episodeNumber: 1,
      companionTracks: tracks.spanish,
    }),
  ];

  function movie(id, title, companionTracks, companionStatus) {
    return {
      id: `emby:${id}`,
      provider: "emby",
      mediaType: "movie",
      title,
      seriesName: null,
      seasonNumber: null,
      episodeNumber: null,
      primaryTracks: tracks.english,
      companionTracks,
      companionStatus,
    };
  }

  function episode({ id, title, seriesName, seasonNumber, episodeNumber, companionTracks }) {
    return {
      id: `emby:${id}`,
      provider: "emby",
      mediaType: "episode",
      title,
      seriesId: seriesName,
      seriesName,
      seasonNumber,
      episodeNumber,
      primaryTracks: tracks.english,
      companionTracks,
      companionStatus: companionTracks.length ? "ready" : "missing",
    };
  }

  let libraryRequests = 0;
  let failSearchOnce = process.env.HEARALONG_FIXTURE_FAIL_SEARCH_ONCE;

  function handle(response, url) {
    if (trackRequests && url.pathname === "/api/fixture/library") return json(response, { libraryRequests });
    if (url.pathname === "/api/library") {
      libraryRequests++;
      if (failSearchOnce && url.searchParams.get("search") === failSearchOnce) {
        failSearchOnce = undefined;
        return json(response, { error: "Library search is temporarily unavailable." }, 503);
      }
      return json(response, library(url, items, setupStatus.draft.playback.primaryLanguage));
    }
    if (url.pathname.startsWith("/api/library/artwork/"))
      return artwork(response, decodeURIComponent(url.pathname.slice("/api/library/artwork/".length)));
    return false;
  }

  return { tracks, handle };
}

function library(url, items, defaultLanguage) {
  const requestedLanguage = url.searchParams.get("primaryLanguage") ?? defaultLanguage;
  const primaryLanguage = { eng: "en", spa: "es" }[requestedLanguage] ?? requestedLanguage;
  const mediaType = url.searchParams.get("mediaType") ?? "all";
  const companion = url.searchParams.get("companion") ?? "any";
  const trackType = url.searchParams.get("trackType");
  const search = (url.searchParams.get("search") ?? "").toLocaleLowerCase();
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const limit = Math.max(
    1,
    Math.min(
      250,
      Number(process.env.HEARALONG_FIXTURE_LIBRARY_PAGE_SIZE ?? url.searchParams.get("limit") ?? 100) || 100,
    ),
  );
  const filtered = items.filter(item => {
    if (primaryLanguage !== "*" && !item.primaryTracks.some(track => track.language === primaryLanguage)) return false;
    if (mediaType === "movie" && item.mediaType !== "movie") return false;
    if (mediaType === "series" && item.mediaType !== "episode") return false;
    if (companion === "missing" && item.companionStatus !== "missing") return false;
    if (
      companion !== "missing" &&
      (trackType || companion !== "any") &&
      !item.companionTracks.some(
        track =>
          (companion === "any" || track.language === companion) &&
          (!trackType || track.audioDescription === (trackType === "description")),
      )
    )
      return false;
    return !search || `${item.title} ${item.seriesName ?? ""}`.toLocaleLowerCase().includes(search);
  });
  return {
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
    mediaTypeCounts: {
      movies: filtered.filter(item => item.mediaType === "movie").length,
      episodes: filtered.filter(item => item.mediaType === "episode").length,
    },
    hasMore: offset + limit < filtered.length,
    primaryLanguage,
    contentTypes: [
      { value: "movie", label: "Movies" },
      { value: "series", label: "TV shows" },
    ],
    primaryLanguages: [
      { value: "en", label: "English" },
      { value: "es", label: "Spanish" },
    ],
    companionLanguages: [
      { value: "en", label: "English" },
      { value: "es", label: "Spanish" },
    ],
    scanning: false,
    lastScanAt: "2026-11-23T18:00:00.000Z",
  };
}

function artwork(response, seed) {
  const hue = [...seed].reduce((value, character) => value + character.charCodeAt(0), 0) % 360;
  const letter = seed
    .replace(/^emby:/, "")
    .slice(0, 1)
    .toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 55% 35%)"/><stop offset="1" stop-color="hsl(${(hue + 65) % 360} 45% 12%)"/></linearGradient></defs><rect width="480" height="300" fill="url(#g)"/><circle cx="390" cy="55" r="130" fill="white" opacity=".08"/><path d="M0 260L190 90l95 90 70-70 125 125v65H0z" fill="white" opacity=".12"/><text x="32" y="250" fill="white" opacity=".82" font-family="system-ui,sans-serif" font-size="112" font-weight="800">${letter}</text></svg>`;
  response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" });
  response.end(svg);
}
