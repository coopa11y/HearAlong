import type { AudioStreamOption, CompanionStatus } from "@hearalong/shared";

export interface CompanionInput {
  path: string;
  streamIndex: number;
  generation?: string;
}
export interface ResolvedAudio {
  available: boolean;
  reason: string | null;
  path: string | null;
  streamIndex: number | null;
  streamTitle: string | null;
  streams: AudioStreamOption[];
  inputs?: ReadonlyMap<number, CompanionInput>;
  outcome?: CompanionStatus;
}

interface TrackGroup {
  generation?: string;
  kind: "prepared" | "embedded" | "separate";
  path: string;
  preferred: number;
  title: string;
  streams: AudioStreamOption[];
}

const groups = {
  prepared: [0, "Prepared"],
  embedded: [100_000, "In media file"],
  separate: [200_000, "Separate file"],
} as const;

export function combineCompanionInputs(
  candidates: TrackGroup[],
  failure: string,
  outcome: Exclude<CompanionStatus, "ready"> = "missing",
): ResolvedAudio {
  const inputs = new Map<number, CompanionInput>();
  const streams: AudioStreamOption[] = [];
  let selected: { index: number; group: TrackGroup } | undefined;
  for (const group of candidates) {
    const [offset, label] = groups[group.kind];
    for (const option of group.streams) {
      if (!Number.isInteger(option.index) || option.index < 0 || option.index >= 100_000) continue;
      const index = offset + option.index;
      if (inputs.has(index)) continue;
      inputs.set(index, {
        path: group.path,
        streamIndex: option.index,
        ...(group.generation ? { generation: group.generation } : {}),
      });
      streams.push({ ...option, index, label: candidates.length === 1 ? option.label : `${option.label} (${label})` });
      if (!selected && group.preferred === option.index) selected = { index, group };
    }
  }
  return selected
    ? {
        available: true,
        outcome: "ready",
        reason: null,
        path: selected.group.path,
        streamIndex: selected.index,
        streamTitle: selected.group.title,
        streams,
        inputs,
      }
    : { available: false, outcome, reason: failure, path: null, streamIndex: null, streamTitle: null, streams: [] };
}

export function companionInput(source: ResolvedAudio, requested?: number): CompanionInput | undefined {
  const index = requested ?? source.streamIndex;
  if (!source.available || !source.path || index == null) return;
  if (source.inputs) return source.inputs.get(index);
  if (requested === undefined || source.streams.some(stream => stream.index === index)) {
    return { path: source.path, streamIndex: index };
  }
}
