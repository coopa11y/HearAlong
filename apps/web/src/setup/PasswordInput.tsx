import { useContext, type ComponentPropsWithoutRef } from "react";
import { SettingsFormContext } from "./SettingsFormContext.js";

type PasswordProps = Omit<ComponentPropsWithoutRef<"input">, "type" | "value" | "defaultValue">;

/** Keep regular disclosure drafts, never passwords in a collapsed form.
 * This component is only for uncontrolled password fields. */
export function PasswordInput(props: PasswordProps) {
  const active = useContext(SettingsFormContext)?.active !== false;
  return <input key={active ? "open" : "closed"} type="password" {...props} />;
}
