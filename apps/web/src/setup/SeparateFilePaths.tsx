import { useId, type Dispatch, type SetStateAction } from "react";
import type { SetupDraft } from "@hearalong/shared";
import { usePathFocus } from "./usePathFocus.js";

type PathPair = { id: number; normalPath: string; companionPath: string };

export function SeparateFilePaths({
  pathMappings,
  setPathMappings,
  primaryFolders,
  override,
  focus,
  nextId,
  onEdit,
}: {
  pathMappings: PathPair[];
  setPathMappings: Dispatch<SetStateAction<PathPair[]>>;
  primaryFolders: string[];
  override: SetupDraft["companionAudio"]["pathMappingsOverride"];
  focus: ReturnType<typeof usePathFocus>;
  nextId: () => number;
  onEdit: () => void;
}) {
  const labels = useId();
  return (
    <fieldset className="path-mappings" disabled={Boolean(override)}>
      <legend>Folders for separate files</legend>
      <p id={`${labels}-separate-path-help`}>
        Use folders inside HearAlong, not paths from Sonarr or Radarr. HearAlong looks for the matching relative file
        under the companion folder. Choose a primary folder from the selected media server or enter a more specific
        folder. The most specific match wins.
      </p>
      <datalist id={`${labels}-primary-folders`}>
        {primaryFolders.map(folder => (
          <option key={folder} value={folder} />
        ))}
      </datalist>
      {pathMappings.map((mapping, index) => (
        <fieldset key={mapping.id}>
          <legend>Path pair {index + 1}</legend>
          <label className="setup-field">
            <span>Primary library folder inside HearAlong</span>
            <input
              ref={index === pathMappings.length - 1 ? focus.last : undefined}
              value={mapping.normalPath}
              list={`${labels}-primary-folders`}
              aria-describedby={`${labels}-separate-path-help`}
              onChange={event =>
                setPathMappings(current =>
                  current.map((item, position) =>
                    position === index ? { ...item, normalPath: event.target.value } : item,
                  ),
                )
              }
              required
            />
          </label>
          <label className="setup-field">
            <span>Matching companion folder inside HearAlong</span>
            <input
              value={mapping.companionPath}
              aria-describedby={`${labels}-separate-path-help`}
              onChange={event =>
                setPathMappings(current =>
                  current.map((item, position) =>
                    position === index ? { ...item, companionPath: event.target.value } : item,
                  ),
                )
              }
              required
            />
          </label>
          {!override && pathMappings.length > 1 ? (
            <button
              className="setup-text-button"
              type="button"
              onClick={() => {
                focus.add.current?.focus();
                onEdit();
                setPathMappings(current => current.filter(item => item.id !== mapping.id));
              }}
            >
              Remove path pair {index + 1}
            </button>
          ) : null}
        </fieldset>
      ))}
      {!override ? (
        <button
          ref={focus.add}
          className="setup-secondary"
          type="button"
          onClick={() => {
            onEdit();
            focus.focusNew();
            const id = nextId();
            setPathMappings(current => [...current, { id, normalPath: "", companionPath: "" }]);
          }}
        >
          Add another path pair
        </button>
      ) : null}
    </fieldset>
  );
}
