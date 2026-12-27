import { useEffect, useRef } from "react";
import { supabase } from "./supabase";

let subscriptionId = 0;

/** Regroupe les tables modifiées sans repousser le premier rafraîchissement. */
export function useRealtimeTables(tables, onChange, delay = 80) {
  const callbackRef = useRef(onChange);
  callbackRef.current = onChange;
  const key = [...tables].sort().join("|");

  useEffect(() => {
    const names = key ? key.split("|") : [];
    if (!names.length) return undefined;
    let active = true;
    let connected = false;
    let timer = null;
    let pending = false;
    const changed = new Set();
    const channel = supabase.channel(`live-${++subscriptionId}-${key}`);
    const schedule = (tablesToRefresh) => {
      if (!active) return;
      tablesToRefresh.forEach(table => changed.add(table));
      if (timer !== null || pending || document.visibilityState === "hidden") return;
      timer = setTimeout(async () => {
        timer = null;
        const batch = new Set(changed);
        changed.clear();
        pending = true;
        try {
          await callbackRef.current(batch);
        } finally {
          pending = false;
          if (changed.size) schedule([]);
        }
      }, delay);
    };
    names.forEach(table => channel.on("postgres_changes", { event: "*", schema: "public", table }, () => schedule([table])));
    channel.subscribe(status => {
      const wasConnected = connected;
      connected = status === "SUBSCRIBED";
      // Une lecture après chaque connexion couvre aussi les événements manqués hors ligne.
      if (connected && !wasConnected) schedule(names);
    });
    const catchUp = () => {
      if (document.visibilityState === "visible" && navigator.onLine) schedule(names);
    };
    const fallback = setInterval(() => {
      if (!connected) catchUp();
    }, 30_000);
    document.addEventListener("visibilitychange", catchUp);
    window.addEventListener("online", catchUp);
    return () => {
      active = false;
      clearTimeout(timer);
      clearInterval(fallback);
      document.removeEventListener("visibilitychange", catchUp);
      window.removeEventListener("online", catchUp);
      supabase.removeChannel(channel);
    };
  }, [key, delay]);
}

/** Compatibilité avec les anciens appels d'une seule table. */
export function useRealtimeTable(table, onChange) {
  useRealtimeTables([table], onChange);
}
