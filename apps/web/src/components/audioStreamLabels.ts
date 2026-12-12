import type { AudioStreamOption } from "@hearalong/shared";

export function audioStreamLabel(stream: AudioStreamOption): string {
  if (stream.audioDescription && !/audio description|\bAD\b/i.test(stream.label)) {
    return `${stream.label} — Audio Description`;
  }
  return stream.label;
}
