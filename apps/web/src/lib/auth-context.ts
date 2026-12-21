import { createContext, useContext } from "react";
import type { SessionUser } from "./api";

export const AuthContext = createContext<{ user: SessionUser } | null>(null);

export function useAuth(): { user: SessionUser } {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside the authenticated layout");
  return ctx;
}
