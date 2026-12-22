import { useEffect, useRef, useState } from "react";
import type { CompanionSearchPhase, CompanionSearchStatus, InventoryFinding } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { CompanionSearchDialog } from "./CompanionSearchDialog.js";

const states: Record<string, string> = {
  "title-not-added": "Not added to the companion library",
  "episode-not-listed": "Episode not listed",
  "not-monitored": "Not monitored in the companion library",
  "invalid-path": "On hold. Check both title folders against the verified library roots in Arr.",
  unknown: "On hold. Check this title’s file status in both Arr apps, then refresh findings after the next scan.",
  missing: "Monitored but missing a companion file",
};
const phases: Record<CompanionSearchPhase, string> = {
  "no-match": "No match. Scheduled searches respect cooldown and attempt limits.",
  unsent: "Not sent. Check monitoring and the companion profile, then confirm a new search if still needed.",
  queued: "Queued for the controller",
  dispatching: "Checking and sending the request",
  "waiting-import": "Waiting for Arr to import a companion",
  "delivery-unknown":
    "Delivery unconfirmed. Check Activity and History in the companion app. HearAlong watches for an import without resending.",
  preparing: "Imported; verifying and preparing the audio",
  ready: "Companion audio verified at the last check.",
  "previously-ready":
    "Prepared previously, not verified now. Check the file and connection in the companion app, then refresh findings. The earlier request prevents a duplicate search.",
  review:
    "Needs review. Check Activity and History in the companion app. HearAlong rechecks for prepared audio without sending another search.",
};

function isHeld(phase?: CompanionSearchPhase) {
  return phase === "previously-ready" || phase === "review" || phase === "delivery-unknown";
}

const reasons: Record<NonNullable<CompanionSearchStatus["reason"]>, string> = {
  disabled: "Manual searches are off. Ask the host operator to enable companion searches and requests from HearAlong.",
  plugin: "Check the Arr plugin in Admin settings, then refresh findings.",
  storage: "The search database is missing. Check that the Arr controller and HearAlong share the request storage.",
  offline: "The Arr controller has stopped reporting. Check that it is running. Status updates automatically.",
  busy: "Another search is being sent. Search buttons become available when it finishes.",
  imports:
    "Four recent searches are waiting for import. Check the Activity queue in companion Radarr or Sonarr. Status updates automatically.",
  unavailable:
    "Could not read search status. Check the Arr controller connection. HearAlong will check again automatically.",
};

export function CompanionSearchPanel({
  findings,
  available,
  blocked,
}: {
  findings: InventoryFinding[];
  available: boolean;
  blocked?: boolean;
}) {
  const [status, setStatus] = useState<CompanionSearchStatus & { visible: string }>();
  const [selected, setSelected] = useState<InventoryFinding>();
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  const missing = new Set(findings.filter(row => row.state === "missing").map(row => row.identity));
  const visible = [...missing].join(",");
  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      const requestedAt = revision.current;
      try {
        const next = await searchApi.companionSearchStatus(visible);
        if (active && revision.current === requestedAt) setStatus({ ...next, visible });
      } catch {
        if (active && revision.current === requestedAt)
          setStatus(current => ({
            enabled: false,
            accepting: false,
            reason: "unavailable",
            visible,
            requests: current?.requests ?? [],
          }));
      } finally {
        refreshing = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [visible]);
  function queued(identity: string) {
    revision.current++;
    setStatus(
      current =>
        current && {
          ...current,
          accepting: false,
          reason: "busy",
          requests: [{ identity, phase: "queued" }, ...current.requests.filter(row => row.identity !== identity)],
        },
    );
    setSelected(undefined);
    setNotice(`Search requested for ${identity}. Follow its progress in Search requests.`);
  }
  const requests = status?.requests.map(row =>
    row.phase === "ready" && (!status.enabled || missing.has(row.identity))
      ? { ...row, phase: "previously-ready" as const }
      : row,
  );
  const requested = new Map(requests?.filter(row => row.phase !== "unsent").map(row => [row.identity, row.phase]));
  function canRequest(finding: InventoryFinding) {
    return (
      available &&
      !blocked &&
      finding.state === "missing" &&
      Boolean(status?.enabled && status.accepting && status.visible === visible) &&
      !requested.has(finding.identity)
    );
  }
  return (
    <>
      <p role="status">{notice}</p>
      {status && !status.accepting ? (
        <p id="search-capacity">
          {reasons[status.reason ?? (status.enabled ? "busy" : "unavailable")]}
          {!status.enabled ? " Inventory remains read-only." : ""}
        </p>
      ) : null}
      {findings.length ? (
        <ul>
          {findings.map(finding => {
            const { identity, state, label } = finding;
            const eligible = canRequest(finding);
            const previous = requested.get(identity);
            const held = isHeld(previous);
            const holdId = held ? `search-hold-${identity}` : `search-state-${identity}`;
            return (
              <li key={identity}>
                <strong>{label ?? identity}</strong>
                {label ? ` (${identity})` : ""}: {states[state] ?? state}
                {state === "missing" && (status?.enabled || requested.has(identity)) ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="setup-secondary"
                      aria-label={`Search for companion audio for ${label ?? identity}`}
                      aria-disabled={!eligible || undefined}
                      aria-describedby={previous ? holdId : status && !status.accepting ? "search-capacity" : undefined}
                      onClick={event => {
                        if (eligible) {
                          event.currentTarget.focus();
                          setSelected(finding);
                        }
                      }}
                    >
                      Search for companion audio
                    </button>
                    {held ? <p id={holdId}>{phases[previous]}</p> : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>
          {available ? "No gaps were reported for this view." : "Waiting for the Arr controller to inventory media."}
        </p>
      )}
      {requests?.length ? (
        <section aria-label="Search requests">
          <h3>Search requests</h3>
          <ul>
            {requests.map(({ identity, phase }) => (
              <li key={identity} id={`search-state-${identity}`}>
                {identity}:{" "}
                {isHeld(phase) && missing.has(identity) ? "On hold. See the inventory finding above." : phases[phase]}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {findings.length && !available ? (
        <p>Inventory is unavailable. Refresh findings before requesting a search.</p>
      ) : null}
      {selected ? (
        <CompanionSearchDialog
          finding={selected}
          eligible={findings.some(finding => finding.identity === selected.identity && canRequest(finding))}
          onClose={() => setSelected(undefined)}
          onQueued={queued}
        />
      ) : null}
    </>
  );
}
