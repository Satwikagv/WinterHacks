// Interactive map module: Amazon Location Service v2 (when LOCATION_API_KEY is set) with OpenStreetMap preview fallback.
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
  let hasFitOnce = false;
  let latestBounds = null;

  function getCoord(entity, idField) {
    if (typeof entity.lng === "number" && typeof entity.lat === "number") {
      return [entity.lng, entity.lat];
    }
    return COORDS[entity[idField]] || [77.5946, 12.9716];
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

  function init() {
    const container = document.getElementById("reliefMap");
    const badge = document.getElementById("mapEngineBadge");
    if (!container || typeof window.maplibregl === "undefined") {
      if (badge) badge.textContent = "Map unavailable offline";
      return;
    }
    if (map) return;

    const cfg = buildStyle();
    if (badge) {
      badge.textContent = cfg.isAwsLocation
        ? "Amazon Location Service v2"
        : "Map Preview (Add LOCATION_API_KEY in config.js for AWS Maps)";
      badge.className = cfg.isAwsLocation ? "stat-chip av" : "stat-chip";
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
    });
  }

  function clearMarkers() {
    markers.forEach((m) => m.remove());
    markers = [];
  }

  function addPin(lngLat, cls, labelText, popupText) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `map-marker ${cls}`;
    el.textContent = labelText;
    const marker = new maplibregl.Marker({ element: el })
      .setLngLat(lngLat)
      .setPopup(new maplibregl.Popup({ offset: 18 }).setText(popupText))
      .addTo(map);
    markers.push(marker);
  }

  function update(s) {
    if (!map) init();
    if (!map || !s) return;

    clearMarkers();
    const bounds = new maplibregl.LngLatBounds();
    let count = 0;

    (s.points || []).forEach((p) => {
      const ll = getCoord(p, "point_id");
      const avCount = (s.bundles || []).filter((b) => b.point_id === p.point_id && b.status === "AVAILABLE").reduce((sum, b) => sum + b.qty, 0);
      addPin(ll, "centre", `${p.name.split(" ")[0]} (${avCount})`, `${p.name} — ${avCount} items in stock`);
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
    const seenVol = new Set();

    (s.claims || []).filter((c) => c.status === "CLAIMED").forEach((c) => {
      const b = (s.bundles || []).find((x) => x.bundle_id === c.bundle_id);
      const r = (s.requests || []).find((x) => x.request_id === c.request_id);
      const p = b && (s.points || []).find((x) => x.point_id === b.point_id);
      const sh = r && (s.shelters || []).find((x) => x.shelter_id === r.shelter_id);

      const fromLL = (typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number")
        ? [c.volunteer_lng, c.volunteer_lat]
        : (p ? getCoord(p, "point_id") : null);

      if (typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number" && !seenVol.has(c.volunteer)) {
        seenVol.add(c.volunteer);
        const vLL = [c.volunteer_lng, c.volunteer_lat];
        addPin(vLL, "volunteer", `GPS: ${c.volunteer}`, `${c.volunteer} carrying ${c.qty} ${b ? b.item_type : "items"}`);
        bounds.extend(vLL);
        count++;
      }

      if (fromLL && sh) {
        const toLL = getCoord(sh, "shelter_id");
        routeFeatures.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: [fromLL, toLL] }
        });
      }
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

  return { init, update, fitAll, getCoord, distanceKm };
})();
