type Audience = "public" | "claim" | "account" | "profile-read" | "playback-read" | "password-reset";

declare module "fastify" {
  interface FastifyContextConfig {
    audience?: Audience;
    securityAction?: { action: string; scope?: "media-server" | "revision" | undefined };
  }
}

export const routeAudience = (audience: Audience) => ({ config: { audience } });
export const playbackRead = routeAudience("playback-read");
