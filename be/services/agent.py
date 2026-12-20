"""Blanket Run Night Assistant — Live Ops Q&A + Bengaluru Weather Alerts."""
import json
import time
import urllib.request

import models as m
from services import geo, stock

_bedrock = None
_weather_cache = {"ts": 0, "data": None}
WEATHER_TTL_SECONDS = 600

WMO_LABELS = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Foggy",
    48: "Mist / Fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Dense drizzle",
    56: "Freezing drizzle",
    57: "Dense freezing drizzle",
    61: "Light rain",
    63: "Moderate rain",
    65: "Heavy rain",
    66: "Freezing rain",
    67: "Heavy freezing rain",
    71: "Light snow",
    73: "Snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Light showers",
    81: "Rain showers",
    82: "Heavy showers",
    85: "Snow showers",
    86: "Heavy snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Severe thunderstorm",
}


def _bedrock_client():
    global _bedrock
    if _bedrock is None:
        import boto3
        _bedrock = boto3.client("bedrock-runtime", region_name=m.AWS_REGION)
    return _bedrock


def _coord_for(entity, id_key):
    if entity and "lat" in entity and "lng" in entity:
        return float(entity["lat"]), float(entity["lng"])
    return geo.DEFAULT_COORDS.get((entity or {}).get(id_key), (m.CITY_LAT, m.CITY_LNG))


def get_weather(force=False):
    """Fetch live Bengaluru weather from Open-Meteo (free, no API key), cached 10 mins."""
    now = int(time.time())
    if not force and _weather_cache["data"] and now - _weather_cache["ts"] < WEATHER_TTL_SECONDS:
        return _weather_cache["data"]

    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={m.CITY_LAT}&longitude={m.CITY_LNG}"
        "&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code"
        "&daily=temperature_2m_min&timezone=Asia%2FKolkata"
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "BlanketRun/2.0"})
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        cur = payload.get("current") or {}
        daily = payload.get("daily") or {}
        temp = float(cur.get("temperature_2m"))
        feels = float(cur.get("apparent_temperature", temp))
        hum = int(cur.get("relative_humidity_2m", 0))
        precip = float(cur.get("precipitation", 0.0))
        wcode = int(cur.get("weather_code", 0))
        lows = daily.get("temperature_2m_min") or []
        tonight_low = float(lows[0]) if lows else temp
        condition = WMO_LABELS.get(wcode, "Fair")

        if precip >= 0.5:
            alert_level = "rain"
            alert_text = "Rain detected — protect blankets in waterproof bags and prioritize covered shelters."
        elif tonight_low <= 13.0 or temp <= 14.0:
            alert_level = "cold"
            alert_text = f"Cold night alert (low {round(tonight_low)}°C) — prioritize blankets & jackets tonight."
        elif tonight_low <= 17.5 or temp <= 18.0:
            alert_level = "chilly"
            alert_text = f"Chilly evening (low {round(tonight_low)}°C) — keep hot soup & blanket runs steady."
        else:
            alert_level = "normal"
            alert_text = f"Mild evening (low {round(tonight_low)}°C) — focus on open shelter gaps."

        data = {
            "city": m.CITY_NAME,
            "temp_c": round(temp, 1),
            "feels_like_c": round(feels, 1),
            "tonight_low_c": round(tonight_low, 1),
            "humidity": hum,
            "precip_mm": round(precip, 1),
            "condition": condition,
            "alert_level": alert_level,
            "alert_text": alert_text,
            "live": True,
            "updated_at": now,
        }
        _weather_cache["ts"] = now
        _weather_cache["data"] = data
        return data
    except Exception:
        return {
            "city": m.CITY_NAME,
            "live": False,
            "condition": "Live feed unavailable",
            "alert_level": "normal",
            "alert_text": "Weather feed offline — checking live shelter needs and stock instead.",
            "updated_at": now,
        }


