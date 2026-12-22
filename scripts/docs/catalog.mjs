// Only repository-authored public documentation enters the shipped help site.
export const groups = [
  {
    id: "install",
    title: "Install & setup",
    entries: [
      [
        "getting-started",
        "docs/getting-started.md",
        "Getting started",
        "Install HearAlong, connect a media server, and join your first session.",
      ],
      [
        "docker-examples",
        "examples/docker/README.md",
        "Docker and Compose examples",
        "Use split libraries, pinned images, and private Arr networks.",
      ],
    ],
  },
  {
    id: "listening",
    title: "Listening & playback",
    entries: [
      [
        "using-hearalong",
        "docs/using-hearalong.md",
        "Using HearAlong",
        "Join playback, choose tracks, browse, and adjust your listening preferences.",
      ],
    ],
  },
  {
    id: "troubleshooting",
    title: "Troubleshooting & support",
    entries: [
      [
        "troubleshooting",
        "docs/troubleshooting.md",
        "Troubleshooting",
        "Find fixes for setup, playback, sync, and media handoff problems.",
      ],
      ["support", "SUPPORT.md", "Support and bug reports", "Find support and collect useful diagnostic details."],
      ["security", "SECURITY.md", "Security policy", "Report a security issue through the appropriate channel."],
    ],
  },
  {
    id: "administration",
    title: "Administration & integrations",
    entries: [
      [
        "administration",
        "docs/administration.md",
        "Administration",
        "Manage accounts, check server health, and back up or recover your installation.",
      ],
      [
        "plugins",
        "docs/plugins.md",
        "Optional plugins",
        "Install and enable the optional preparation and Arr services.",
      ],
      [
        "prepared-audio-storage",
        "docs/prepared-audio-storage.md",
        "Prepared audio storage",
        "Keep the default volume or move prepared tracks to another disk or share.",
      ],
      [
        "companion-preparation",
        "docs/companion-preparation.md",
        "Companion audio preparation",
        "Configure the worker, alignment confidence, and ending rules.",
      ],
      [
        "media-automation",
        "docs/media-automation.md",
        "Media preparation and automation",
        "Set up separate audio sources and understand preparation and review.",
      ],
      [
        "arr-integration",
        "docs/arr-integration.md",
        "Sonarr and Radarr integration",
        "Connect Arr instances and manage optional search and import handoffs.",
      ],
    ],
  },
  {
    id: "reference",
    title: "Reference",
    entries: [
      [
        "configuration",
        "docs/reference/configuration.md",
        "Configuration reference",
        "Look up environment variables, paths, and networking options.",
      ],
      [
        "architecture",
        "docs/reference/architecture.md",
        "Architecture",
        "Understand the services, trust boundaries, and media flow.",
      ],
      ["overview", "README.md", "Project overview", "Learn what HearAlong does and what is supported."],
      [
        "documentation-index",
        "docs/README.md",
        "Documentation index and terms",
        "Find the repository’s guide index and glossary.",
      ],
      ["attribution", "ATTRIBUTION.md", "Open-source references", "See licenses, notices, and upstream projects."],
    ],
  },
  {
    id: "development",
    title: "Development",
    entries: [
      [
        "local-development",
        "docs/development/local-development.md",
        "Local development",
        "Build and test HearAlong from source.",
      ],
      [
        "plugin-development",
        "docs/development/plugins.md",
        "Plugin development",
        "Develop and validate a compatible plugin.",
      ],
      [
        "testing-and-accessibility",
        "docs/development/testing-and-accessibility.md",
        "Testing and accessibility",
        "Run automated tests and verify screen-reader flows.",
      ],
      [
        "accessibility-test-matrix",
        "docs/ACCESSIBILITY_TEST_MATRIX.md",
        "Mobile screen-reader test matrix",
        "Review mobile accessibility and background-audio coverage.",
      ],
      [
        "release-process",
        "docs/development/releases.md",
        "Release process",
        "Build, verify, and publish release artifacts.",
      ],
      ["roadmap", "docs/roadmap.md", "Roadmap", "Review the project’s direction and release priorities."],
      ["contributing", "CONTRIBUTING.md", "Contributing", "Learn how to propose changes and run the checks."],
      ["code-of-conduct", "CODE_OF_CONDUCT.md", "Code of conduct", "Understand the project’s participation standards."],
    ],
  },
].map(({ id: category, title, entries }) => ({
  id: category,
  title,
  articles: entries.map(([id, source, name, description]) => ({
    id,
    source,
    name,
    description,
    category,
    group: title,
  })),
}));

export const articles = groups.flatMap(group => group.articles);
export const pageHref = id => `./${id}.html`;
export const categoryHref = id => `./index.html?category=${encodeURIComponent(id)}`;
