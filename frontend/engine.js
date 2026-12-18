// Local demo engine & client-side route intelligence: mirrors AWS Lambda + DynamoDB + S3 + Bedrock + Location rules.
window.LocalEngine = (() => {
  const KEY = "warmth_bridge_v3";
  const DEFAULT_VOLUNTEERS = ["Asha", "Sanjana", "Satwika", "Hima"];

  const SEED = {
    points: [
      { point_id: "cp_01", name: "Community Hall Centre", lat: 12.9716, lng: 77.5946 },
      { point_id: "cp_02", name: "Temple Annex Centre", lat: 12.9825, lng: 77.6081 },
      { point_id: "cp_03", name: "College Main Gate Centre", lat: 12.9612, lng: 77.6387 }
    ],
    shelters: [
      { shelter_id: "sh_01", name: "Night Shelter, Gandhi Nagar", lat: 12.9784, lng: 77.5762 },
      { shelter_id: "sh_02", name: "Govt Hospital Gate Shelter", lat: 12.9592, lng: 77.5855 },
      { shelter_id: "sh_03", name: "Railway Station Camp", lat: 12.9767, lng: 77.5713 }
    ],
    bundles: [
      { bundle_id: "b_01", point_id: "cp_01", item_type: "blanket", qty: 12 },
      { bundle_id: "b_02", point_id: "cp_01", item_type: "jacket", qty: 5 },
      { bundle_id: "b_03", point_id: "cp_02", item_type: "blanket", qty: 20 },
      { bundle_id: "b_04", point_id: "cp_02", item_type: "blanket", qty: 8 },
      { bundle_id: "b_05", point_id: "cp_03", item_type: "jacket", qty: 10 },
      { bundle_id: "b_06", point_id: "cp_03", item_type: "blanket", qty: 15 }
    ],
    requests: [
      { request_id: "r_01", shelter_id: "sh_01", item_type: "blanket", qty_needed: 25 },
      { request_id: "r_02", shelter_id: "sh_01", item_type: "jacket", qty_needed: 10 },
      { request_id: "r_03", shelter_id: "sh_02", item_type: "blanket", qty_needed: 30 },
      { request_id: "r_04", shelter_id: "sh_03", item_type: "jacket", qty_needed: 8 }
    ]
  };

  const ttlMs = () => {
    const mins = Number((window.APP_CONFIG && window.APP_CONFIG.CLAIM_TTL_MINUTES) || 0);
    return mins > 0 ? mins * 60000 : 0;
  };
  const err = (code, message) => Object.assign(new Error(message), { code });
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  const open = (r) => Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);

  function haversineKm(lat1, lng1, lat2, lng2) {
    const r = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return Number((2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
  }

  function ensureVolunteers(s) {
    const list = Array.isArray(s.volunteers) ? s.volunteers : [];
    const seen = new Set();
    const clean = [];
    const add = (name, created_at = 0) => {
      const trimmed = String(name || "").trim().slice(0, 30);
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      clean.push({ name: trimmed, created_at });
    };
    list.forEach((v) => add(typeof v === "string" ? v : v && v.name, v && v.created_at ? v.created_at : 0));
    (s.claims || []).forEach((c) => add(c.volunteer, c.created_at || 0));
    DEFAULT_VOLUNTEERS.forEach((v) => add(v, 0));
    s.volunteers = clean;
  }

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.bundles)) {
        ensureVolunteers(s);
        return s;
      }
    } catch {}
    const s = JSON.parse(JSON.stringify(SEED));
    s.bundles.forEach((b) => Object.assign(b, { status: "AVAILABLE", claimed_by: null, claim_expires_at: null, version: 1 }));
    s.requests.forEach((r) => Object.assign(r, { qty_allocated: 0, qty_delivered: 0, qty_open: r.qty_needed, version: 1, changed_at: null }));
    s.claims = [];
    s.volunteers = DEFAULT_VOLUNTEERS.map((name, i) => ({ name, created_at: DEFAULT_VOLUNTEERS.length - i }));
    return s;
  }

  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));

  function revert(s, c, status) {
    const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
    const r = s.requests.find((x) => x.request_id === c.request_id);
    c.status = status;
    if (b && b.status === "CLAIMED") {
      Object.assign(b, { status: "AVAILABLE", claimed_by: null, claim_expires_at: null, claim_id: null, version: b.version + 1 });
    }
    if (r) {
      r.qty_allocated = Math.max(0, r.qty_allocated - c.qty);
      r.qty_open = open(r);
    }
  }

  function expire(s) {
    const ttl = ttlMs();
    if (!ttl) return;
    const now = Date.now();
    s.claims.filter((c) => c.status === "CLAIMED" && c.expires_at && c.expires_at < now).forEach((c) => revert(s, c, "EXPIRED"));
  }

  function mine(s, claim_id, volunteer, what) {
    const c = s.claims.find((x) => x.claim_id === claim_id);
    if (!c || c.status !== "CLAIMED" || (volunteer && !same(c.volunteer, volunteer))) {
      throw err("INVALID", `This pickup cannot be ${what} right now.`);
    }
    return c;
  }

  function computeBestRoutes(s) {
    const points = new Map((s.points || []).map((p) => [p.point_id, p]));
    const shelters = new Map((s.shelters || []).map((sh) => [sh.shelter_id, sh]));
    const avail = new Map();

    (s.bundles || []).forEach((b) => {
      if (b.status !== "AVAILABLE" || Number(b.qty) <= 0) return;
      const key = `${b.point_id}::${b.item_type}`;
      avail.set(key, (avail.get(key) || 0) + Number(b.qty));
    });

    const recommendations = [];
    (s.requests || []).forEach((req) => {
      const need = Math.max(0, open(req));
      if (need <= 0) return;
      const sh = shelters.get(req.shelter_id);
      if (!sh) return;

      const centres = [];
      avail.forEach((qty, key) => {
        const [pid, itype] = key.split("::");
        if (itype !== req.item_type || qty <= 0) return;
        const p = points.get(pid);
        if (!p) return;
        centres.push({
          point_id: pid,
          point_name: p.name,
          available: qty,
          lat: p.lat,
          lng: p.lng,
          dist_to_shelter: haversineKm(p.lat, p.lng, sh.lat, sh.lng)
        });
      });

      if (!centres.length) return;
      centres.sort((a, b) => a.dist_to_shelter - b.dist_to_shelter);

      const singleFull = centres.find((c) => c.available >= need);
      if (singleFull) {
        recommendations.push({
          request_id: req.request_id,
          request_version: req.version,
          shelter_id: sh.shelter_id,
          shelter_name: sh.name,
          item_type: req.item_type,
          total_qty: need,
          trips_saved: 0,
          total_km: singleFull.dist_to_shelter,
          stops: [{ point_id: singleFull.point_id, point_name: singleFull.point_name, qty: need }],
          summary: `${singleFull.point_name} (${need} ${req.item_type}s) → ${sh.name} (~${singleFull.dist_to_shelter} km)`
        });
        return;
      }

      let remaining = need;
      const chosen = [];
      for (const c of centres) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, c.available);
        chosen.push({ centre: c, qty: take });
        remaining -= take;
      }
      if (!chosen.length) return;

      let totalKm = 0;
      for (let i = 0; i < chosen.length - 1; i++) {
        totalKm += haversineKm(
          chosen[i].centre.lat,
          chosen[i].centre.lng,
          chosen[i + 1].centre.lat,
          chosen[i + 1].centre.lng
        );
      }
      const last = chosen[chosen.length - 1].centre;
      totalKm = Number((totalKm + last.dist_to_shelter).toFixed(1));
      const totalPicked = chosen.reduce((sum, x) => sum + x.qty, 0);
      const tripsSaved = Math.max(0, chosen.length - 1);
      const stopsText = chosen.map((x) => `${x.centre.point_name} (${x.qty})`).join(" + ");

      recommendations.push({
        request_id: req.request_id,
        request_version: req.version,
        shelter_id: sh.shelter_id,
        shelter_name: sh.name,
        item_type: req.item_type,
        total_qty: totalPicked,
        trips_saved: tripsSaved,
        total_km: totalKm,
        stops: chosen.map((x) => ({ point_id: x.centre.point_id, point_name: x.centre.point_name, qty: x.qty })),
        summary: `${stopsText} → ${sh.name} (saves ${tripsSaved} trip${tripsSaved === 1 ? "" : "s"}, ~${totalKm} km)`
      });
    });

    recommendations.sort((a, b) => (b.trips_saved - a.trips_saved) || (b.total_qty - a.total_qty) || (a.total_km - b.total_km));
    return recommendations;
  }

  function buildAgentReply(s, prompt, volunteer) {
    const routes = computeBestRoutes(s);
    const best = routes[0] || null;
    const overPromised = (s.requests || []).filter((r) => open(r) < 0);
    const activeClaims = (s.claims || []).filter((c) => c.status === "CLAIMED");
    const q = String(prompt || "").trim().toLowerCase();

    const parts = [];
    if (q.includes("urgent") || q.includes("need") || q.includes("shelter")) {
      const urgent = [...(s.requests || [])]
        .filter((r) => open(r) > 0)
        .sort((a, b) => open(b) - open(a))[0];
      if (urgent) {
        const sh = (s.shelters || []).find((x) => x.shelter_id === urgent.shelter_id);
        parts.push(`Highest open need: ${sh ? sh.name : urgent.shelter_id} still needs ${open(urgent)} ${urgent.item_type}s.`);
      }
    } else if (q.includes("volunteer") || q.includes("load") || q.includes("who")) {
      const counts = {};
      activeClaims.forEach((c) => {
        counts[c.volunteer] = (counts[c.volunteer] || 0) + 1;
      });
      const idle = (s.volunteers || []).filter((v) => !counts[v.name]).map((v) => v.name);
      parts.push(
        idle.length
          ? `Available volunteers ready for dispatch: ${idle.slice(0, 4).join(", ")}.`
          : `All listed volunteers currently have active routes.`
      );
    }

    if (best) {
      parts.push(`Best route for ${volunteer || "next volunteer"}: ${best.summary}.`);
    } else {
      parts.push("All open shelter requests are covered or waiting for fresh centre stock.");
    }

    if (overPromised.length) {
      parts.push(`Heads up: ${overPromised.length} shelter request(s) are over-promised and need redirection.`);
    }

    return {
      engine: "aws-route-optimizer",
      advice: parts.join(" "),
      best_route: best,
      routes: routes.slice(0, 5)
    };
  }

  return {
    computeBestRoutes,
    buildAgentReply,

    async getState() {
      const s = load();
      expire(s);
      save(s);
      return JSON.parse(JSON.stringify(s));
    },

    async claim({ bundle_id, point_id, item_type, qty, request_id, volunteer, expected_request_version }) {
      volunteer = String(volunteer || "").trim().slice(0, 30);
      if (!volunteer) throw err("INVALID", "Select or enter a volunteer name first.");

      const s = load();
      expire(s);
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!r) throw err("NOT_FOUND", "Shelter request not found.");

      let targetPointId = point_id;
      let targetItemType = item_type;
      let takeQty = qty !== undefined && qty !== null ? Number(qty) : null;

      if (bundle_id && !targetPointId) {
        const b = s.bundles.find((x) => x.bundle_id === bundle_id);
        if (!b) throw err("NOT_FOUND", "Stock item not found.");
        if (b.status !== "AVAILABLE") {
          save(s);
          throw err("BUNDLE_TAKEN", `Already assigned to ${b.claimed_by || "another volunteer"}.`);
        }
        targetPointId = b.point_id;
        targetItemType = b.item_type;
        if (takeQty === null) takeQty = Number(b.qty);
      }

      if (!targetPointId || !["blanket", "jacket"].includes(targetItemType) || !Number.isInteger(takeQty) || takeQty <= 0) {
        throw err("INVALID", "Enter a valid quantity (1 or more).");
      }
      if (targetItemType !== r.item_type) {
        throw err("MISMATCH", "Item type does not match the shelter request.");
      }

      const candidates = s.bundles
        .filter((b) => b.point_id === targetPointId && b.item_type === targetItemType && b.status === "AVAILABLE" && Number(b.qty) > 0)
        .sort((a, b) => (a.bundle_id === bundle_id ? -1 : b.bundle_id === bundle_id ? 1 : b.qty - a.qty));

      const totalAvail = candidates.reduce((sum, b) => sum + Number(b.qty), 0);
      if (totalAvail < takeQty) {
        throw err("INSUFFICIENT_STOCK", `Only ${totalAvail} ${targetItemType}s available at this centre.`);
      }
      if (r.version !== expected_request_version) {
        save(s);
        throw err("REQUEST_CHANGED", "This shelter updated its request. Review the updated numbers and try again.");
      }
      if (open(r) < takeQty) {
        save(s);
        throw err("REQUEST_FULL", `This shelter only needs ${open(r)} more. Reduce pickup quantity.`);
      }

      const now = Date.now();
      const ttl = ttlMs();
      const claimId = "c_" + now + Math.floor(Math.random() * 1000);
      let targetBundleId = null;

      if (Number(candidates[0].qty) === takeQty) {
        targetBundleId = candidates[0].bundle_id;
        Object.assign(candidates[0], {
          status: "CLAIMED",
          claimed_by: volunteer,
          claim_id: claimId,
          claim_expires_at: ttl ? now + ttl : null,
          version: candidates[0].version + 1
        });
      } else {
        let remaining = takeQty;
        for (const src of candidates) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, Number(src.qty));
          remaining -= take;
          src.qty = Number(src.qty) - take;
          src.version += 1;
          if (src.qty === 0) {
            src.status = "CONSUMED";
          }
        }
        s.bundles = s.bundles.filter((b) => b.status !== "CONSUMED");
        targetBundleId = "b_" + now + Math.floor(Math.random() * 1000);
        s.bundles.push({
          bundle_id: targetBundleId,
          point_id: targetPointId,
          item_type: targetItemType,
          qty: takeQty,
          status: "CLAIMED",
          claimed_by: volunteer,
          claim_id: claimId,
          claim_expires_at: ttl ? now + ttl : null,
          version: 1
        });
      }

      const claim = {
        claim_id: claimId,
        bundle_id: targetBundleId,
        point_id: targetPointId,
        item_type: targetItemType,
        request_id,
        volunteer,
        qty: takeQty,
        status: "CLAIMED",
        created_at: now,
        expires_at: ttl ? now + ttl : null
      };
      r.qty_allocated += takeQty;
      r.qty_open = open(r);
      s.claims.unshift(claim);
      ensureVolunteers(s);
      save(s);
      return claim;
    },

    async release({ claim_id, volunteer }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "returned");
      revert(s, c, "RELEASED");
      save(s);
      return c;
    },

    async redirect({ claim_id, volunteer, new_request_id, expected_request_version }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "redirected");
      const old = s.requests.find((x) => x.request_id === c.request_id);
      const nw = s.requests.find((x) => x.request_id === new_request_id);
      if (!nw || nw === old) throw err("INVALID", "Pick a different shelter.");
      if (nw.item_type !== old.item_type) throw err("MISMATCH", "That shelter requested a different item type.");
      if (nw.version !== expected_request_version) {
        throw err("REQUEST_CHANGED", "That shelter updated its request. Review the updated numbers and confirm.");
      }
      if (open(nw) < c.qty) throw err("REQUEST_FULL", "That shelter does not need that many more.");
      old.qty_allocated = Math.max(0, old.qty_allocated - c.qty);
      old.qty_open = open(old);
      nw.qty_allocated += c.qty;
      nw.qty_open = open(nw);
      c.request_id = nw.request_id;
      save(s);
      return c;
    },

    async deliver({ claim_id, volunteer, photo_url }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "marked delivered");
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      c.status = "DELIVERED";
      if (photo_url) c.photo_url = photo_url;
      if (b) {
        b.status = "DELIVERED";
        b.version += 1;
      }
      if (r) r.qty_delivered += c.qty;
      save(s);
      return c;
    },

    async updateRequest({ request_id, qty_needed }) {
      const s = load();
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!r || !Number.isInteger(qty_needed) || qty_needed < 0) {
        throw err("INVALID", "Enter a whole number, 0 or more.");
      }
      r.qty_needed = qty_needed;
      r.qty_open = open(r);
      r.version += 1;
      r.changed_at = Date.now();
      save(s);
      return r;
    },

    async addRequest({ shelter_id, item_type, qty_needed }) {
      const s = load();
      if (!s.shelters.find((sh) => sh.shelter_id === shelter_id) || !["blanket", "jacket"].includes(item_type) || !Number.isInteger(qty_needed) || qty_needed <= 0) {
        throw err("INVALID", "Pick a shelter, item type, and whole number above 0.");
      }
      const existing = s.requests.find((r) => r.shelter_id === shelter_id && r.item_type === item_type);
      if (existing) {
        existing.qty_needed = qty_needed;
        existing.qty_open = open(existing);
        existing.version += 1;
        existing.changed_at = Date.now();
        save(s);
        return existing;
      }
      const req = {
        request_id: "r_" + Date.now(),
        shelter_id,
        item_type,
        qty_needed,
        qty_allocated: 0,
        qty_delivered: 0,
        qty_open: qty_needed,
        version: 1,
        changed_at: Date.now()
      };
      s.requests.push(req);
      save(s);
      return req;
    },

    async addBundle({ point_id, item_type, qty }) {
      const s = load();
      if (!s.points.find((p) => p.point_id === point_id) || !["blanket", "jacket"].includes(item_type) || !Number.isInteger(qty) || qty <= 0) {
        throw err("INVALID", "Pick a centre, item type, and whole number above 0.");
      }
      const existing = s.bundles.find((b) => b.point_id === point_id && b.item_type === item_type && b.status === "AVAILABLE");
      if (existing) {
        existing.qty += qty;
        existing.version += 1;
        save(s);
        return existing;
      }
      const item = {
        bundle_id: "b_" + Date.now(),
        point_id,
        item_type,
        qty,
        status: "AVAILABLE",
        claimed_by: null,
        claim_expires_at: null,
        version: 1
      };
      s.bundles.push(item);
      save(s);
      return item;
    },

    async addVolunteer({ name }) {
      const clean = String(name || "").trim().slice(0, 30);
      if (!clean) throw err("INVALID", "Enter a volunteer name.");
      const s = load();
      ensureVolunteers(s);
      const dup = s.volunteers.find((v) => same(v.name, clean));
      if (dup) {
        return { name: dup.name, already_exists: true };
      }
      const entry = { name: clean, created_at: Date.now() };
      s.volunteers.unshift(entry);
      save(s);
      return { name: clean, already_exists: false };
    },

    async updateVolunteerLocation({ volunteer, lat, lng, claim_id }) {
      const s = load();
      let updated = 0;
      s.claims.forEach((c) => {
        if (c.status === "CLAIMED" && same(c.volunteer, volunteer) && (!claim_id || c.claim_id === claim_id)) {
          c.volunteer_lat = lat;
          c.volunteer_lng = lng;
          c.location_updated_at = Date.now();
          updated++;
        }
      });
      save(s);
      return { volunteer, lat, lng, updated_claims: updated };
    },

    async agentRecommend({ prompt, volunteer }) {
      const s = load();
      return buildAgentReply(s, prompt, volunteer);
    },

    async reset() {
      localStorage.removeItem(KEY);
    }
  };
})();
