// Kronkel – Worker
// - serveert de website (public/)
// - /api/route : route tussen punten via OpenRouteService (ORS)
// - /api/chat  : AI-assistent (Cloudflare Workers AI) die een vraag omzet in een route
// De ORS-sleutel staat als geheim ORS_KEY in Cloudflare, nooit in de code.

const PROFIELEN = ["cycling-regular", "cycling-road", "cycling-mountain", "cycling-electric", "foot-walking", "driving-car"];
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const ORS = "https://api.heigit.org/openrouteservice";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/route" && request.method === "POST") return await routeApi(request, env);
      if (url.pathname === "/api/chat" && request.method === "POST") return await chatApi(request, env);
      if (url.pathname.startsWith("/api/")) return json({ error: "Niet gevonden" }, 404);
    } catch (err) {
      return json({ error: err.message || "Er ging iets mis" }, 500);
    }
    return env.ASSETS.fetch(request);
  }
};

/* ---------- Handmatige route ---------- */
async function routeApi(request, env) {
  const body = await request.json().catch(() => ({}));
  const punten = Array.isArray(body.coordinates) ? body.coordinates : [];
  if (punten.length < 2 || punten.length > 25) return json({ error: "Geef 2 tot 25 punten" }, 400);
  const feature = await orsRoute(env, profielOf(body.profile), { coordinates: punten });
  return json({ route: feature });
}

/* ---------- AI-chat ---------- */
const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    route: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["none", "loop", "ab"] },
        start: { type: "string" },
        end: { type: "string" },
        via: { type: "array", items: { type: "string" } },
        distance_km: { type: "number" },
        profile: { type: "string", enum: PROFIELEN }
      },
      required: ["type"]
    }
  },
  required: ["reply", "route"]
};

const SYSTEEM = `Je bent Kronkel, een vriendelijke routeplanner voor fietsen, wandelen en autoritten in België, Nederland en Luxemburg.
Antwoord in de taal van de gebruiker (standaard Nederlands), kort en hartelijk.

Zet de vraag om in een route:
- route.type = "loop" voor een rondrit vanuit één vertrekpunt (bv. "60 km vanuit Gent"). Vul start en distance_km in.
- route.type = "ab" voor een rit van A naar B. Vul start en end in, en eventueel via (tussenstops als plaatsnamen).
- route.type = "none" als je eerst iets moet vragen (bv. vertrekpunt ontbreekt) of als het geen routevraag is.
- start, end en via zijn plaatsnamen of adressen zoals je ze aan een kaartzoekdienst zou geven, bv. "Oostkamp, België" of "Markt, Brugge".
- Zegt de gebruiker "thuis", "bij mij" of "hier", gebruik dan letterlijk "THUIS" (als er een thuisadres is) of "HIER" (huidige kaart).
- profile: "cycling-regular" (standaard fiets), "cycling-road" (koers/racefiets), "cycling-mountain" (MTB/gravel), "cycling-electric" (e-bike), "foot-walking" (wandelen), "driving-car" (auto).
- Rondrit zonder afstand: kies zelf een redelijke afstand (fiets 40 km, wandelen 8 km).

In reply: beschrijf in 1 à 3 zinnen wat je plant. Geef GEEN exacte afstanden of hoogtemeters: die berekent de kaart zelf.
Wensen die je niet kan garanderen (café halverwege, langs het kanaal, weinig verkeer, gratis parking) mag je benoemen, maar beloof ze niet; zeg eerlijk dat je die nog niet automatisch kan inplannen.`;

