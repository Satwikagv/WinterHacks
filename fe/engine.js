// Local demo engine: mirrors AWS Lambda + DynamoDB + S3 + Auth + Weather rules.
window.LocalEngine = (() => {
  const KEY = "blanket_run_v7";
  const DEFAULT_VOLUNTEERS = ["Asha", "Sanjana", "Satwika", "Hima", "Ramya"];
  const ITEM_TYPES = ["blanket", "jacket", "soup", "food"];

  const DEMO_ACCOUNTS = [
    { email: "coordinator@blanketrun.org", password: "admin123", name: "Administrator", role: "admin", shelter_id: null },
    { email: "asha@blanketrun.org", password: "pass123", name: "Asha", role: "volunteer", shelter_id: null },
    { email: "ramya@blanketrun.org", password: "pass123", name: "Ramya", role: "volunteer", shelter_id: null },
    { email: "shelter@blanketrun.org", password: "pass123", name: "Night Shelter, Gandhi Nagar", role: "shelter", shelter_id: "sh_01" },
    { email: "shelter1@blanketrun.org", password: "pass123", name: "Night Shelter, Gandhi Nagar", role: "shelter", shelter_id: "sh_01" },
    { email: "shelter2@blanketrun.org", password: "pass123", name: "Govt Hospital Gate Shelter", role: "shelter", shelter_id: "sh_02" },
    { email: "shelter3@blanketrun.org", password: "pass123", name: "Railway Station Camp", role: "shelter", shelter_id: "sh_03" },
    { email: "shelter4@blanketrun.org", password: "pass123", name: "Old Bus Stand Shelter", role: "shelter", shelter_id: "sh_04" },
    { email: "shelter5@blanketrun.org", password: "pass123", name: "Market Yard Night Camp", role: "shelter", shelter_id: "sh_05" }
  ];

  const SEED = {
    points: [
      { point_id: "cp_01", name: "Community Hall Centre", lat: 12.9716, lng: 77.5946 },
      { point_id: "cp_02", name: "Temple Annex Centre", lat: 12.9825, lng: 77.6081 },
      { point_id: "cp_03", name: "College Main Gate Centre", lat: 12.9612, lng: 77.6387 },
      { point_id: "cp_04", name: "City Library Depot", lat: 12.9538, lng: 77.5682 }
    ],
    shelters: [
      { shelter_id: "sh_01", name: "Night Shelter, Gandhi Nagar", lat: 12.9784, lng: 77.5762 },
      { shelter_id: "sh_02", name: "Govt Hospital Gate Shelter", lat: 12.9592, lng: 77.5855 },
      { shelter_id: "sh_03", name: "Railway Station Camp", lat: 12.9767, lng: 77.5713 },
      { shelter_id: "sh_04", name: "Old Bus Stand Shelter", lat: 12.9685, lng: 77.6194 },
      { shelter_id: "sh_05", name: "Market Yard Night Camp", lat: 12.9489, lng: 77.5968 }
    ],
    bundles: [
      { bundle_id: "b_01", point_id: "cp_01", item_type: "blanket", qty: 24 },
      { bundle_id: "b_02", point_id: "cp_01", item_type: "soup", qty: 40 },
      { bundle_id: "b_03", point_id: "cp_01", item_type: "food", qty: 30 },
      { bundle_id: "b_04", point_id: "cp_02", item_type: "blanket", qty: 30 },
      { bundle_id: "b_05", point_id: "cp_02", item_type: "jacket", qty: 14 },
      { bundle_id: "b_06", point_id: "cp_02", item_type: "soup", qty: 25 },
      { bundle_id: "b_07", point_id: "cp_03", item_type: "jacket", qty: 16 },
      { bundle_id: "b_08", point_id: "cp_03", item_type: "blanket", qty: 22 },
      { bundle_id: "b_09", point_id: "cp_03", item_type: "food", qty: 35 },
      { bundle_id: "b_10", point_id: "cp_04", item_type: "blanket", qty: 18 },
      { bundle_id: "b_11", point_id: "cp_04", item_type: "jacket", qty: 12 },
      { bundle_id: "b_12", point_id: "cp_04", item_type: "soup", qty: 30 }
    ],
    requests: [
      { request_id: "r_01", shelter_id: "sh_01", item_type: "blanket", qty_needed: 25 },
      { request_id: "r_02", shelter_id: "sh_01", item_type: "soup", qty_needed: 30 },
      { request_id: "r_03", shelter_id: "sh_02", item_type: "blanket", qty_needed: 30 },
      { request_id: "r_04", shelter_id: "sh_02", item_type: "food", qty_needed: 25 },
      { request_id: "r_05", shelter_id: "sh_03", item_type: "jacket", qty_needed: 12 },
      { request_id: "r_06", shelter_id: "sh_03", item_type: "soup", qty_needed: 20 },
      { request_id: "r_07", shelter_id: "sh_04", item_type: "blanket", qty_needed: 20 },
      { request_id: "r_08", shelter_id: "sh_05", item_type: "food", qty_needed: 20 },
      { request_id: "r_09", shelter_id: "sh_05", item_type: "jacket", qty_needed: 10 }
    ]
  };

  const WMO_LABELS = {
    0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Foggy", 48: "Mist / Fog", 51: "Light drizzle", 53: "Drizzle", 55: "Dense drizzle",
    56: "Freezing drizzle", 57: "Dense freezing drizzle",
    61: "Light rain", 63: "Moderate rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Heavy freezing rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
    80: "Light showers", 81: "Rain showers", 82: "Heavy showers",
    85: "Snow showers", 86: "Heavy snow showers",
    95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Severe thunderstorm"
  };

  let weatherCache = { ts: 0, data: null };
  const err = (code, message) => Object.assign(new Error(message), { code });
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  const open = (r) => Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
  const uid = (prefix) => `${prefix}_${typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)}`;

  function haversineKm(lat1, lng1, lat2, lng2) {
    const r = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return Number((2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
  }

  function ensureMeta(s) {
    if (!Array.isArray(s.accounts)) s.accounts = DEMO_ACCOUNTS.map((a) => ({ ...a }));
    const list = Array.isArray(s.volunteers) ? s.volunteers : [];
    const seen = new Set();
    const clean = [];
    const add = (entry) => {
      const name = typeof entry === "string" ? entry : entry && entry.name;
      const trimmed = String(name || "").trim().slice(0, 30);
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const acct = s.accounts.find((a) => a.role === "volunteer" && same(a.name, trimmed));
      const out = {
        volunteer_id: (entry && entry.volunteer_id) || "v_" + key,
        name: trimmed,
        created_at: (entry && entry.created_at) || 0,
        has_account: Boolean(acct || (entry && entry.email)),
        email: (acct && acct.email) || (entry && entry.email) || ""
      };
      if (entry && typeof entry.lat === "number" && typeof entry.lng === "number") {
        out.lat = entry.lat; out.lng = entry.lng;
        out.location_updated_at = entry.location_updated_at || Date.now();
      }
      clean.push(out);
    };
    list.forEach(add);
    (s.claims || []).forEach((c) => {
      if (["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)) add({ name: c.volunteer, created_at: c.created_at || 0 });
    });
    s.volunteers = clean;
  }

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.bundles)) {
        ensureMeta(s);
        return s;
      }
    } catch {}
    const s = JSON.parse(JSON.stringify(SEED));
    s.bundles.forEach((b) => Object.assign(b, { status: "AVAILABLE", claimed_by: null, claim_expires_at: null, version: 1 }));
    s.requests.forEach((r) => Object.assign(r, { qty_allocated: 0, qty_delivered: 0, qty_open: r.qty_needed, version: 1, changed_at: null }));
    s.claims = [];
    s.accounts = DEMO_ACCOUNTS.map((a) => ({ ...a }));
    s.volunteers = DEFAULT_VOLUNTEERS.map((name, i) => ({ name, created_at: DEFAULT_VOLUNTEERS.length - i }));
    ensureMeta(s);
    return s;
  }

  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));

  async function fetchWeather() {
    const now = Date.now();
    if (weatherCache.data && now - weatherCache.ts < 600000) return weatherCache.data;
    try {
      const res = await fetch(
        "https://api.open-meteo.com/v1/forecast?latitude=12.9716&longitude=77.5946&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code&daily=temperature_2m_min&timezone=Asia%2FKolkata"
      );
      if (!res.ok) throw new Error("weather fetch failed");
      const data = await res.json();
      const cur = data.current || {};
      const temp = Number(cur.temperature_2m);
      const feels = Number(cur.apparent_temperature ?? temp);
      const precip = Number(cur.precipitation || 0);
      const low = Number(((data.daily && data.daily.temperature_2m_min) || [temp])[0]);
      const cond = WMO_LABELS[Number(cur.weather_code || 0)] || "Fair";
      let alert_level = "normal";
      let alert_text = `Mild evening (low ${Math.round(low)}°C) — focus on open shelter gaps.`;
      if (precip >= 0.5) {
        alert_level = "rain";
        alert_text = "Rain detected — protect blankets and prioritize covered shelters.";
      } else if (low <= 13 || temp <= 14) {
        alert_level = "cold";
        alert_text = `Cold night alert (low ${Math.round(low)}°C) — prioritize blankets & jackets tonight.`;
      } else if (low <= 17.5 || temp <= 18) {
        alert_level = "chilly";
        alert_text = `Chilly evening (low ${Math.round(low)}°C) — keep hot soup & blanket runs steady.`;
      }
      const w = { city: "Bengaluru", temp_c: Number(temp.toFixed(1)), feels_like_c: Number(feels.toFixed(1)), tonight_low_c: Number(low.toFixed(1)), precip_mm: precip, condition: cond, alert_level, alert_text, live: true };
      weatherCache = { ts: now, data: w };
      return w;
    } catch {
      return { city: "Bengaluru", live: false, condition: "Offline", alert_level: "normal", alert_text: "Weather feed offline — checking live shelter needs." };
    }
  }

  function buildAgentReply(s, prompt, weather) {
    const q = String(prompt || "").trim().toLowerCase();
    const shelters = new Map((s.shelters || []).map((x) => [x.shelter_id, x]));
    const avail = { blanket: 0, jacket: 0, soup: 0, food: 0 };
    (s.bundles || []).forEach((b) => { if (b.status === "AVAILABLE" && avail[b.item_type] !== undefined) avail[b.item_type] += Number(b.qty || 0); });
    const openByType = { blanket: 0, jacket: 0, soup: 0, food: 0 };
    const openReqs = [];
    (s.requests || []).forEach((r) => {
      const need = Math.max(0, open(r));
      if (openByType[r.item_type] !== undefined) openByType[r.item_type] += need;
      if (need > 0) openReqs.push({ need, r });
    });
    openReqs.sort((a, b) => b.need - a.need);
    const active = (s.claims || []).filter((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status));
    const delivered = (s.claims || []).filter((c) => c.status === "DELIVERED");
    const totalDel = delivered.reduce((sum, c) => sum + Number(c.qty || 0), 0);
    const busy = new Set(active.map((c) => String(c.volunteer || "").toLowerCase()));
    const freeVols = (s.volunteers || []).filter((v) => !busy.has(String(v.name || "").toLowerCase()));

    let advice = "";
    if (/weather|temp|cold|rain|climate|tonight|degree/.test(q)) {
      advice = weather && weather.live
        ? `${weather.city} is ${weather.temp_c}°C (${weather.condition}, feels like ${weather.feels_like_c}°C). Tonight's low is ${weather.tonight_low_c}°C. ${weather.alert_text}`
        : "Live Bengaluru weather isn't reachable right now — check open shelter needs directly.";
    } else if (/nearest|closest|free|who|available/.test(q)) {
      if (!freeVols.length) advice = `All volunteers are currently on runs (${active.length} active).`;
      else if (openReqs.length) {
        const sh = shelters.get(openReqs[0].r.shelter_id);
        const withGps = freeVols.filter((v) => typeof v.lat === "number" && typeof v.lng === "number" && sh);
        if (withGps.length) {
          withGps.sort((a, b) => haversineKm(a.lat, a.lng, sh.lat, sh.lng) - haversineKm(b.lat, b.lng, sh.lat, sh.lng));
          const best = withGps[0];
          advice = `Closest free volunteer to ${sh.name}: ${best.name} (~${haversineKm(best.lat, best.lng, sh.lat, sh.lng)} km away). ${freeVols.length} free total.`;
        } else {
          advice = `Available volunteers right now: ${freeVols.slice(0, 4).map((v) => v.name).join(", ")} (${freeVols.length} free). Ask them to share GPS to sort by distance to ${sh ? sh.name : "shelters"}.`;
        }
      } else advice = `All needs covered. Free volunteers: ${freeVols.map((v) => v.name).join(", ")}.`;
    } else if (/stock|enough|short|inventory|blanket|jacket|soup|food/.test(q)) {
      const parts = [], shorts = [];
      ITEM_TYPES.forEach((t) => {
        if (!avail[t] && !openByType[t]) return;
        if (avail[t] < openByType[t]) shorts.push(`${t}s (short by ${openByType[t] - avail[t]})`);
        parts.push(`${t}s: ${avail[t]} stock / ${openByType[t]} open`);
      });
      advice = shorts.length
        ? `Shortfall flagged for ${shorts.join(", ")}. ${parts.join(" · ")}.`
        : `Stock covers all open needs. ${parts.join(" · ")}.`;
    } else if (/deliver|summary|done|recent|status|progress|how many/.test(q)) {
      advice = `${totalDel} items delivered total, ${active.length} runs in transit, and ${openReqs.reduce((s0, x) => s0 + x.need, 0)} open across ${openReqs.length} request(s).`;
    } else if (/urgent|need|shelter|priority|first/.test(q)) {
      advice = openReqs.length
        ? `Most urgent open needs: ${openReqs.slice(0, 3).map((x) => `${(shelters.get(x.r.shelter_id) || {}).name || x.r.shelter_id} (${x.need} ${x.r.item_type}s)`).join(", ")}.`
        : "Every shelter request is fully allocated or delivered.";
    } else {
      const top = openReqs[0];
      advice = top
        ? `Top need: ${(shelters.get(top.r.shelter_id) || {}).name || top.r.shelter_id} needs ${top.need} ${top.r.item_type}s. ${active.length} active run(s), ${freeVols.length} volunteer(s) free.`
        : `All shelter requests are covered. ${freeVols.length} volunteer(s) free.`;
    }
    return { engine: "night-assistant-local", advice, weather: weather || null };
  }

  return {
    fetchWeather,
    buildAgentReply,
    async getState() { const s = load(); save(s); return JSON.parse(JSON.stringify(s)); },
    async login({ email, password }) {
      const s = load();
      const em = String(email || "").trim().toLowerCase();
      const acct = s.accounts.find((a) => a.email === em && a.password === password);
      if (!acct) throw err("BAD_CREDENTIALS", "Incorrect email or password.");
      const user = { email: acct.email, name: acct.name, role: acct.role, shelter_id: acct.shelter_id || null };
      return { token: "local_" + btoa(em), user };
    },
    async register({ email, password, name, role, shelter_id }) {
      const s = load();
      const em = String(email || "").trim().toLowerCase();
      const cleanName = String(name || "").trim().slice(0, 40);
      const cleanRole = String(role || "volunteer").trim().toLowerCase();
      if (!em.includes("@")) throw err("INVALID", "Enter a valid email address.");
      if (String(password || "").length < 6) throw err("INVALID", "Password must be at least 6 characters.");
      if (!cleanName) throw err("INVALID", "Enter your full name.");
      if (!["admin", "volunteer", "shelter"].includes(cleanRole)) throw err("INVALID", "Invalid role selected.");
      let resolvedShelterId = null;
      let resolvedName = cleanName;
      if (cleanRole === "shelter") {
        resolvedShelterId = String(shelter_id || "").trim();
        const sh = s.shelters.find((x) => x.shelter_id === resolvedShelterId);
        if (!sh) throw err("INVALID", "Select a valid shelter for this account.");
        if (["shelter", "manager"].includes(resolvedName.toLowerCase())) resolvedName = sh.name;
      }
      if (s.accounts.some((a) => a.email === em)) throw err("EMAIL_EXISTS", "Email already exists.");
      const acct = { email: em, password, name: resolvedName, role: cleanRole, shelter_id: resolvedShelterId };
      s.accounts.push(acct);
      if (acct.role === "volunteer" && !s.volunteers.some((v) => same(v.name, resolvedName))) {
        s.volunteers.unshift({ volunteer_id: uid("v"), name: resolvedName, email: em, has_account: true, created_at: Date.now() });
      }
      save(s);
      return { token: "local_" + btoa(em), user: { email: em, name: acct.name, role: acct.role, shelter_id: acct.shelter_id } };
    },
    async addPoint({ name, lat, lng }) {
      const s = load();
      const clean = String(name || "").trim().slice(0, 60);
      if (!clean) throw err("INVALID", "Enter a centre name.");
      if (s.points.some((p) => same(p.name, clean))) throw err("DUPLICATE", "A collection centre with this name already exists.");
      const nLat = Number(lat);
      const nLng = Number(lng);
      const item = {
        point_id: uid("cp"),
        name: clean,
        lat: Number.isFinite(nLat) && nLat >= -90 && nLat <= 90 ? nLat : 12.9716,
        lng: Number.isFinite(nLng) && nLng >= -180 && nLng <= 180 ? nLng : 77.5946
      };
      s.points.push(item); save(s); return item;
    },
    async renamePoint({ point_id, name }) {
      const s = load();
      const clean = String(name || "").trim().slice(0, 60);
      if (!clean) throw err("INVALID", "Enter a centre name.");
      const p = s.points.find((x) => x.point_id === point_id);
      if (!p) throw err("NOT_FOUND", "Centre not found.");
      if (s.points.some((x) => x.point_id !== point_id && same(x.name, clean))) throw err("DUPLICATE", "Another centre already uses this name.");
      p.name = clean; save(s); return p;
    },
    async claim({ bundle_id, point_id, item_type, qty, request_id, volunteer, expected_request_version }) {
      const s = load();
      const volName = String(volunteer || "").trim().slice(0, 30);
      if (!volName) throw err("INVALID", "Select a volunteer.");
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!r) throw err("NOT_FOUND", "Shelter request not found.");
      if (!point_id || !s.points.some((p) => p.point_id === point_id)) throw err("NOT_FOUND", "Collection centre not found.");
      if (!ITEM_TYPES.includes(item_type)) throw err("INVALID", "Invalid item type.");
      if (item_type !== r.item_type) throw err("MISMATCH", "Item type does not match the shelter request.");
      const takeQty = Number(qty);
      if (qty === "" || qty === null || qty === undefined || !Number.isInteger(takeQty) || takeQty <= 0) {
        throw err("INVALID", "Enter a whole number quantity (1 or more).");
      }
      if (r.version !== expected_request_version) throw err("REQUEST_CHANGED", "Shelter updated its request. Refresh and try again.");
      const cands = s.bundles
        .filter((b) => b.point_id === point_id && b.item_type === item_type && b.status === "AVAILABLE" && b.qty > 0)
        .sort((a, b) => (a.bundle_id === bundle_id ? -1 : b.bundle_id === bundle_id ? 1 : Number(b.qty) - Number(a.qty)));
      const total = cands.reduce((sum, b) => sum + Number(b.qty), 0);
      if (total < takeQty) throw err("INSUFFICIENT_STOCK", `Only ${total} available here.`);
      if (open(r) < takeQty) throw err("REQUEST_FULL", `Shelter only needs ${open(r)} more.`);
      const claimId = uid("c");
      let rem = takeQty;
      for (const b of cands) {
        if (rem <= 0) break;
        const tk = Math.min(rem, Number(b.qty));
        b.qty -= tk; rem -= tk;
      }
      s.bundles = s.bundles.filter((b) => b.status !== "AVAILABLE" || b.qty > 0);
      const bId = uid("b");
      s.bundles.push({ bundle_id: bId, point_id, item_type, qty: takeQty, status: "CLAIMED", claimed_by: volName, claim_id: claimId, version: 1 });
      r.qty_allocated += takeQty; r.qty_open = open(r);
      const c = { claim_id: claimId, bundle_id: bId, point_id, item_type, request_id, volunteer: volName, qty: takeQty, status: "CLAIMED", created_at: Date.now() };
      s.claims.unshift(c); save(s); return c;
    },
    async submitProof({ claim_id, volunteer, photo_url, lat, lng }) {
      const s = load();
      const c = s.claims.find((x) => x.claim_id === claim_id);
      if (!c || !["CLAIMED", "PROOF_SUBMITTED"].includes(c.status) || (volunteer && !same(c.volunteer, volunteer))) {
        throw err("INVALID", "Active dispatch not found for proof submission.");
      }
      if (!photo_url) throw err("INVALID", "Attach a delivery proof photo first.");
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      const sh = r && s.shelters.find((x) => x.shelter_id === r.shelter_id);
      c.status = "DELIVERED";
      c.confirmed_by = "photo";
      c.photo_url = photo_url;
      c.proof_submitted_at = Date.now();
      c.delivered_at = Date.now();
      if (typeof lat === "number" && typeof lng === "number") {
        c.proof_lat = lat; c.proof_lng = lng;
        if (sh) {
          c.proof_distance_km = haversineKm(lat, lng, sh.lat, sh.lng);
          c.location_verified = c.proof_distance_km <= 0.8;
        }
      }
      if (b) b.status = "DELIVERED";
      if (r) r.qty_delivered += c.qty;
      save(s); return c;
    },
    async rejectProof({ claim_id }) {
      const s = load();
      const c = s.claims.find((x) => x.claim_id === claim_id);
      if (!c || c.status !== "PROOF_SUBMITTED") throw err("INVALID", "No pending proof found for this dispatch.");
      c.status = "CLAIMED";
      delete c.photo_url;
      delete c.proof_submitted_at;
      delete c.proof_lat;
      delete c.proof_lng;
      delete c.proof_distance_km;
      delete c.location_verified;
      save(s); return c;
    },
    async release({ claim_id }) {
      const s = load();
      const c = s.claims.find((x) => x.claim_id === claim_id);
      if (!c || !["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)) throw err("INVALID", "Claim cannot be returned to stock.");
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      c.status = "RELEASED";
      if (b) {
        const mergeTarget = s.bundles.find((x) => x.bundle_id !== b.bundle_id && x.point_id === b.point_id && x.item_type === b.item_type && x.status === "AVAILABLE");
        if (mergeTarget) {
          mergeTarget.qty = Number(mergeTarget.qty || 0) + Number(b.qty || c.qty || 0);
          mergeTarget.version = Number(mergeTarget.version || 1) + 1;
          s.bundles = s.bundles.filter((x) => x.bundle_id !== b.bundle_id);
        } else {
          b.status = "AVAILABLE";
          b.claimed_by = null;
          b.claim_id = null;
          b.version = Number(b.version || 1) + 1;
        }
      }
      if (r) { r.qty_allocated = Math.max(0, r.qty_allocated - c.qty); r.qty_open = open(r); }
      save(s); return c;
    },
    async redirect({ claim_id, new_request_id, expected_request_version }) {
      const s = load();
      const c = s.claims.find((x) => x.claim_id === claim_id);
      if (!c || !["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)) throw err("INVALID", "This claim cannot be redirected.");
      const old = s.requests.find((x) => x.request_id === c.request_id);
      const nw = s.requests.find((x) => x.request_id === new_request_id);
      if (!old || !nw || nw.request_id === old.request_id) throw err("INVALID", "Pick a different shelter.");
      if (nw.item_type !== old.item_type) throw err("MISMATCH", "That shelter asked for a different item type.");
      if (nw.version !== expected_request_version) throw err("REQUEST_CHANGED", "Shelter updated its request.");
      if (open(nw) < c.qty) throw err("REQUEST_FULL", "Shelter doesn't need that many.");
      old.qty_allocated = Math.max(0, old.qty_allocated - c.qty); old.qty_open = open(old);
      nw.qty_allocated += c.qty; nw.qty_open = open(nw);
      c.request_id = nw.request_id;
      if (c.status === "PROOF_SUBMITTED") {
        c.status = "CLAIMED";
        delete c.photo_url;
        delete c.proof_submitted_at;
        delete c.proof_lat;
        delete c.proof_lng;
        delete c.proof_distance_km;
        delete c.location_verified;
      }
      save(s); return c;
    },
    async deliver({ claim_id, confirmed_by = "shelter", shelter_id = null }) {
      const s = load();
      const c = s.claims.find((x) => x.claim_id === claim_id);
      if (!c || !["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)) throw err("INVALID", "This dispatch cannot be marked delivered.");
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      if (shelter_id && (!r || r.shelter_id !== shelter_id)) throw err("FORBIDDEN", "This delivery is not assigned to your shelter.");
      c.status = "DELIVERED"; c.delivered_at = Date.now(); c.confirmed_by = confirmed_by;
      if (b) b.status = "DELIVERED";
      if (r) r.qty_delivered += c.qty;
      save(s); return c;
    },
    async updateRequest({ request_id, qty_needed }) {
      const s = load();
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!r) throw err("NOT_FOUND", "Request not found.");
      const n = Number(qty_needed);
      if (qty_needed === "" || qty_needed === null || qty_needed === undefined || !Number.isInteger(n) || n < 0) {
        throw err("INVALID", "Enter a whole number, 0 or more.");
      }
      if (n < r.qty_delivered) throw err("BELOW_DELIVERED", `Cannot reduce below ${r.qty_delivered} delivered.`);
      r.qty_needed = n; r.qty_open = open(r); r.version += 1; r.changed_at = Date.now();
      save(s); return r;
    },
    async addRequest({ shelter_id, item_type, qty_needed }) {
      const s = load();
      if (!s.shelters.some((x) => x.shelter_id === shelter_id)) throw err("NOT_FOUND", "Shelter not found.");
      if (!ITEM_TYPES.includes(item_type)) throw err("INVALID", "Invalid item type.");
      const n = Number(qty_needed);
      const ex = s.requests.find((r) => r.shelter_id === shelter_id && r.item_type === item_type);
      if (ex) {
        if (qty_needed === "" || qty_needed === null || qty_needed === undefined || !Number.isInteger(n) || n < 0) {
          throw err("INVALID", "Enter a whole number, 0 or more.");
        }
        if (n < ex.qty_delivered) throw err("BELOW_DELIVERED", `Cannot reduce below ${ex.qty_delivered} delivered.`);
        ex.qty_needed = n; ex.qty_open = open(ex); ex.version += 1; ex.changed_at = Date.now(); save(s); return ex;
      }
      if (qty_needed === "" || qty_needed === null || qty_needed === undefined || !Number.isInteger(n) || n <= 0) {
        throw err("INVALID", "Enter a whole number (1 or more).");
      }
      const r = { request_id: uid("r"), shelter_id, item_type, qty_needed: n, qty_allocated: 0, qty_delivered: 0, qty_open: n, version: 1, changed_at: Date.now() };
      s.requests.push(r); save(s); return r;
    },
    async addBundle({ point_id, item_type, qty }) {
      const s = load();
      if (!s.points.some((x) => x.point_id === point_id)) throw err("NOT_FOUND", "Centre not found.");
      if (!ITEM_TYPES.includes(item_type)) throw err("INVALID", "Invalid item type.");
      const n = Number(qty);
      if (qty === "" || qty === null || qty === undefined || !Number.isInteger(n) || n <= 0) {
        throw err("INVALID", "Enter a whole number quantity (1 or more).");
      }
      const ex = s.bundles.find((b) => b.point_id === point_id && b.item_type === item_type && b.status === "AVAILABLE");
      if (ex) { ex.qty += n; ex.version += 1; save(s); return ex; }
      const item = { bundle_id: uid("b"), point_id, item_type, qty: n, status: "AVAILABLE", version: 1 };
      s.bundles.push(item); save(s); return item;
    },
    async addVolunteer({ name, email, password }) {
      const s = load();
      const clean = String(name || "").trim().slice(0, 30);
      if (!clean) throw err("INVALID", "Enter a volunteer name.");
      const cleanEmail = String(email || "").trim().toLowerCase();
      const rawPw = String(password || "");
      const preExisting = s.volunteers.find((v) => same(v.name, clean));
      let createdAccount = false;
      if (cleanEmail) {
        if (!cleanEmail.includes("@")) throw err("INVALID", "Enter a valid email address.");
        if (rawPw.length < 6) throw err("INVALID", "Password must be at least 6 characters.");
        if (s.accounts.some((a) => a.email === cleanEmail)) throw err("EMAIL_EXISTS", "Email already exists.");
        s.accounts.push({ email: cleanEmail, password: rawPw, name: clean, role: "volunteer", shelter_id: null });
        createdAccount = true;
      }
      if (preExisting) {
        if (cleanEmail) { preExisting.email = cleanEmail; preExisting.has_account = true; }
        save(s);
        return { ...preExisting, already_exists: true, created_account: createdAccount };
      }
      const entry = { volunteer_id: uid("v"), name: clean, email: cleanEmail, has_account: Boolean(cleanEmail), created_at: Date.now() };
      s.volunteers.unshift(entry);
      save(s); return { ...entry, already_exists: false, created_account: createdAccount };
    },
    async updateVolunteer({ volunteer_id, old_name, name }) {
      const s = load();
      const clean = String(name || "").trim().slice(0, 30);
      if (!clean) throw err("INVALID", "Enter a valid volunteer name.");
      const v = s.volunteers.find((x) => (volunteer_id && x.volunteer_id === volunteer_id) || same(x.name, old_name));
      if (s.volunteers.some((x) => x !== v && same(x.name, clean))) throw err("DUPLICATE", `Volunteer '${clean}' already exists.`);
      const prev = (v && v.name) || String(old_name || "").trim();
      if (v) v.name = clean;
      if (prev && prev !== clean) {
        s.accounts.forEach((a) => { if (a.role === "volunteer" && same(a.name, prev)) a.name = clean; });
        s.claims.forEach((c) => { if (same(c.volunteer, prev)) c.volunteer = clean; });
        s.bundles.forEach((b) => { if (["CLAIMED", "DELIVERED"].includes(b.status) && same(b.claimed_by, prev)) b.claimed_by = clean; });
      }
      save(s); return { name: clean };
    },
    async deleteVolunteer({ volunteer_id, name }) {
      const s = load();
      const target = s.volunteers.find((x) => (volunteer_id && x.volunteer_id === volunteer_id) || (name && same(x.name, name)));
      const targetName = String(name || (target && target.name) || "").trim();
      const active = s.claims.filter((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status) && targetName && same(c.volunteer, targetName));
      if (active.length) throw err("HAS_ACTIVE_DISPATCH", `Return or reassign ${targetName}'s ${active.length} active dispatch(es) before removing.`);
      s.volunteers = s.volunteers.filter((x) => !((volunteer_id && x.volunteer_id === volunteer_id) || (targetName && same(x.name, targetName))));
      save(s); return { removed: target ? 1 : 0, name: targetName };
    },
    async updateVolunteerLocation({ volunteer, lat, lng, claim_id }) {
      const s = load();
      const now = Date.now();
      s.claims.forEach((c) => {
        if (["CLAIMED", "PROOF_SUBMITTED"].includes(c.status) && same(c.volunteer, volunteer) && (!claim_id || c.claim_id === claim_id)) {
          c.volunteer_lat = lat; c.volunteer_lng = lng; c.location_updated_at = now;
        }
      });
      const v = s.volunteers.find((x) => same(x.name, volunteer));
      if (v) { v.lat = lat; v.lng = lng; v.location_updated_at = now; }
      save(s); return { volunteer, lat, lng, timestamp: now };
    },
    async agentRecommend({ prompt }) {
      const s = load();
      const weather = await fetchWeather();
      return buildAgentReply(s, prompt, weather);
    },
    async reset() { localStorage.removeItem(KEY); }
  };
})();
