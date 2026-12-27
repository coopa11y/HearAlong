import type { AudioPreparationStatus } from "@hearalong/shared";

export function PreparationHealth({ status }: { status: AudioPreparationStatus | null }) {
  return (
    <section className="preparation-status" aria-label="Preparation health">
      <h3>Preparation health</h3>
      {status === null ? (
        <p>Preparation status is currently unavailable.</p>
      ) : (
        <>
          <p>{status.message}</p>
          <dl>
            <div>
              <dt>Configured path pairs</dt>
              <dd>{status.configuredPairs}</dd>
            </div>
            <div>
              <dt>Ready companions</dt>
              <dd>{status.ready}</dd>
            </div>
            {status.queued !== undefined ? (
              <div>
                <dt>Queued retries</dt>
                <dd>{status.queued}</dd>
              </div>
            ) : null}
            <div>
              <dt>Last worker heartbeat</dt>
              <dd>{status.lastCycle ? new Date(status.lastCycle).toLocaleString() : "Not yet recorded"}</dd>
            </div>
          </dl>
        </>
      )}
    </section>
  );
}
