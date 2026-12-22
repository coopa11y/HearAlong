import type { ReactNode, RefObject } from "react";
import type { ArrConnectionEdits, ArrConnectionSettings } from "@hearalong/shared";
import { ArrConnectionForm } from "./ArrConnectionForm.js";
import { arrRoleLabels, manageArrLabel, type ArrIntegration } from "./arrConnectionLabels.js";
import { RemoveConnection } from "./RemoveConnection.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";

export function AddArrConnectionDialog({
  available,
  opener,
  onClose,
  onChoose,
}: {
  available: ArrIntegration[];
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onChoose: (integration: ArrIntegration) => void;
}) {
  return (
    <SettingsDialog
      title="Add Arr integration"
      closeLabel="Cancel"
      onClose={onClose}
      returnFocusRef={opener}
      focusFallback="#section-arr-integration .settings-disclosure-trigger"
    >
      <p>Choose the app you want to connect.</p>
      <div className="connection-actions">
        {available.map(integration => (
          <button
            key={integration.kind}
            type="button"
            className="setup-secondary"
            onClick={() => onChoose(integration)}
          >
            {manageArrLabel(integration, "Add")}
          </button>
        ))}
      </div>
    </SettingsDialog>
  );
}

export function ManageArrConnectionDialog({
  integration,
  adding,
  settings,
  busy,
  opener,
  onClose,
  onSave,
  onReset,
  onRemove,
  children,
}: {
  integration: ArrIntegration;
  adding: boolean;
  settings: ArrConnectionSettings;
  busy: boolean;
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSave: (values: ArrConnectionEdits, resetInventory: boolean) => Promise<boolean>;
  onReset: () => void;
  onRemove?: (() => Promise<boolean>) | undefined;
  children: ReactNode;
}) {
  const fallback = `#section-arr-integration [data-arr-kind="${integration.kind}"], #section-arr-integration [data-add-arr]`;
  const { connections, editable, canTest } = settings;
  return (
    <SettingsDialog
      title={manageArrLabel(integration, adding ? "Add" : "Manage")}
      onClose={onClose}
      returnFocusRef={opener}
      focusFallback={fallback}
      closePlacement="footer"
      closeLabel="Done"
      closeHint="Save changes before selecting Done."
    >
      <SettingsDisclosure
        title="Connections"
        description="Configure the primary and companion instances together."
        active
      >
        {editable ? (
          <ArrConnectionForm
            connections={connections}
            integration={integration}
            inventoryConflict={
              settings.lastResult?.inventoryConflict === integration.kind ? settings.lastResult.revision : null
            }
            busy={busy}
            canTest={canTest === true}
            onSave={onSave}
            onReset={onReset}
          />
        ) : (
          <>
            <p>Connection editing is unavailable. Start or enable the Arr controller to make changes.</p>
            <dl>
              {integration.roles.map(role => {
                const row = connections.find(connection => connection.role === role);
                return (
                  <div key={role}>
                    <dt>{arrRoleLabels[role]}</dt>
                    <dd>
                      {row ? (
                        <>
                          {row.endpoint} · Library root: {row.libraryRoot}
                        </>
                      ) : (
                        "Not configured"
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        )}
      </SettingsDisclosure>
      {onRemove ? (
        <RemoveConnection
          name={integration.name}
          description="Disconnects this Arr pair from HearAlong. It does not delete media files, change the Arr apps, or start searches."
          unavailable={editable ? undefined : "Connect the Arr controller before removing a connection."}
          busy={busy}
          onRemove={onRemove}
        />
      ) : null}
      {children}
    </SettingsDialog>
  );
}
