import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudOff, RefreshCw } from "lucide-react";
import {
  OFFLINE_QUEUE_EVENT,
  getPendingOfflineCount,
  processOfflineQueue,
} from "../lib/offlineQueue";
import { sameDraftSession } from "../lib/draftSession";
import { useAuth } from "../contexts/useAuth";
import { useToast } from "../contexts/useToast";

export default function OfflineSyncStatus() {
  const toast = useToast();
  const { session } = useAuth();
  const ownerId = session?.id, generation = session?.generation;
  const identity = useMemo(() => ({ ownerId, generation }), [ownerId, generation]);
  const [queue, setQueue] = useState({});
  const count = queue.identity === identity ? queue.count : 0;
  const countRead = useRef(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState(null);
  const syncing = busy === identity;
  const active = useRef(null);

  const refreshCount = useCallback(async () => {
    const read = Symbol();
    countRead.current = read;
    const pending = await getPendingOfflineCount(identity).catch(() => null);
    if (read === countRead.current && sameDraftSession(identity)) {
      setQueue({ identity, count: pending });
    }
  }, [identity]);

  const sync = useCallback(async (manual = false) => {
    if (!navigator.onLine || active.current === identity || !sameDraftSession(identity)) return;
    active.current = identity;
    setBusy(identity);
    try {
      const result = await processOfflineQueue({ manual, identity });
      if (active.current !== identity || !sameDraftSession(identity)) return;
      await refreshCount();
      if (active.current !== identity || !sameDraftSession(identity)) return;
      if (result.synced > 0) toast.success(`${result.synced} sauvegarde(s) locale(s) synchronisée(s).`);
      if (result.warning) toast.warning(result.warning);
      if (result.paused) {
        toast.warning("Synchronisation en pause. Vérifiez vos droits et les fiches concernées, puis réessayez. Les sauvegardes restent sur cet appareil.");
      } else if (manual && result.failed) {
        toast.warning("Connexion indisponible. Les sauvegardes restent sur cet appareil.");
      }
    } catch {
      if (active.current === identity && sameDraftSession(identity)) setQueue({ identity, count: null });
    } finally {
      if (active.current === identity) {
        active.current = null;
        setBusy(null);
      }
    }
  }, [identity, refreshCount, toast]);

  useEffect(() => {
    refreshCount();
    let timer;
    const updateOnline = () => {
      clearTimeout(timer);
      setOnline(navigator.onLine);
      if (navigator.onLine) timer = setTimeout(sync, 500);
    };
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, refreshCount);
    const interval = setInterval(() => {
      if (navigator.onLine) sync();
      else refreshCount();
    }, 30000);
    return () => {
      active.current = null;
      countRead.current = null;
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refreshCount);
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [refreshCount, sync]);

  if (online && count === 0) return null;
  const title = count === null ? "Stockage local inaccessible" : online ? "Synchroniser les sauvegardes locales" : "Hors ligne";
  const status = count === null ? "Stockage indisponible" : online ? `${count} en attente` : "Hors ligne";

  return (
    <button
      type="button"
      onClick={() => sync(true)}
      disabled={!online || syncing}
      className="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-biblio-warning/40 bg-biblio-warning/15 px-2 py-2 text-xs font-medium tabular-nums text-biblio-warning enabled:hover:bg-biblio-warning/25 disabled:opacity-70 sm:gap-2 sm:px-3"
      title={title}
      aria-label={syncing ? "Synchronisation en cours…" : online ? `${title}, ${status}` : "Hors ligne"}
      aria-busy={syncing}
    >
      {syncing ? <RefreshCw aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" /> : <CloudOff aria-hidden="true" className="h-4 w-4" />}
      <span className="hidden sm:inline">{status}</span>
      <span className="sm:hidden">{count || "!"}</span>
    </button>
  );
}
