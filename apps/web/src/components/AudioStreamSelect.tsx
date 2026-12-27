import { useEffect, useId, useRef, useState } from "react";
import type { AudioStreamOption } from "@hearalong/shared";
import { audioStreamLabel } from "./audioStreamLabels.js";

// Native selects only paint one line. Give sighted users a wrapping copy
// when the selection won't fit; assistive tech already has the full value.
export function SelectionDetail({ text }: { text: string }) {
  const measure = useRef<HTMLSpanElement>(null);
  const [wraps, setWraps] = useState(false);
  useEffect(() => {
    const label = measure.current;
    if (!label || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setWraps(label.offsetHeight > parseFloat(getComputedStyle(label).lineHeight) + 1);
    });
    observer.observe(label);
    return () => observer.disconnect();
  }, []);
  return (
    <span className="audio-choice" data-wraps={wraps} aria-hidden="true">
      <span ref={measure}>{text}</span>
    </span>
  );
}

export function AudioStreamSelect({
  label,
  value,
  streams,
  locked,
  onChange,
}: {
  label: string;
  value: number | null;
  streams: AudioStreamOption[];
  locked: boolean;
  onChange: (streamIndex: number) => void;
}) {
  const reported = streams.find(stream => stream.index === value);
  const hint = useId();
  const hasLocalOnly = streams.some(stream => stream.remoteSelectable === false);
  const description = [locked && "pending-audio-action", hasLocalOnly && hint].filter(Boolean).join(" ");
  const optionText = (stream: AudioStreamOption) =>
    audioStreamLabel(stream) + (stream.remoteSelectable === false ? " · On player only" : "");
  return (
    <>
      <label className="field">
        <span>{label}</span>
        <select
          value={reported ? (value ?? "") : ""}
          disabled={streams.length === 0}
          aria-disabled={locked || undefined}
          aria-describedby={description || undefined}
          onChange={event => {
            const selected = streams.find(stream => String(stream.index) === event.target.value);
            if (!locked && selected && selected.remoteSelectable !== false) onChange(selected.index);
          }}
        >
          {streams.length === 0 ? <option value="">Unavailable</option> : null}
          {streams.length > 0 && !reported ? (
            <option value="" disabled>
              Current track not reported
            </option>
          ) : null}
          {streams.map(stream => (
            <option
              key={stream.index}
              disabled={stream.remoteSelectable === false || (locked && stream.index !== value)}
              value={stream.index}
            >
              {optionText(stream)}
            </option>
          ))}
        </select>
        {reported ? <SelectionDetail text={optionText(reported)} /> : null}
      </label>
      {hasLocalOnly ? (
        <p id={hint}>Choose tracks marked “On player only” on the TV or its remote. Headphone audio is independent.</p>
      ) : null}
    </>
  );
}
