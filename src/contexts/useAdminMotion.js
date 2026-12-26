import { createContext, useContext } from "react";

export const MotionContext = createContext(null);

export function useAdminMotion() {
  return useContext(MotionContext);
}