async function chatApi(request, env) {
  if (!env.AI) return json({ error: "Workers AI is niet gekoppeld" }, 500);
  const body = await request.json().catch(() => ({}));
  const geschiedenis = (Array.isArray(body.messages) ? body.messages : [])
    .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-10)
    .map(m => ({ role: m.role, content: m.content.slice(0, 1500) }));
  if (!geschiedenis.length || geschiedenis.at(-1).role !== "user") return json({ error: "Geen vraag ontvangen" }, 400);

  const home = geldigPunt(body.home);
  const center = geldigPunt(body.center);
  const context = `Thuisadres bekend: ${home ? "ja (" + (body.home.label || "") + ")" : "nee"}.`;

  const ai = await env.AI.run(MODEL, {
    messages: [{ role: "system", content: SYSTEEM + "\n\n" + context }, ...geschiedenis],
    response_format: { type: "json_schema", json_schema: SCHEMA },
    max_tokens: 600,
    temperature: 0.3
  });
  const plan = leesJson(ai?.response);
  if (!plan) return json({ reply: "Sorry, dat begreep ik niet helemaal. Kan je je vraag anders formuleren?", route: null });

  const r = plan.route || { type: "none" };
  let reply = String(plan.reply || "").trim();
  if (r.type !== "loop" && r.type !== "ab") return json({ reply, route: null });

  const profiel = profielOf(r.profile);
  const zoek = naam => vindPlaats(env, naam, { home, center });

  try {
    let feature, punten;
    if (r.type === "loop") {
      const start = await zoek(r.start);
      const km = Math.min(Math.max(Number(r.distance_km) || (profiel === "foot-walking" ? 8 : 40), 2), 150);
      punten = [start];
      feature = await orsRoute(env, profiel, {
        coordinates: [start.coord],
        options: { round_trip: { length: Math.round(km * 1000), points: 5, seed: Math.floor(Math.random() * 90) } }
      });
    } else {
      const namen = [r.start, ...(Array.isArray(r.via) ? r.via.slice(0, 5) : []), r.end];
      punten = [];
      for (const n of namen) punten.push(await zoek(n));
      feature = await orsRoute(env, profiel, { coordinates: punten.map(p => p.coord) });
    }
    feature.properties.punten = punten.map(p => ({ label: p.label, coord: p.coord }));
    feature.properties.profiel = profiel;
    return json({ reply, route: feature });
  } catch (err) {
    return json({ reply: (reply ? reply + "\n\n" : "") + "Ik kon de route niet berekenen: " + err.message, route: null });
  }
}

/* ---------- Hulpfuncties ---------- */
async function vindPlaats(env, naam, { home, center }) {
  const n = String(naam || "").trim();
  if (!n) throw new Error("vertrekpunt of bestemming ontbreekt");
  if (/^thuis$/i.test(n)) { if (home) return { label: "Thuis", coord: home }; throw new Error("er is nog geen thuisadres bewaard"); }
  if (/^hier$/i.test(n)) { if (center) return { label: "Huidige kaart", coord: center }; throw new Error("ik weet niet waar 'hier' is"); }

  const focus = home || center;

  // 1) OpenRouteService-geocoder
  try {
    const q = new URLSearchParams({ text: n, "boundary.country": "BE,NL,LU,FR,DE", size: "1" });
    if (focus) { q.set("focus.point.lon", focus[0]); q.set("focus.point.lat", focus[1]); }
    const res = await fetch(`${ORS}/geocode/search?${q}`, { headers: { Authorization: env.ORS_KEY } });
    if (res.ok) {
      const f = (await res.json()).features?.[0];
      if (f) return { label: f.properties.label || n, coord: f.geometry.coordinates };
    }
  } catch {}

  // 2) Reserve: Nominatim (OpenStreetMap)
  const q2 = new URLSearchParams({ q: n, format: "json", limit: "1", countrycodes: "be,nl,lu,fr,de", "accept-language": "nl" });
  const res2 = await fetch(`https://nominatim.openstreetmap.org/search?${q2}`, { headers: { "User-Agent": "Kronkel/0.1 (testproject BBAUW/biking)" } });
  const hit = res2.ok ? (await res2.json())[0] : null;
  if (!hit) throw new Error(`ik vond "${n}" niet op de kaart`);
  return { label: hit.display_name.split(",").slice(0, 2).join(","), coord: [Number(hit.lon), Number(hit.lat)] };
}

async function orsRoute(env, profiel, payload) {
  if (!env.ORS_KEY) throw new Error("ORS_KEY ontbreekt in Cloudflare");
  const res = await fetch(`${ORS}/v2/directions/${profiel}/geojson`, {
    method: "POST",
    headers: { Authorization: env.ORS_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, elevation: true, instructions: false })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.features?.[0]) throw new Error(data.error?.message || "geen route gevonden");
  return data.features[0];
}

function profielOf(p) { return PROFIELEN.includes(p) ? p : "cycling-regular"; }

function geldigPunt(p) {
  const lon = Number(p?.lon ?? p?.lng), lat = Number(p?.lat);
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
}

function leesJson(x) {
  if (x && typeof x === "object") return x;
  if (typeof x !== "string") return null;
  try { return JSON.parse(x); } catch {}
  const m = x.match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
