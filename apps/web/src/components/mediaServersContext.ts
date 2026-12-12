import { createContext } from "react";
import type { MediaServerSummary } from "@hearalong/shared";

export const MediaServersContext = createContext<MediaServerSummary[] | undefined>(undefined);
