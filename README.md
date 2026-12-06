# Biking

Fietsroute-website (testversie), gehost als Cloudflare Worker.

- `public/` – de website (kaart + routeplanner, MapLibre + OpenFreeMap)
- `src/index.js` – Worker: serveert de site en stuurt `/api/route` door naar OpenRouteService
- `wrangler.jsonc` – Cloudflare-configuratie

De OpenRouteService-sleutel staat als geheim `ORS_KEY` in Cloudflare (Worker → Settings → Variables and Secrets), niet in de code.