def _ops_snapshot(state):
    points = {p["point_id"]: p for p in state.get("points", [])}
    shelters = {s["shelter_id"]: s for s in state.get("shelters", [])}
    requests_by_id = {r["request_id"]: r for r in state.get("requests", [])}
    bundles = state.get("bundles", [])
    requests = state.get("requests", [])
    claims = state.get("claims", [])
    volunteers = state.get("volunteers", [])

    avail_by_type = {t: 0 for t in m.ITEM_TYPES}
    for b in bundles:
        if b.get("status") == m.AVAILABLE and b.get("item_type") in avail_by_type:
            avail_by_type[b["item_type"]] += int(b.get("qty", 0))

    open_by_type = {t: 0 for t in m.ITEM_TYPES}
    open_reqs = []
    for r in requests:
        need = max(0, int(r.get("qty_needed", 0)) - int(r.get("qty_allocated", 0)))
        if r.get("item_type") in open_by_type:
            open_by_type[r["item_type"]] += need
        if need > 0:
            open_reqs.append((need, r))
    open_reqs.sort(key=lambda x: -x[0])

    active_claims = [c for c in claims if c.get("status") in (m.CLAIMED, m.PROOF_SUBMITTED)]
    delivered_claims = sorted(
        [c for c in claims if c.get("status") == m.DELIVERED],
        key=lambda c: -int(c.get("delivered_at") or c.get("created_at") or 0),
    )
    total_delivered = sum(int(c.get("qty", 0)) for c in delivered_claims)
    busy_names = {str(c.get("volunteer", "")).strip().lower() for c in active_claims}
    free_vols = [v for v in volunteers if str(v.get("name", "")).strip().lower() not in busy_names]

    return {
        "points": points,
        "shelters": shelters,
        "requests_by_id": requests_by_id,
        "avail_by_type": avail_by_type,
        "open_by_type": open_by_type,
        "open_reqs": open_reqs,
        "active_claims": active_claims,
        "delivered_claims": delivered_claims,
        "total_delivered": total_delivered,
        "free_vols": free_vols,
        "over_promised": [r for r in requests if int(r.get("qty_needed", 0)) - int(r.get("qty_allocated", 0)) < 0],
    }


def _answer_rule_based(q, snap, weather, role="volunteer", user_name=None):
    ql = q.lower()
    shelters = snap["shelters"]

    if any(w in ql for w in ("weather", "temp", "cold", "rain", "climate", "tonight", "degree")):
        if weather.get("live"):
            return (
                f"{weather['city']} is {weather['temp_c']}°C ({weather['condition']}, feels like {weather['feels_like_c']}°C). "
                f"Tonight's low is {weather['tonight_low_c']}°C. {weather['alert_text']}"
            )
        return f"Live weather for {m.CITY_NAME} isn't reachable right now — check open shelter requests directly."

    if any(w in ql for w in ("nearest", "closest", "free", "who", "available")):
        if not snap["free_vols"]:
            return f"All volunteers are currently assigned ({len(snap['active_claims'])} active run(s))."
        if snap["open_reqs"]:
            _, top_r = snap["open_reqs"][0]
            sh = shelters.get(top_r["shelter_id"])
            sh_lat, sh_lng = _coord_for(sh, "shelter_id")
            ranked = []
            for v in snap["free_vols"]:
                if isinstance(v.get("lat"), (int, float)) and isinstance(v.get("lng"), (int, float)):
                    km = geo._haversine_km(float(v["lat"]), float(v["lng"]), sh_lat, sh_lng)
                    ranked.append((km, v["name"], "GPS"))
                else:
                    ranked.append((999.0, v["name"], "no GPS"))
            ranked.sort(key=lambda x: x[0])
            best_km, best_name, tag = ranked[0]
            sh_name = sh["name"] if sh else "the top open shelter"
            if tag == "GPS":
                return f"Closest free volunteer to {sh_name}: {best_name} (~{best_km} km away). {len(snap['free_vols'])} volunteer(s) available total."
            free_names = ", ".join(v["name"] for v in snap["free_vols"][:4])
            return f"Available volunteers right now: {free_names} ({len(snap['free_vols'])} free). Ask them to share GPS to rank by distance to {sh_name}."
        free_names = ", ".join(v["name"] for v in snap["free_vols"][:5])
        return f"All needs are covered. Available volunteers: {free_names}."

    if any(w in ql for w in ("stock", "enough", "short", "inventory", "blanket", "jacket", "soup", "food")):
        parts = []
        shortfalls = []
        for t in m.ITEM_TYPES:
            av = snap["avail_by_type"][t]
            op = snap["open_by_type"][t]
            if av == 0 and op == 0:
                continue
            diff = av - op
            if diff < 0:
                shortfalls.append(f"{t}s (short by {-diff})")
            parts.append(f"{t}s: {av} stock / {op} open")
        summary = " · ".join(parts) if parts else "No stock or open requests recorded."
        if shortfalls:
            return f"Shortfall flagged for {', '.join(shortfalls)}. Breakdown — {summary}."
        return f"Current stock covers all open needs. Breakdown — {summary}."

    if any(w in ql for w in ("deliver", "summary", "done", "recent", "status", "progress", "how many")):
        latest = ""
        if snap["delivered_claims"]:
            c = snap["delivered_claims"][0]
            req = snap["requests_by_id"].get(c.get("request_id"))
            sh = shelters.get(req["shelter_id"]) if req else None
            dest = f" to {sh['name']}" if sh else ""
            latest = f" Latest: {c.get('volunteer')} delivered {c.get('qty')} {c.get('item_type')}(s){dest}."
        return (
            f"{snap['total_delivered']} items delivered total, {len(snap['active_claims'])} runs in transit, "
            f"and {sum(snap['open_by_type'].values())} items still open across {len(snap['open_reqs'])} request(s).{latest}"
        )

    if any(w in ql for w in ("urgent", "need", "shelter", "priority", "first")):
        if not snap["open_reqs"]:
            return "Every shelter request is fully allocated or delivered right now."
        top = snap["open_reqs"][:3]
        lines = []
        for need, r in top:
            sh_name = (shelters.get(r["shelter_id"]) or {}).get("name", r["shelter_id"])
            lines.append(f"{sh_name} ({need} {r['item_type']}s)")
        return f"Most urgent open needs: {', '.join(lines)}."

    bits = []
    if snap["open_reqs"]:
        need, top_r = snap["open_reqs"][0]
        sh_name = (shelters.get(top_r["shelter_id"]) or {}).get("name", top_r["shelter_id"])
        bits.append(f"Top need: {sh_name} needs {need} {top_r['item_type']}s.")
    else:
        bits.append("All shelter requests are covered.")
    bits.append(f"{len(snap['active_claims'])} active run(s), {len(snap['free_vols'])} volunteer(s) free.")
    if weather.get("live"):
        bits.append(f"{weather['city']} is {weather['temp_c']}°C ({weather['condition']}).")
    if snap["over_promised"]:
        bits.append(f"Heads up: {len(snap['over_promised'])} shelter request(s) were lowered below allocated stock.")
    return " ".join(bits)


