import { useState } from "react";
import { PersonIcon } from "../components/Icons.js";

export function AccountAvatar({ version }: { version: string | undefined }) {
  const [unavailable, setUnavailable] = useState(false);
  if (!version || unavailable) return <PersonIcon />;
  return (
    <img
      className="account-avatar"
      alt=""
      width={32}
      height={32}
      src={`/api/account/avatar?v=${encodeURIComponent(version)}`}
      onError={() => setUnavailable(true)}
    />
  );
}
