# Kronkel (biking)

AI-fietsrouteplanner (testversie), gehost als Cloudflare Worker.

- `public/index.html` – de website: kaart, AI-chat en handmatige routeplanner
- `src/index.js` – Worker: `/api/chat` (AI via Workers AI) en `/api/route` (OpenRouteService)
- `wrangler.jsonc` – Cloudflare-configuratie (assets + AI-koppeling)

De OpenRouteService-sleutel staat als geheim `ORS_KEY` in Cloudflare, niet in de code.
