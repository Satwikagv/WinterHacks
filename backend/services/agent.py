"""AWS AI Agent (Amazon Bedrock + Route Optimizer) for multi-stop winter relief dispatch."""
import json

import models as m
from services import geo, stock

_bedrock = None


def _bedrock_client():
    global _bedrock
    if _bedrock is None:
        import boto3
        _bedrock = boto3.client("bedrock-runtime", region_name=m.AWS_REGION)
    return _bedrock


def _coord_for(entity, id_key):
    if "lat" in entity and "lng" in entity:
        return float(entity["lat"]), float(entity["lng"])
    return geo.DEFAULT_COORDS.get(entity.get(id_key), (12.9716, 77.5946))


def compute_best_routes(state):
    """Compute optimal single- and multi-centre pickup plans that minimize trips and distance."""
    points = {p["point_id"]: p for p in state.get("points", [])}
    shelters = {s["shelter_id"]: s for s in state.get("shelters", [])}

    # Consolidate available stock per (point_id, item_type)
    avail = {}
    for b in state.get("bundles", []):
        if b.get("status") != m.AVAILABLE:
            continue
        key = (b["point_id"], b["item_type"])
        avail[key] = avail.get(key, 0) + int(b.get("qty", 0))

    recommendations = []
    for req in state.get("requests", []):
        open_qty = max(0, int(req.get("qty_needed", 0)) - int(req.get("qty_allocated", 0)))
        if open_qty <= 0:
            continue
        sh = shelters.get(req["shelter_id"])
        if not sh:
            continue
        sh_lat, sh_lng = _coord_for(sh, "shelter_id")
        item_type = req["item_type"]

        # Candidate centres with available stock of this item_type
        centres = []
        for (pid, itype), qty in avail.items():
            if itype == item_type and qty > 0 and pid in points:
                p = points[pid]
                p_lat, p_lng = _coord_for(p, "point_id")
                dist_to_sh = geo._haversine_km(p_lat, p_lng, sh_lat, sh_lng)
                centres.append({
                    "point_id": pid,
                    "point_name": p["name"],
                    "available": qty,
                    "lat": p_lat,
                    "lng": p_lng,
                    "dist_to_shelter": dist_to_sh,
                })

        if not centres:
            continue

        # Sort centres closest to the shelter first
        centres.sort(key=lambda c: c["dist_to_shelter"])

        # Check if a single centre can fulfill the entire open demand (or max possible)
        single_full = [c for c in centres if c["available"] >= open_qty]
        if single_full:
            best_c = single_full[0]
            recommendations.append({
                "request_id": req["request_id"],
                "request_version": int(req.get("version", 1)),
                "shelter_id": sh["shelter_id"],
                "shelter_name": sh["name"],
                "item_type": item_type,
                "total_qty": open_qty,
                "trips_saved": 0,
                "total_km": round(best_c["dist_to_shelter"], 1),
                "stops": [{
                    "point_id": best_c["point_id"],
                    "point_name": best_c["point_name"],
                    "qty": open_qty,
                }],
                "summary": (
                    f"{best_c['point_name']} ({open_qty} {item_type}s) → {sh['name']} "
                    f"(~{round(best_c['dist_to_shelter'], 1)} km)"
                ),
            })
            continue

        # Multi-centre consolidation: collect across nearest centres in 1 combined trip
        remaining = open_qty
        chosen = []
        for c in centres:
            if remaining <= 0:
                break
            take = min(remaining, c["available"])
            chosen.append((c, take))
            remaining -= take

        if not chosen:
            continue

        # Compute chained pickup -> nearest shelter route distance
        total_km = 0.0
        for idx in range(len(chosen) - 1):
            c1, _ = chosen[idx]
            c2, _ = chosen[idx + 1]
            total_km += geo._haversine_km(c1["lat"], c1["lng"], c2["lat"], c2["lng"])
        last_c, _ = chosen[-1]
        total_km += last_c["dist_to_shelter"]

        total_picked = sum(t for _, t in chosen)
        trips_saved = max(0, len(chosen) - 1)
        stops_text = " + ".join(f"{c['point_name']} ({t})" for c, t in chosen)
        recommendations.append({
            "request_id": req["request_id"],
            "request_version": int(req.get("version", 1)),
            "shelter_id": sh["shelter_id"],
            "shelter_name": sh["name"],
            "item_type": item_type,
            "total_qty": total_picked,
            "trips_saved": trips_saved,
            "total_km": round(total_km, 1),
            "stops": [{
                "point_id": c["point_id"],
                "point_name": c["point_name"],
                "qty": t,
            } for c, t in chosen],
            "summary": (
                f"{stops_text} → {sh['name']} "
                f"(saves {trips_saved} trip{'s' if trips_saved != 1 else ''}, ~{round(total_km, 1)} km)"
            ),
        })

    # Prioritize multi-stop trip-saving routes & highest fulfilled quantity, shortest distance
    recommendations.sort(key=lambda r: (-r["trips_saved"], -r["total_qty"], r["total_km"]))
    return recommendations


def recommend(prompt=None, volunteer=None):
    state = stock.full_state()
    routes = compute_best_routes(state)
    over_promised = [
        r for r in state.get("requests", [])
        if int(r.get("qty_needed", 0)) - int(r.get("qty_allocated", 0)) < 0
    ]
    active_claims = [c for c in state.get("claims", []) if c.get("status") == m.CLAIMED]

    best = routes[0] if routes else None
    clean_prompt = str(prompt or "").strip()

    fallback_lines = []
    if best:
        fallback_lines.append(f"Recommended route: {best['summary']}.")
    else:
        fallback_lines.append("All current shelter needs are covered or waiting on new stock.")

    if over_promised:
        fallback_lines.append(f"Alert: {len(over_promised)} shelter request(s) are over-allocated and need redirection.")
    if active_claims:
        fallback_lines.append(f"{len(active_claims)} active pickup(s) currently in transit.")

    advice = " ".join(fallback_lines)
    engine = "aws-route-optimizer"

    if m.BEDROCK_MODEL_ID:
        try:
            context_payload = {
                "volunteer": volunteer or "Coordinator",
                "top_routes": routes[:3],
                "over_promised_count": len(over_promised),
                "active_claims_count": len(active_claims),
                "question": clean_prompt or "Suggest the best multi-stop dispatch route to minimize volunteer trips.",
            }
            resp = _bedrock_client().converse(
                modelId=m.BEDROCK_MODEL_ID,
                messages=[{
                    "role": "user",
                    "content": [{
                        "text": (
                            "You are the WarmthBridge AWS AI Dispatch Assistant. "
                            "Be concise (2-3 sentences max) and specific using only the JSON context:\n"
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
        "best_route": best,
        "routes": routes[:5],
    }
