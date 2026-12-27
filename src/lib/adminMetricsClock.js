import { useEffect, useState } from "react";
import { libraryDay, shiftDay } from "./circulation.js";
import { startOfLibraryDay } from "./loanMetrics.js";

// Les prêts changent de statut à minuit à Bruxelles, même si aucune
// écriture n'a eu lieu. Recalculer aussi après la veille du téléphone.
export function useLibraryDay() {
  const [day, setDay] = useState(libraryDay);
  useEffect(() => {
    let timer;
    function refresh() {
      clearTimeout(timer);
      if (document.hidden) return;
      const today = libraryDay();
      setDay(today);
      const next = Date.parse(startOfLibraryDay(shiftDay(today, 1)));
      timer = setTimeout(refresh, Math.max(100, next - Date.now() + 50));
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return day;
}
