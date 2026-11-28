import type { ReactNode } from "react";

/** Stable root boundary. Mission Control loads its SQLite session through /api/v1. */
export function AuthProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
