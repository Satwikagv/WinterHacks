// Interactive map module: Amazon Location Service v2 (when LOCATION_API_KEY is set) with OpenStreetMap fallback.
window.ReliefMap = (() => {
  const COORDS = {
    cp_01: [77.5946, 12.9716],
    cp_02: [77.6081, 12.9825],
    cp_03: [77.6387, 12.9612],
    sh_01: [77.5762, 12.9784],
    sh_02: [77.5855, 12.9592],
    sh_03: [77.5713, 12.9767]
  };

  let map = null;
  let markers = [];
  let volunteerMarkers = new Map();
  let popupTimers = new Map();
  let hasFitOnce = false;
  let latestBounds = null;
  let latestState = null;
  let mapHandlers = {};
  let activeBestRoute = null;
  let openCentrePopupId = null;
  let expandedCentreId = null;
  let flashVolunteerState = null; // { key: string, until: number }
  let isRebuilding = false;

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
            attribution: "&copy; OpenStreetMap contributors"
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
    if (!container || typeof window.maplibregl === "undefined") {
      return;
    }
    if (map) return;

    const cfg = buildStyle();
    if (badge) {
      if (cfg.isAwsLocation) {
        badge.textContent = "Amazon Location Service";
        badge.className = "stat-chip av";
      } else {
        badge.className = "stat-chip hidden";
        badge.textContent = "";
      }
    }

    map = new maplibregl.Map({
      container: "reliefMap",
      style: cfg.style,
      center: [77.5946, 12.9735],
      zoom: 12,
      validateStyle: cfg.validateStyle
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    map.on("load", () => {
      if (!map.getSource("routes")) {
        map.addSource("routes", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] }
        });
        map.addLayer({
          id: "routes-line",
          type: "line",
          source: "routes",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#1D4ED8", "line-width": 4, "line-dasharray": [2, 1.5] }
        });
      }
      if (!map.getSource("best-route")) {
        map.addSource("best-route", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] }
        });
        map.addLayer({
          id: "best-route-line",
          type: "line",
          source: "best-route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#C2410C", "line-width": 4.5, "line-opacity": 0.9 }
        });
      }
      if (latestState) update(latestState, mapHandlers);
      if (activeBestRoute) drawBestRoute(activeBestRoute);
    });
  }

  function clearMarkers() {
    isRebuilding = true;
    markers.forEach((m) => m.remove());
    markers = [];
    volunteerMarkers.clear();
    isRebuilding = false;
  }

  function createCentrePopupNode(point, consolidatedItems, summaryMeta) {
    const card = document.createElement("div");
    card.className = "map-popup-card";

    const title = document.createElement("div");
    title.className = "map-popup-title";
    title.textContent = point.name;
    card.appendChild(title);

    if (!consolidatedItems.length) {
      const empty = document.createElement("div");
      empty.className = "map-popup-meta";
      empty.textContent = "No available stock at this centre right now.";
      card.appendChild(empty);
      return card;
    }

    const itemsWrap = document.createElement("div");
    itemsWrap.className = "map-popup-items";

    const isExpanded = expandedCentreId === point.point_id;
    const extraWrap = document.createElement("div");
    extraWrap.className = isExpanded ? "map-popup-items" : "map-popup-items hidden";

    consolidatedItems.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "map-popup-item-btn";
      const labelSpan = document.createElement("span");
      labelSpan.textContent = `${item.qty} ${item.label}`;
      const hintSpan = document.createElement("span");
      hintSpan.className = "nums";
      hintSpan.textContent = "Select →";
      btn.append(labelSpan, hintSpan);
      btn.addEventListener("click", () => {
        if (mapHandlers.onCentreItemClick) {
          mapHandlers.onCentreItemClick(point.point_id, item.item_type);
        }
      });

      if (idx === 0) {
        itemsWrap.appendChild(btn);
      } else {
        extraWrap.appendChild(btn);
      }
    });

    card.appendChild(itemsWrap);

    if (summaryMeta) {
      const meta = document.createElement("div");
      meta.className = "map-popup-meta";
      meta.textContent = summaryMeta;
      extraWrap.appendChild(meta);
    }

    if (consolidatedItems.length > 1 || summaryMeta) {
      card.appendChild(extraWrap);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "map-popup-toggle";
      toggle.textContent = isExpanded ? "Show Less" : "Show More";
      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        const isHidden = extraWrap.classList.toggle("hidden");
        expandedCentreId = isHidden ? null : point.point_id;
        toggle.textContent = isHidden ? "Show More" : "Show Less";
      });
      card.appendChild(toggle);
    }

    return card;
  }

  function addPin(lngLat, cls, labelText, popupContent, onClick, onClose) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `map-marker ${cls}`;
    el.textContent = labelText;

    const popup = new maplibregl.Popup({ offset: 18 });
    if (typeof popupContent === "string") {
      popup.setText(popupContent);
    } else if (popupContent) {
      popup.setDOMContent(popupContent);
    }

    if (onClose) {
      popup.on("close", () => {
        if (!isRebuilding) onClose();
      });
    }

    const marker = new maplibregl.Marker({ element: el })
      .setLngLat(lngLat)
      .setPopup(popup)
      .addTo(map);

    if (onClick) {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick(marker);
      });
    }
    markers.push(marker);
    return marker;
  }

  function update(s, handlers) {
    if (handlers) mapHandlers = handlers;
    latestState = s;
    if (!map) init(mapHandlers);
    if (!map || !s) return;

    clearMarkers();
    const bounds = new maplibregl.LngLatBounds();
    let count = 0;

    (s.points || []).forEach((p) => {
      const ll = getCoord(p, "point_id");
      const pointBundles = (s.bundles || []).filter((b) => b.point_id === p.point_id);
      const consolidated = ["blanket", "jacket"]
        .map((type) => ({
          item_type: type,
          label: type === "blanket" ? "Blankets" : "Jackets",
          qty: pointBundles
            .filter((b) => b.item_type === type && b.status === "AVAILABLE")
            .reduce((sum, b) => sum + Number(b.qty || 0), 0)
        }))
        .filter((x) => x.qty > 0);

      const avTotal = consolidated.reduce((sum, x) => sum + x.qty, 0);
      const claimedQty = pointBundles
        .filter((b) => b.status === "CLAIMED")
        .reduce((sum, b) => sum + Number(b.qty || 0), 0);
      const meta = claimedQty > 0 ? `${claimedQty} items currently en route from here` : "";

      const cls = mapHandlers.pinnedPointId === p.point_id ? "centre selected" : "centre";
      const popupDom = createCentrePopupNode(p, consolidated, meta);

      const marker = addPin(
        ll,
        cls,
        `${p.name.split(" ")[0]} (${avTotal})`,
        popupDom,
        () => {
          openCentrePopupId = p.point_id;
          if (mapHandlers.onCentreClick) {
            mapHandlers.onCentreClick(p.point_id);
          }
        },
        () => {
          if (openCentrePopupId === p.point_id) {
            openCentrePopupId = null;
          }
        }
      );

      if (openCentrePopupId === p.point_id && !marker.getPopup().isOpen()) {
        marker.togglePopup();
      }
      bounds.extend(ll);
      count++;
    });

    (s.shelters || []).forEach((sh) => {
      const ll = getCoord(sh, "shelter_id");
      const openNeed = (s.requests || [])
        .filter((r) => r.shelter_id === sh.shelter_id)
        .reduce((sum, r) => sum + Math.max(0, Number(r.qty_needed || 0) - Number(r.qty_allocated || 0)), 0);
      const cls = openNeed > 0 ? "shelter" : "shelter-done";
      addPin(ll, cls, `${sh.name.split(",")[0]} (${openNeed} open)`, `${sh.name} — ${openNeed} items still needed`);
      bounds.extend(ll);
      count++;
    });

    const routeFeatures = [];
    const volGroups = new Map();

    (s.claims || []).filter((c) => c.status === "CLAIMED").forEach((c) => {
      const b = (s.bundles || []).find((x) => x.bundle_id === c.bundle_id);
      const r = (s.requests || []).find((x) => x.request_id === c.request_id);
      const p = (s.points || []).find((x) => x.point_id === (c.point_id || (b && b.point_id)));
      const sh = r && (s.shelters || []).find((x) => x.shelter_id === r.shelter_id);

      const hasGps = typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number";
      const fromLL = hasGps ? [c.volunteer_lng, c.volunteer_lat] : (p ? getCoord(p, "point_id") : null);

      const vKey = String(c.volunteer || "").trim().toLowerCase();
      if (vKey) {
        if (!volGroups.has(vKey)) {
          volGroups.set(vKey, {
            name: c.volunteer,
            coord: hasGps ? [c.volunteer_lng, c.volunteer_lat] : fromLL,
            hasGps,
            items: []
          });
        }
        const entry = volGroups.get(vKey);
        if (hasGps) {
          entry.coord = [c.volunteer_lng, c.volunteer_lat];
          entry.hasGps = true;
        }
        const itemType = c.item_type || (b && b.item_type) || "item";
        entry.items.push(`${c.qty} ${itemType}s → ${sh ? sh.name.split(",")[0] : "shelter"}`);
      }

      if (fromLL && sh) {
        const toLL = getCoord(sh, "shelter_id");
        routeFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: [fromLL, toLL] }
        });
      }
    });

    volGroups.forEach((vol, vKey) => {
      if (!vol.coord) return;
      const label = vol.hasGps ? `GPS: ${vol.name}` : `En Route: ${vol.name}`;
      const summary = `${vol.name} (${vol.hasGps ? "Live GPS" : "Estimated at pickup"}) — ${vol.items.join(" · ")}`;
      const marker = addPin(vol.coord, "volunteer", label, summary);
      volunteerMarkers.set(vKey, marker);
      bounds.extend(vol.coord);
      count++;
    });

    if (map.getSource("routes")) {
      map.getSource("routes").setData({ type: "FeatureCollection", features: routeFeatures });
    }

    if (count > 0) {
      latestBounds = bounds;
      if (!hasFitOnce) {
        hasFitOnce = true;
        map.fitBounds(bounds, { padding: 48, maxZoom: 13, duration: 400 });
      }
    }

    if (flashVolunteerState && Date.now() < flashVolunteerState.until) {
      const m = volunteerMarkers.get(flashVolunteerState.key);
      if (m && !m.getPopup().isOpen()) {
        m.togglePopup();
      }
    } else if (flashVolunteerState && Date.now() >= flashVolunteerState.until) {
      flashVolunteerState = null;
    }
  }

  function flashVolunteerPopup(volunteerName, durationMs = 3500) {
    const vKey = String(volunteerName || "").trim().toLowerCase();
    openCentrePopupId = null;
    flashVolunteerState = durationMs > 0 ? { key: vKey, until: Date.now() + durationMs } : null;

    const marker = volunteerMarkers.get(vKey);
    if (!marker || !map) return false;

    const popup = marker.getPopup();
    if (popup && !popup.isOpen()) {
      marker.togglePopup();
    }
    map.flyTo({ center: marker.getLngLat(), zoom: Math.max(map.getZoom(), 13), duration: 450 });

    if (popupTimers.has(vKey)) {
      clearTimeout(popupTimers.get(vKey));
    }
    if (durationMs > 0) {
      const t = setTimeout(() => {
        const curMarker = volunteerMarkers.get(vKey);
        const curPopup = curMarker && curMarker.getPopup();
        if (curPopup && curPopup.isOpen()) {
          curMarker.togglePopup();
        }
        flashVolunteerState = null;
        popupTimers.delete(vKey);
      }, durationMs);
      popupTimers.set(vKey, t);
    }
    return true;
  }

  function focusVolunteer(volunteerName) {
    const vKey = String(volunteerName || "").trim().toLowerCase();
    const marker = volunteerMarkers.get(vKey);
    if (!marker || !map) return false;

    const popup = marker.getPopup();
    if (popup && !popup.isOpen()) {
      marker.togglePopup();
    }
    map.flyTo({ center: marker.getLngLat(), zoom: 13.5, duration: 550 });
    return true;
  }

  function drawBestRoute(bestRoute) {
    activeBestRoute = bestRoute;
    if (!map || !map.getSource("best-route")) return;
    if (!bestRoute || !latestState) {
      map.getSource("best-route").setData({ type: "FeatureCollection", features: [] });
      return;
    }

    const coords = [];
    (bestRoute.stops || []).forEach((stop) => {
      const p = (latestState.points || []).find((x) => x.point_id === stop.point_id);
      if (p) coords.push(getCoord(p, "point_id"));
    });
    const sh = (latestState.shelters || []).find((x) => x.shelter_id === bestRoute.shelter_id);
    if (sh) coords.push(getCoord(sh, "shelter_id"));

    const features = coords.length >= 2
      ? [{ type: "Feature", geometry: { type: "LineString", coordinates: coords } }]
      : [];
    map.getSource("best-route").setData({ type: "FeatureCollection", features });
  }

  function fitAll() {
    if (map && latestBounds) {
      map.fitBounds(latestBounds, { padding: 48, maxZoom: 13, duration: 450 });
    }
  }

  function distanceKm(lat1, lng1, lat2, lng2) {
    const r = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return (2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1);
  }

  return { init, update, fitAll, getCoord, distanceKm, flashVolunteerPopup, focusVolunteer, drawBestRoute };
})();
