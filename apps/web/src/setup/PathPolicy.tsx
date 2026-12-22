import type { SetupDraft } from "@hearalong/shared";

export function PathPolicy({
  override,
  companion = false,
}: {
  override: SetupDraft["mediaPathsOverride"];
  companion?: boolean;
}) {
  if (!override) return null;
  return (
    <p
      className={override === "invalid" ? "setup-error" : "field-hint"}
      role={override === "invalid" ? "alert" : undefined}
    >
      {override === "invalid"
        ? "Invalid deployment mapping. Correct it before saving."
        : "These paths are managed by the deployment."}{" "}
      Ask the operator to update{" "}
      <code>{companion ? "HEARALONG_COMPANION_PATH_MAPPINGS" : "HEARALONG_MEDIA_PATH_MAPPINGS"}</code> and restart
      HearAlong.{" "}
      <a href="/docs/reference/configuration.html" target="_blank" rel="noopener noreferrer">
        Path configuration guide (opens in a new tab)
      </a>
      .
    </p>
  );
}
