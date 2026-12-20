// Interactive map: NO route lines, compact circular SVG pins, distinct Volunteer person marker.
window.ReliefMap = (() => {
  const COORDS = {
    cp_01: [77.5946, 12.9716], cp_02: [77.6081, 12.9825],
    cp_03: [77.6387, 12.9612], cp_04: [77.5682, 12.9538],
    sh_01: [77.5762, 12.9784], sh_02: [77.5855, 12.9592],
    sh_03: [77.5713, 12.9767], sh_04: [77.6194, 12.9685],
    sh_05: [77.5968, 12.9489]
  };

  const ITEM_META = { blanket: "Blankets", jacket: "Jackets", soup: "Hot Soup", food: "Food Packs" };
  const FIT_PADDING = { top: 52, bottom: 54, left: 52, right: 52 };

  const ICON_CENTRE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="M3.3 7l8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`;
  const ICON_SHELTER = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/></svg>`;
  const ICON_PERSON = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="4"/><path d="M5.5 21a6.5 6.5 0 0 1 13 0"/></svg>`;

  let map = null;
  let markers = [];
  let volunteerMarkers = new Map();
  let popupTimers = new Map();
  let hasFitOnce = false;
  let latestBounds = null;
  let latestState = null;
  let mapHandlers = {};
  let flashVolunteerState = null;

  function getCoord(entity, idField) {
    if (entity && typeof entity.lng === "number" && typeof entity.lat === "number") {
      return [entity.lng, entity.lat];
    }
    return COORDS[entity && entity[idField]] || [77.5946, 12.9716];
  }

  function buildStyle() {
    const cfg = window.APP_CONFIG || {};
    const apiKey = (cfg.LOCATION_API_KEY || "").trim();
    const region = (cfg.AWS_REGION || "ap-southeast-2").trim();
    const mapStyle = (cfg.LOCATION_MAP_STYLE || "Standard").trim();
    if (apiKey) {
      return {
        isAwsLocation: true,
        style: `https://maps.geo.${region}.amazonaws.com/v2/styles/${mapStyle}/descriptor?key=${encodeURIComponent(apiKey)}`,
        validateStyle: false
      };
    }
    return {
      isAwsLocation: false,
      validateStyle: true,
      style: {
        version: 8,
        sources: {
          osm: {
            type: "raster",
            tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "&copy; OpenStreetMap"
          }
        },
        layers: [{ id: "osm-tiles", type: "raster", source: "osm" }]
      }
    };
  }

  function init(handlers = {}) {
    mapHandlers = handlers;
    const container = document.getElementById("reliefMap");
    const badge = document.getElementById("mapEngineBadge");
    if (!container || typeof window.maplibregl === "undefined") return;
    if (map) return;

    const cfg = buildStyle();
    if (badge) {
      badge.textContent = cfg.isAwsLocation ? "Amazon Location" : "";
      badge.className = cfg.isAwsLocation ? "stat-chip av" : "stat-chip hidden";
    }

    map = new maplibregl.Map({
      container: "reliefMap",
      style: cfg.style,
      center: [77.5946, 12.9705],
      zoom: 12.2,
      validateStyle: cfg.validateStyle
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("load", () => {
      if (latestState) update(latestState, mapHandlers);
    });
  }

  const shortPinName = (name) => {
    const raw = String(name || "").trim();
    if (!raw) return "";
    const parts = raw.split(",").map((x) => x.trim()).filter(Boolean);
    let pick = parts.length > 1 && /night\s*shelter/i.test(parts[0]) ? parts[1] : parts[0];
    pick = pick.replace(/\s+(Centre|Center|Shelter|Night Camp|Camp)$/i, "");
    return pick.length > 18 ? pick.slice(0, 17).trim() + "…" : pick;
  };

  function clearMarkers() {
    markers.forEach((m) => m.remove());
    markers = [];
    volunteerMarkers.clear();
  }

  function buildCentrePopup(point, items, enRouteQty) {
    const card = document.createElement("div");
    const title = document.createElement("div");
    title.className = "map-popup-title";
    title.textContent = point.name;
    card.appendChild(title);

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "map-popup-meta";
      empty.textContent = "Currently out of stock";
      card.appendChild(empty);
      return card;
    }

    const wrap = document.createElement("div");
    wrap.className = "map-popup-items";
    const isAdmin = Boolean(mapHandlers && mapHandlers.isAdmin);
    items.forEach((it) => {
      if (isAdmin && mapHandlers.onCentreItemClick) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "map-popup-item-btn";
        const lblSpan = document.createElement("span");
        lblSpan.textContent = `${it.qty} ${it.label}`;
        const actSpan = document.createElement("span");
        actSpan.className = "nums";
        actSpan.textContent = "Stock →";
        btn.append(lblSpan, actSpan);
        btn.addEventListener("click", () => mapHandlers.onCentreItemClick(point.point_id, it.item_type));
        wrap.appendChild(btn);
      } else {
        const row = document.createElement("div");
        row.className = "map-popup-meta";
        row.textContent = `${it.qty} ${it.label} in stock`;
        wrap.appendChild(row);
      }
    });
    card.appendChild(wrap);
    if (enRouteQty > 0) {
      const m = document.createElement("div");
      m.className = "map-popup-meta";
      m.textContent = `${enRouteQty} en route`;
      card.appendChild(m);
    }
    return card;
  }

  function update(s, handlers) {
    if (handlers) mapHandlers = handlers;
    latestState = s;
    if (!map) init(mapHandlers);
    if (!map || !s) return;

    clearMarkers();
    const bounds = new maplibregl.LngLatBounds();
    let count = 0;

    // 1. Centres (compact circular navy box icon)
    (s.points || []).forEach((p) => {
      const ll = getCoord(p, "point_id");
      const bs = (s.bundles || []).filter((b) => b.point_id === p.point_id);
      const items = Object.keys(ITEM_META).map((t) => ({
        item_type: t,
        label: ITEM_META[t],
        qty: bs.filter((b) => b.item_type === t && b.status === "AVAILABLE").reduce((sum, b) => sum + Number(b.qty || 0), 0)
      })).filter((x) => x.qty > 0);
      const total = items.reduce((sum, x) => sum + x.qty, 0);
      const enRoute = bs.filter((b) => b.status === "CLAIMED").reduce((sum, b) => sum + Number(b.qty || 0), 0);

      const el = document.createElement("button");
      el.type = "button";
      el.title = `${p.name} (${total} in stock)`;
      el.className = `br-pin-wrap br-pin-centre${mapHandlers.pinnedPointId === p.point_id ? " selected" : ""}`;
      el.innerHTML = `<span class="br-pin-head"><span class="br-pin-circle">${ICON_CENTRE}</span>${total > 0 ? `<span class="br-pin-badge">${total}</span>` : ""}</span>`;
      const pLbl = document.createElement("span");
      pLbl.className = "br-pin-label";
      pLbl.textContent = shortPinName(p.name);
      el.appendChild(pLbl);

      const popup = new maplibregl.Popup({ offset: 18, maxWidth: "235px" }).setDOMContent(buildCentrePopup(p, items, enRoute));
      const marker = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat(ll).setPopup(popup).addTo(map);
      markers.push(marker);
      bounds.extend(ll);
      count++;
    });

    // 2. Shelters (compact circular amber/spruce home icon)
    (s.shelters || []).forEach((sh) => {
      const ll = getCoord(sh, "shelter_id");
      const openNeed = (s.requests || [])
        .filter((r) => r.shelter_id === sh.shelter_id)
        .reduce((sum, r) => sum + Math.max(0, Number(r.qty_needed || 0) - Number(r.qty_allocated || 0)), 0);

      const el = document.createElement("button");
      el.type = "button";
      el.title = `${sh.name} (${openNeed > 0 ? `${openNeed} open` : "Covered"})`;
      el.className = `br-pin-wrap ${openNeed > 0 ? "br-pin-shelter" : "br-pin-shelter-done"}`;
      el.innerHTML = `<span class="br-pin-head"><span class="br-pin-circle">${ICON_SHELTER}</span>${openNeed > 0 ? `<span class="br-pin-badge">${openNeed}</span>` : ""}</span>`;
      const sLbl = document.createElement("span");
      sLbl.className = "br-pin-label";
      sLbl.textContent = shortPinName(sh.name);
      el.appendChild(sLbl);

      const popCard = document.createElement("div");
      const popTitle = document.createElement("div");
      popTitle.className = "map-popup-title";
      popTitle.textContent = sh.name;
      const popMeta = document.createElement("div");
      popMeta.className = "map-popup-meta";
      popMeta.textContent = openNeed > 0 ? `${openNeed} items still needed` : "All current needs covered";
      popCard.append(popTitle, popMeta);

      const pop = new maplibregl.Popup({ offset: 18, maxWidth: "220px" }).setDOMContent(popCard);
      const marker = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat(ll).setPopup(pop).addTo(map);
      markers.push(marker);
      bounds.extend(ll);
      count++;
    });

    // 3. Volunteer GPS Person Markers (distinct person silhouette + clean short label, NO route lines!)
    const volGroups = new Map();
    (s.claims || []).filter((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)).forEach((c) => {
      const r = (s.requests || []).find((x) => x.request_id === c.request_id);
      const sh = r && (s.shelters || []).find((x) => x.shelter_id === r.shelter_id);
      const hasGps = typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number";
      if (!hasGps) return;
      const key = String(c.volunteer || "").trim().toLowerCase();
      if (!volGroups.has(key)) {
        volGroups.set(key, { name: c.volunteer, coord: [c.volunteer_lng, c.volunteer_lat], live: true, notes: [] });
      }
      volGroups.get(key).notes.push(`${c.qty} ${ITEM_META[c.item_type] || c.item_type} → ${sh ? sh.name.split(",")[0] : "shelter"}`);
    });

    (s.volunteers || []).forEach((v) => {
      const key = String(v.name || "").trim().toLowerCase();
      if (!key || volGroups.has(key)) return;
      if (typeof v.lng === "number" && typeof v.lat === "number") {
        volGroups.set(key, { name: v.name, coord: [v.lng, v.lat], live: true, notes: ["Standby GPS active"] });
      }
    });

    volGroups.forEach((vol, vKey) => {
      const isPinging = flashVolunteerState && flashVolunteerState.key === vKey && Date.now() < flashVolunteerState.until;
      const el = document.createElement("button");
      el.type = "button";
      el.title = `${vol.name} — Live GPS`;
      el.className = `br-person-pin live${isPinging ? " pinging" : ""}`;
      el.innerHTML = `<span class="br-person-ring"></span><span class="br-person-circle">${ICON_PERSON}</span>`;
      const lbl = document.createElement("span");
      lbl.className = "br-person-label";
      lbl.textContent = vol.name;
      el.appendChild(lbl);

      const vPopCard = document.createElement("div");
      const vPopTitle = document.createElement("div");
      vPopTitle.className = "map-popup-title";
      vPopTitle.textContent = `${vol.name} · Live GPS`;
      const vPopMeta = document.createElement("div");
      vPopMeta.className = "map-popup-meta";
      vol.notes.forEach((n, idx) => {
        if (idx > 0) vPopMeta.appendChild(document.createElement("br"));
        vPopMeta.appendChild(document.createTextNode(n));
      });
      vPopCard.append(vPopTitle, vPopMeta);

      const pop = new maplibregl.Popup({ offset: 24, maxWidth: "230px" }).setDOMContent(vPopCard);
      const marker = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat(vol.coord).setPopup(pop).addTo(map);
      markers.push(marker);
      volunteerMarkers.set(vKey, marker);
      bounds.extend(vol.coord);
      count++;
    });

    if (count > 0) {
      latestBounds = bounds;
      if (!hasFitOnce) {
        hasFitOnce = true;
        map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom: 12.8, duration: 350 });
      }
    }

    if (flashVolunteerState && Date.now() < flashVolunteerState.until) {
      const m = volunteerMarkers.get(flashVolunteerState.key);
      if (m && !m.getPopup().isOpen()) m.togglePopup();
    } else if (flashVolunteerState) {
      flashVolunteerState = null;
    }
  }

  function focusVolunteer(volunteerName, durationMs = 3600) {
    const vKey = String(volunteerName || "").trim().toLowerCase();
    flashVolunteerState = { key: vKey, until: Date.now() + durationMs };
    const marker = volunteerMarkers.get(vKey);
    if (!marker || !map) return false;
    marker.getElement().classList.add("pinging");
    if (!marker.getPopup().isOpen()) marker.togglePopup();

    const toast = document.getElementById("gpsPingOverlay");
    if (toast) {
      toast.textContent = `${volunteerName} — live location`;
      toast.classList.remove("hidden");
    }
    map.flyTo({ center: marker.getLngLat(), zoom: Math.max(map.getZoom(), 13.4), duration: 550 });

    if (popupTimers.has(vKey)) clearTimeout(popupTimers.get(vKey));
    const t = setTimeout(() => {
      const cur = volunteerMarkers.get(vKey);
      if (cur && cur.getElement()) cur.getElement().classList.remove("pinging");
      if (toast) toast.classList.add("hidden");
      flashVolunteerState = null;
    }, durationMs);
    popupTimers.set(vKey, t);
    return true;
  }

  function resizeAndFit() {
    if (!map) return;
    map.resize();
    if (latestBounds) map.fitBounds(latestBounds, { padding: FIT_PADDING, maxZoom: 12.8, duration: 300 });
  }

  function fitAll() {
    if (map && latestBounds) map.fitBounds(latestBounds, { padding: FIT_PADDING, maxZoom: 12.8, duration: 380 });
  }

  function distanceKm(lat1, lng1, lat2, lng2) {
    const r = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return Number((2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
  }

  function etaMins(km) { return Math.max(3, Math.round((Number(km || 0) / 20) * 60) + 1); }

  return { init, update, fitAll, resizeAndFit, getCoord, distanceKm, etaMins, focusVolunteer };
})();
