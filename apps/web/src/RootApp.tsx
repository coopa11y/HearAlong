import { useEffect } from "react";
import { OwnerLogin } from "./setup/OwnerLogin.js";
import { ListenerSetupPending } from "./setup/ListenerSetupPending.js";
import { AUTH_REQUIRED_EVENT } from "./api/request.js";
import { mediaServerPageUrl, selectedMediaServer } from "./api/mediaServerUrl.js";
import { useSetupStatus } from "./setup/useSetupStatus.js";
import { CompletePasswordReset } from "./account/CompletePasswordReset.js";
import { Workspace } from "./Workspace.js";

export function RootApp() {
  const { status, setStatus, updateAccount, error, refreshStatus } = useSetupStatus();
  useEffect(() => {
    const requireAuthentication = () => {
      setStatus(null);
      void refreshStatus();
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
  }, [refreshStatus, setStatus]);

  async function signedOut() {
    setStatus(null);
    await refreshStatus();
  }
  if (
    status?.mode === "setup" &&
    status.account?.role === "listener" &&
    !status.locked &&
    !status.passwordResetRequired
  ) {
    return <ListenerSetupPending status={status} error={error} onRefresh={refreshStatus} onSignedOut={signedOut} />;
  }
  if (error)
    return (
      <main className="startup-state">
        <h1>HearAlong</h1>
        <div role="alert">{error}</div>
        <button type="button" onClick={() => void refreshStatus()}>
          Retry connection
        </button>
        {selectedMediaServer() !== "default" ? (
          <a href={mediaServerPageUrl("default")}>Open the default media server</a>
        ) : null}
      </main>
    );
  if (!status)
    return (
      <main className="startup-state">
        <h1>HearAlong</h1>
        <p role="status">Loading configuration…</p>
      </main>
    );
  if (status.passwordResetRequired) return <CompletePasswordReset onFinished={signedOut} />;
  if (status.locked && status.ownerPasswordConfigured)
    return <OwnerLogin status={status} standalone onAuthenticated={setStatus} />;
  return (
    <Workspace
      status={status}
      updateAccount={updateAccount}
      onStatus={next => {
        setStatus(next);
        if (status.mode === "setup" && next.mode === "ready" && !next.account) void refreshStatus();
      }}
      onSignedOut={signedOut}
    />
  );
}
