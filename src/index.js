// Worker: serveert de website (public/) en stuurt routeaanvragen door naar OpenRouteService.
// De API-sleutel staat als geheim (ORS_KEY) in Cloudflare, nooit in de code.

const PROFIELEN = ["cycling-regular", "cycling-road", "cycling-mountain", "cycling-electric"];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/route" && request.method === "POST") {
      if (!env.ORS_KEY) return json({ error: "ORS_KEY ontbreekt in Cloudflare" }, 500);

      let body;
      try { body = await request.json(); } catch { return json({ error: "Ongeldige aanvraag" }, 400); }

      const profiel = PROFIELEN.includes(body.profile) ? body.profile : "cycling-regular";
      const punten = Array.isArray(body.coordinates) ? body.coordinates : [];
      if (punten.length < 2 || punten.length > 25) return json({ error: "Geef 2 tot 25 punten" }, 400);

      const ors = await fetch(`https://api.heigit.org/openrouteservice/v2/directions/${profiel}/geojson`, {
        method: "POST",
        headers: { "Authorization": env.ORS_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ coordinates: punten, elevation: true, instructions: false })
      });
      return new Response(ors.body, { status: ors.status, headers: { "Content-Type": "application/json" } });
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "Niet gevonden" }, 404);
    return env.ASSETS.fetch(request);
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
