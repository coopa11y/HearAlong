import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { CompanionInput } from "./companion-inputs.js";
import { changedAudio } from "./media-generation.js";

export function audioGeneration(input?: CompanionInput) {
  if (!input?.generation) return;
  return createHash("sha256")
    .update(JSON.stringify([input.generation, input.streamIndex]))
    .digest("hex");
}

/** Native media elements do not consistently send If-Range. App URLs pin the
 * selected stream explicitly; standalone clients can resume using the ETag. */
export function verifyAudioRequest(
  request: FastifyRequest,
  token: string | undefined,
  input: CompanionInput | undefined,
  file: boolean,
) {
  const current = audioGeneration(input);
  if (token !== undefined && token !== current) throw changedAudio();
  if (!file || !current) return;
  const etag = '"' + current + '"';
  const range = request.headers.range;
  const validator = request.headers["if-range"];
  if (range && validator && validator !== etag) throw changedAudio();
  if (range && !token && !validator && !/^bytes=0-/.test(range)) throw changedAudio();
  return etag;
}
