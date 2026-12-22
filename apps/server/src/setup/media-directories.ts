import type { MediaPathMapping } from "@hearalong/shared";
import { directory, outputGroup, validatePrimaryRoots } from "../path-overrides.js";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";

export async function readableDirectory(value: string): Promise<boolean> {
  try {
    const details = await stat(value);
    await access(value, constants.R_OK);
    return details.isDirectory();
  } catch {
    return false;
  }
}

function requiredDirectory(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  return directory(value);
}

export async function parsePrimaryRoots(
  value: unknown,
  savedMappings: MediaPathMapping[],
): Promise<MediaPathMapping[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128)
    throw new Error("Provide between 1 and 128 media path mappings.");
  const savedGroups = new Map(savedMappings.map(mapping => [mapping.embyPath, mapping.alignedAudioGroup]));
  const mappings: MediaPathMapping[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") throw new Error("A media path mapping is invalid.");
    const row = item as Record<string, unknown>;
    const embyPath = requiredDirectory(row.embyPath, "Media server path");
    const containerPath = requiredDirectory(row.containerPath, "HearAlong path");
    const alignedAudioGroup = outputGroup(
      row.alignedAudioGroup === undefined ? savedGroups.get(embyPath) : row.alignedAudioGroup,
    );
    const readable = await readableDirectory(containerPath);
    if (!readable) throw new Error(`HearAlong cannot read ${containerPath}. Check the container volume mapping.`);
    mappings.push({ embyPath, containerPath, ...(alignedAudioGroup ? { alignedAudioGroup } : {}), readable });
  }
  validatePrimaryRoots(mappings);
  return mappings;
}