def recommend(prompt=None, volunteer=None, role="volunteer"):
    state = stock.full_state()
    snap = _ops_snapshot(state)
    weather = get_weather()
    clean_prompt = str(prompt or "").strip()

    advice = _answer_rule_based(clean_prompt, snap, weather, role=role, user_name=volunteer)
    engine = "night-assistant-ops"

    if m.BEDROCK_MODEL_ID and clean_prompt:
        try:
            top_needs = [
                {
                    "shelter": (snap["shelters"].get(r["shelter_id"]) or {}).get("name", r["shelter_id"]),
                    "item": r["item_type"],
                    "open": need,
                }
                for need, r in snap["open_reqs"][:4]
            ]
            context_payload = {
                "role": role,
                "user": volunteer or "User",
                "stock_by_item": snap["avail_by_type"],
                "open_by_item": snap["open_by_type"],
                "top_open_needs": top_needs,
                "free_volunteers": [v["name"] for v in snap["free_vols"][:6]],
                "active_runs": len(snap["active_claims"]),
                "delivered_total": snap["total_delivered"],
                "weather": weather,
                "question": clean_prompt,
            }
            resp = _bedrock_client().converse(
                modelId=m.BEDROCK_MODEL_ID,
                messages=[{
                    "role": "user",
                    "content": [{
                        "text": (
                            "You are Night Assistant, the Blanket Run winter relief assistant. "
                            "Answer in 2 concise, helpful sentences using only the JSON context (no route directions):\n"
                            + json.dumps(context_payload)
                        )
                    }],
                }],
                inferenceConfig={"maxTokens": 180, "temperature": 0.2},
            )
            text_parts = resp.get("output", {}).get("message", {}).get("content", [])
            bedrock_text = " ".join(p.get("text", "") for p in text_parts).strip()
            if bedrock_text:
                advice = bedrock_text
                engine = "amazon-bedrock"
        except Exception:
            pass

    return {
        "engine": engine,
        "advice": advice,
        "weather": weather,
    }
