# Security policy

## Supported versions

Security fixes target the latest stable release. Use the current release and follow any version-specific instructions in its release notes.

## Report a vulnerability

Do not open a public issue for a suspected vulnerability or include secrets, private media paths, or exploit details in public discussions.

Use GitHub's [**Report a vulnerability** form](https://github.com/coopa11y/HearAlong/security/advisories/new) to submit a private report. The same link is available on the repository's Security tab. Include:

- affected version or commit
- impact and required access
- concise reproduction steps
- relevant sanitized logs or requests
- any suggested mitigation

If private vulnerability reporting is unavailable, open a public issue containing no sensitive details and ask the maintainer for a private reporting channel.

The maintainer will acknowledge a complete report as soon as practical, validate it, and use a private security advisory to coordinate the fix and credit the reporter unless anonymity is requested. Please allow time for a release before public disclosure.

## Deployment responsibilities

HearAlong is intended for a trusted household network. Operators should:

- use a dedicated API key for the connected Emby or Jellyfin server
- require authenticated HTTPS for remote access
- keep configuration and backups private
- mount primary media read-only
- leave Arr integration disabled unless needed; pin separate Arr instances and read-only media roots when opting into missing-companion searches
- keep Arr, worker, and diagnostics endpoints off the public internet
- update to reviewed tagged releases

Never expose the example HTTP port directly to the internet. Tailscale Funnel and anonymous reverse-proxy routes are not recommended.
