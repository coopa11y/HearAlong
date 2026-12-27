import { useId } from "react";
import type { ArrConnectionTestResult } from "@hearalong/shared";
import { arrConnectionTestLabels, arrRoleLabels } from "./arrConnectionLabels.js";
import { PendingButton } from "../components/PendingButton.js";

export function ArrConnectionCheck({
  testing,
  blocked,
  canTest,
  test,
  testError,
  testResult,
}: {
  testing: boolean;
  blocked: boolean;
  canTest: boolean;
  test: () => Promise<void>;
  testError: string;
  testResult: ArrConnectionTestResult | undefined;
}) {
  const testHelpId = useId();
  return (
    <div className="connection-check">
      <PendingButton
        className="setup-secondary"
        pending={testing}
        pendingLabel="Testing connections…"
        blocked={blocked || !canTest}
        aria-describedby={testHelpId}
        onClick={event => {
          if (!blocked && canTest && event.currentTarget.form?.reportValidity()) void test();
        }}
      >
        Test connection
      </PendingButton>
      <p className="field-hint" id={testHelpId}>
        {canTest
          ? "Check both instances without saving or starting searches."
          : "Update the Arr controller to enable connection testing."}
      </p>
      <div role="status" aria-atomic="true">
        {testing ? <p>Testing both connections…</p> : null}
        {testError ? <p>{testError}</p> : null}
        {testResult ? (
          <ul>
            {testResult.results.map(({ role, status }) => (
              <li key={role}>
                {arrRoleLabels[role]}: {arrConnectionTestLabels[status]}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
