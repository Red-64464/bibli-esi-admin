// Les réponses privées ne doivent pas rester dans le cache d'une ancienne version.
self.addEventListener("activate", event => {
  event.waitUntil(caches.delete("supabase-api"));
});
