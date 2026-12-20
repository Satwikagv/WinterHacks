(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  let state = null;
  let currentUser = null;
  let adminTab = "overview";
  let activityFilter = "__all__";
  let volSearch = "";
  let pinnedPointId = null;
  let focusedItemKey = null;
  let gpsWatchId = null;
  let snowbotBooted = false;

  const ctx = {
    get currentUser() { return currentUser; },
    get activityFilter() { return activityFilter; },
    get volSearch() { return volSearch; },
    get pinnedPointId() { return pinnedPointId; },
    get focusedItemKey() { return focusedItemKey; },

    onClaim: (payload) => runAction(async () => {
      if (!payload.request_id) throw new Error("Choose a shelter first.");
      if (!payload.volunteer) throw new Error("Choose an available volunteer.");
      if (!Number.isInteger(payload.qty) || payload.qty <= 0) throw new Error("Enter a valid quantity (1+).");
      const req = state.requests.find((r) => r.request_id === payload.request_id);
      await Api.claim({
        point_id: payload.point_id,
        item_type: payload.item_type,
        qty: payload.qty,
        request_id: payload.request_id,
        volunteer: payload.volunteer,
        expected_request_version: req ? req.version : 1
      });
      Render.toast(`Assigned ${payload.qty} ${payload.item_type} to ${payload.volunteer}.`, "ok");
    }),

    onRelease: (claim_id) => runAction(async () => {
      await Api.release({ claim_id });
      Render.toast("Stock returned to centre.", "ok");
    }),

    onRedirect: (claim_id, new_request_id) => runAction(async () => {
      const req = state.requests.find((r) => r.request_id === new_request_id);
      await Api.redirect({ claim_id, new_request_id, expected_request_version: req ? req.version : 1 });
      Render.toast("Dispatch redirected.", "ok");
    }),

    onSubmitProof: (claim_id, file, lat, lng) => runAction(async () => {
      await Api.submitProof({ claim_id, volunteer: currentUser.name, file, lat, lng });
      Render.clearPhoto(claim_id);
      Render.toast("Delivery completed with photo proof!", "ok");
    }),

    onConfirmReceived: (claim_id) => runAction(async () => {
      await Api.confirmDelivery({ claim_id, shelter_id: currentUser && currentUser.role === "shelter" ? currentUser.shelter_id : null });
      Render.toast("Receipt confirmed — marked delivered!", "ok");
    }),

    onUpdateNeed: (request_id, rawQty, isExact = false) => runAction(async () => {
      const clean = String(rawQty ?? "").trim();
      if (!clean) throw new Error("Enter a whole number (0 or more).");
      const qty = Number(clean);
      if (!Number.isInteger(qty) || qty < 0) throw new Error("Enter a whole number (0 or more).");

      const existing = (state.requests || []).find((r) => r.request_id === request_id);
      if (isExact || !existing) {
        await Api.updateRequest({ request_id, qty_needed: qty });
        Render.toast("Shelter need updated.", "ok");
        return;
      }

      if (qty === 0) throw new Error("Enter a quantity above 0 to add more, or click Drop Need.");
      const baseNeed = Math.max(Number(existing.qty_needed || 0), Number(existing.qty_delivered || 0));
      const newTotal = baseNeed + qty;
      await Api.updateRequest({ request_id, qty_needed: newTotal });
      Render.toast(`Added ${qty} more (${newTotal} total needed).`, "ok");
    }),

    onRenameVolunteer: (v, newName) => runAction(async () => {
      await Api.updateVolunteer({ volunteer_id: v.volunteer_id, old_name: v.name, name: newName });
      Render.toast(`Updated volunteer to ${newName}.`, "ok");
    }),

    onDeleteVolunteer: (v) => runAction(async () => {
      await Api.deleteVolunteer({ volunteer_id: v.volunteer_id, name: v.name });
      Render.toast(`Removed ${v.name}.`, "ok");
    }),

    onRenamePoint: (point_id, name) => runAction(async () => {
      await Api.renamePoint({ point_id, name });
      Render.toast(`Renamed centre to ${name}.`, "ok");
    }),

    onLocateVolunteer: (volName) => {
      if (currentUser && currentUser.role === "admin") setAdminTab("overview");
      const mapPanel = $("mapPanel");
      if (mapPanel) mapPanel.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => {
        if (window.ReliefMap && !ReliefMap.focusVolunteer(volName)) {
          Render.toast(`${volName} has not shared GPS yet.`, "info");
        }
      }, 140);
    },

    onFocusCentreItem: (pointId, itemType) => {
      if (currentUser && currentUser.role === "admin") {
        pinnedPointId = pointId;
        focusedItemKey = `${pointId}::${itemType}`;
        setAdminTab("centres");
        Render.all(state, currentUser, ctx);
      }
    },

    onOpenAssignModal: (volName) => openAssignModal(volName),
    onOpenProofReview: (claim) => openProofModal(claim)
  };
  window.__brCtx = ctx;

  function placeMap() {
    const mapPanel = $("mapPanel");
    if (!mapPanel || !currentUser) return;
    if (currentUser.role === "admin") $("adminMapSlot").appendChild(mapPanel);
    else if (currentUser.role === "volunteer") $("volunteerMapSlot").appendChild(mapPanel);
    else $("shelterMapSlot").appendChild(mapPanel);
    mapPanel.classList.remove("hidden");
    setTimeout(() => window.ReliefMap && ReliefMap.resizeAndFit(), 70);
  }

  function setAdminTab(tab) {
    adminTab = ["overview", "volunteers", "centres"].includes(tab) ? tab : "overview";
    document.querySelectorAll(".subnav-tab").forEach((btn) => {
      const on = btn.dataset.tab === adminTab;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
    });
    $("adminOverviewView").classList.toggle("hidden", adminTab !== "overview");
    $("adminVolunteersView").classList.toggle("hidden", adminTab !== "volunteers");
    $("adminCentresView").classList.toggle("hidden", adminTab !== "centres");
    if (adminTab === "overview") placeMap();
  }

  function applySnowbotChips(role) {
    const chipWrap = document.querySelector(".snowbot-chips");
    if (!chipWrap) return;
    const chips = role === "admin"
      ? [
          ["Urgent need?", "Most urgent need?"],
          ["Free volunteer?", "Nearest free volunteer?"],
          ["Stock status?", "Stock status?"],
          ["Weather?", "Tonight's weather?"],
          ["Deliveries?", "Recent deliveries?"]
        ]
      : [
          ["My pickup?", "What is my current pickup?"],
          ["Proof help?", "How do I submit delivery proof?"],
          ["Weather?", "Tonight's weather?"]
        ];
    chipWrap.innerHTML = "";
    chips.forEach(([label, q]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "snow-chip";
      b.dataset.q = q;
      b.textContent = label;
      b.onclick = () => askSnowbot(q);
      chipWrap.appendChild(b);
    });
  }

  function applyRoleChrome() {
    $("authView").classList.add("hidden");
    $("appShell").classList.remove("hidden");

    const role = currentUser.role;
    $("snowbotRoot").classList.toggle("hidden", role === "shelter");
    if (role !== "shelter") applySnowbotChips(role);

    $("userAvatarBadge").textContent = (currentUser.name || "U").slice(0, 1).toUpperCase();
    $("adminSubNav").classList.toggle("hidden", role !== "admin");
    $("toggleDemoToolsBtn").classList.toggle("hidden", role !== "admin");
    $("volunteerTopBadge").classList.toggle("hidden", role !== "volunteer");
    $("volunteerGpsBar").classList.toggle("hidden", role !== "volunteer");
    $("shelterTopBadge").classList.toggle("hidden", role !== "shelter");

    $("adminOverviewView").classList.add("hidden");
    $("adminVolunteersView").classList.add("hidden");
    $("adminCentresView").classList.add("hidden");
    $("volunteerView").classList.toggle("hidden", role !== "volunteer");
    $("shelterView").classList.toggle("hidden", role !== "shelter");

    if (role === "volunteer") $("volunteerTopText").textContent = `${currentUser.name} · Volunteer`;
    if (role === "admin") setAdminTab(adminTab);
    else placeMap();

    if (!snowbotBooted && role !== "shelter") {
      snowbotBooted = true;
      const welcome = role === "admin"
        ? `Hi ${currentUser.name}! Ask me about urgent shelter needs, free volunteers, stock shortfalls, or tonight's Bengaluru weather.`
        : `Hi ${currentUser.name}! Ask me about your assigned pickups, proof photos, or tonight's Bengaluru weather.`;
      Render.appendChat("bot", welcome);
      Api.getWeather().then((w) => Render.renderWeatherBadge(w)).catch(() => {});
    }
  }

  function populateDropdowns() {
    if (!state) return;
    const pSel = $("addPointSelect");
    const prev = pSel.value;
    pSel.innerHTML = "";
    (state.points || []).forEach((p) => pSel.appendChild(new Option(p.name, p.point_id)));
    if (prev && [...pSel.options].some((o) => o.value === prev)) pSel.value = prev;

    const sSel = $("signupShelterSelect");
    sSel.innerHTML = "";
    (state.shelters || []).forEach((sh) => sSel.appendChild(new Option(sh.name, sh.shelter_id)));
  }

  async function refresh(silent = false) {
    try {
      state = await Api.getState();
      populateDropdowns();
      if (currentUser) Render.all(state, currentUser, ctx);
      $("syncStamp").textContent = `Updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    } catch (err) {
      if (!silent) Render.toast(err.message || "Could not load state.", "err");
      else $("syncStamp").textContent = "Reconnecting...";
    }
  }

  async function runAction(fn) {
    try {
      await fn();
      await refresh(true);
    } catch (err) {
      if (err.code === "AUTH_REQUIRED") {
        Api.logout();
        currentUser = null;
        showAuth();
      }
      Render.toast(err.message || "Action failed.", "err");
      await refresh(true);
    }
  }

  function showAuth(msg = "") {
    $("appShell").classList.add("hidden");
    $("snowbotRoot").classList.add("hidden");
    $("authView").classList.remove("hidden");
    const box = $("authErrorBox");
    box.textContent = msg;
    box.classList.toggle("hidden", !msg);
  }

  // Assign Run Modal (Volunteers tab): Centre -> Shelter -> Pick 1+ Items & Quantities
  const ITEM_NAMES = { blanket: "Blankets", jacket: "Jackets", soup: "Hot Soup", food: "Food Packs" };

  function getCentreStockMap(pointId) {
    const availByType = {};
    (state.bundles || []).forEach((b) => {
      if (b.point_id === pointId && b.status === "AVAILABLE") {
        availByType[b.item_type] = (availByType[b.item_type] || 0) + Number(b.qty || 0);
      }
    });
    return availByType;
  }

  function populateAssignShelters() {
    if (!state) return;
    const pid = $("assignCentreSelect").value;
    const availByType = getCentreStockMap(pid);
    const sSel = $("assignShelterSelect");
    const prevSh = sSel.value;
    sSel.innerHTML = "";

    const matchingShelters = (state.shelters || []).map((sh) => {
      const matched = (state.requests || []).filter((r) => {
        const rem = Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
        return r.shelter_id === sh.shelter_id && rem > 0 && (availByType[r.item_type] || 0) > 0;
      });
      const totalOpen = matched.reduce((sum, r) => sum + (Number(r.qty_needed || 0) - Number(r.qty_allocated || 0)), 0);
      return { sh, matched, totalOpen };
    }).filter((x) => x.matched.length > 0);

    if (!matchingShelters.length) {
      sSel.appendChild(new Option("No open shelter needs match this centre's stock", ""));
      populateAssignItemsForShelter();
      return;
    }

    matchingShelters.forEach(({ sh, matched, totalOpen }) => {
      const kinds = matched.map((r) => ITEM_NAMES[r.item_type] || r.item_type).join(", ");
      sSel.appendChild(new Option(`${sh.name} (${totalOpen} open · ${kinds})`, sh.shelter_id));
    });
    if (prevSh && matchingShelters.some((x) => x.sh.shelter_id === prevSh)) sSel.value = prevSh;
    populateAssignItemsForShelter();
  }

  function populateAssignItemsForShelter() {
    if (!state) return;
    const pid = $("assignCentreSelect").value;
    const sid = $("assignShelterSelect").value;
    const box = $("assignItemsList");
    box.innerHTML = "";
    const submitBtn = $("assignSubmitBtn");

    if (!sid) {
      const empty = document.createElement("div");
      empty.className = "empty-box";
      empty.textContent = "Pick another centre with stock matching open shelter needs.";
      box.appendChild(empty);
      if (submitBtn) submitBtn.disabled = true;
      return;
    }

    const availByType = getCentreStockMap(pid);
    const reqs = (state.requests || []).filter((r) => {
      const rem = Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
      return r.shelter_id === sid && rem > 0 && (availByType[r.item_type] || 0) > 0;
    });

    if (!reqs.length) {
      const empty = document.createElement("div");
      empty.className = "empty-box";
      empty.textContent = "No matching items needed at this shelter.";
      box.appendChild(empty);
      if (submitBtn) submitBtn.disabled = true;
      return;
    }

    if (submitBtn) submitBtn.disabled = false;
    reqs.forEach((r, idx) => {
      const avail = availByType[r.item_type] || 0;
      const openNeed = Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
      const maxTake = Math.min(avail, openNeed);

      const row = document.createElement("label");
      row.className = "assign-item-row";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = idx === 0;
      cb.dataset.requestId = r.request_id;
      cb.dataset.itemType = r.item_type;

      const info = document.createElement("div");
      info.className = "assign-item-info";
      const title = document.createElement("strong");
      title.textContent = ITEM_NAMES[r.item_type] || r.item_type;
      const meta = document.createElement("span");
      meta.className = "nums";
      meta.textContent = `${avail} avail · ${openNeed} open`;
      info.append(title, meta);

      const qInp = document.createElement("input");
      qInp.type = "number";
      qInp.min = "1";
      qInp.max = String(maxTake);
      qInp.step = "1";
      qInp.inputMode = "numeric";
      qInp.value = String(Math.min(15, maxTake));
      qInp.disabled = !cb.checked;

      cb.addEventListener("change", () => {
        qInp.disabled = !cb.checked;
        if (cb.checked && (!qInp.value || Number(qInp.value) <= 0)) qInp.value = String(Math.min(15, maxTake));
      });

      row.append(cb, info, qInp);
      box.appendChild(row);
    });
  }

  function openAssignModal(volName) {
    if (!state) return;
    $("assignModalTitle").textContent = `Assign Run → ${volName}`;
    $("assignVolHidden").value = volName;
    const cSel = $("assignCentreSelect");
    cSel.innerHTML = "";
    state.points.forEach((p) => {
      const availMap = getCentreStockMap(p.point_id);
      const tot = Object.values(availMap).reduce((s, n) => s + n, 0);
      cSel.appendChild(new Option(`${p.name} (${tot} in stock)`, p.point_id));
    });
    populateAssignShelters();
    $("assignRunModal").classList.remove("hidden");
  }

  function openProofModal(claim) {
    if (!claim || !state) return;
    const r = state.requests.find((x) => x.request_id === claim.request_id);
    const sh = r && state.shelters.find((x) => x.shelter_id === r.shelter_id);
    $("photoModalTitle").textContent = "Delivery Proof";
    $("photoModalImg").src = claim.photo_url || "";
    $("photoModalMeta").textContent = `${claim.volunteer} · ${claim.qty} ${claim.item_type} → ${sh ? sh.name : "Shelter"}`;
    const geo = $("photoModalGeo");
    if (typeof claim.proof_distance_km === "number") {
      const ok = claim.proof_distance_km <= 0.8;
      geo.className = `geo-badge ${ok ? "verified" : "far"}`;
      geo.textContent = `${claim.proof_distance_km} km from shelter${ok ? " · Location verified" : ""}`;
    } else if (claim.photo_url) {
      geo.className = "geo-badge muted";
      geo.textContent = "Location unavailable";
    } else {
      geo.className = "geo-badge hidden";
    }
    const acts = $("photoModalActions");
    acts.innerHTML = "";
    if (currentUser && currentUser.role === "admin" && claim.status === "PROOF_SUBMITTED") {
      acts.classList.remove("hidden");
      const rej = document.createElement("button");
      rej.type = "button"; rej.className = "btn btn-warn btn-sm"; rej.textContent = "Request Retake";
      rej.onclick = () => { $("photoModal").classList.add("hidden"); runAction(() => Api.rejectProof({ claim_id: claim.claim_id })); };
      const okb = document.createElement("button");
      okb.type = "button"; okb.className = "btn btn-success btn-sm"; okb.textContent = "Approve & Deliver";
      okb.onclick = () => { $("photoModal").classList.add("hidden"); runAction(() => Api.deliver({ claim_id: claim.claim_id })); };
      acts.append(rej, okb);
    } else {
      acts.classList.add("hidden");
    }
    $("photoModal").classList.remove("hidden");
  }

  // GPS tracking & realistic stepping simulation
  function toggleLiveGps() {
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      $("volShareGpsBtn").textContent = "Share Live GPS";
      $("volGpsHint").textContent = "GPS paused";
      return;
    }
    if (!navigator.geolocation) return Render.toast("Geolocation unavailable — click Simulate GPS.", "info");
    $("volShareGpsBtn").textContent = "Stop Live GPS";
    $("volGpsHint").textContent = "Acquiring GPS...";
    gpsWatchId = navigator.geolocation.watchPosition(async (pos) => {
      const lat = Number(pos.coords.latitude.toFixed(6));
      const lng = Number(pos.coords.longitude.toFixed(6));
      $("volGpsHint").textContent = `Live (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      await Api.updateVolunteerLocation({ volunteer: currentUser.name, lat, lng }).catch(() => {});
      await refresh(true);
    }, (err) => {
      Render.toast(`GPS error: ${err.message}`, "err");
      navigator.geolocation.clearWatch(gpsWatchId); gpsWatchId = null;
      $("volShareGpsBtn").textContent = "Share Live GPS";
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
  }

  function simulateGpsStep() {
    return runAction(async () => {
      if (!state || !currentUser) return;
      const mine = state.claims.find((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status) && String(c.volunteer || "").toLowerCase() === String(currentUser.name || "").toLowerCase());
      let nextLat, nextLng, claimId = null;
      if (mine) {
        claimId = mine.claim_id;
        const p = state.points.find((x) => x.point_id === mine.point_id);
        const r = state.requests.find((x) => x.request_id === mine.request_id);
        const sh = r && state.shelters.find((x) => x.shelter_id === r.shelter_id);
        const fromLL = window.ReliefMap ? ReliefMap.getCoord(p, "point_id") : [77.5946, 12.9716];
        const toLL = window.ReliefMap ? ReliefMap.getCoord(sh, "shelter_id") : [77.5762, 12.9784];
        const curLat = typeof mine.volunteer_lat === "number" ? mine.volunteer_lat : fromLL[1];
        const curLng = typeof mine.volunteer_lng === "number" ? mine.volunteer_lng : fromLL[0];
        nextLat = Number((curLat + (toLL[1] - curLat) * 0.35).toFixed(6));
        nextLng = Number((curLng + (toLL[0] - curLng) * 0.35).toFixed(6));
      } else {
        const p = state.points[0] || { point_id: "cp_01" };
        const base = window.ReliefMap ? ReliefMap.getCoord(p, "point_id") : [77.5946, 12.9716];
        nextLat = Number((base[1] + (Math.random() - 0.5) * 0.012).toFixed(6));
        nextLng = Number((base[0] + (Math.random() - 0.5) * 0.012).toFixed(6));
      }
      await Api.updateVolunteerLocation({ volunteer: currentUser.name, lat: nextLat, lng: nextLng, claim_id: claimId });
      $("volGpsHint").textContent = `Simulated (${nextLat.toFixed(4)}, ${nextLng.toFixed(4)})`;
      await refresh(true);
      ctx.onLocateVolunteer(currentUser.name);
      Render.toast("Updated live person marker on map.", "ok");
    });
  }

  // Auth event bindings
  function switchAuthTab(mode) {
    const isLogin = mode === "login";
    $("authTabLogin").classList.toggle("active", isLogin);
    $("authTabLogin").setAttribute("aria-selected", String(isLogin));
    $("authTabSignup").classList.toggle("active", !isLogin);
    $("authTabSignup").setAttribute("aria-selected", String(!isLogin));
    $("loginForm").classList.toggle("hidden", !isLogin);
    $("signupForm").classList.toggle("hidden", isLogin);
    $("authErrorBox").classList.add("hidden");
  }
  $("authTabLogin").onclick = () => switchAuthTab("login");
  $("authTabSignup").onclick = () => switchAuthTab("signup");
  $("signupRole").onchange = (e) => $("signupShelterWrap").classList.toggle("hidden", e.target.value !== "shelter");

  document.querySelectorAll(".demo-chip").forEach((chip) => {
    chip.onclick = () => {
      switchAuthTab("login");
      $("loginEmail").value = chip.dataset.email;
      $("loginPassword").value = chip.dataset.pw;
    };
  });

  $("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await Api.login({ email: $("loginEmail").value.trim(), password: $("loginPassword").value });
      currentUser = res.user;
      applyRoleChrome();
      await refresh(false);
    } catch (err) {
      showAuth(err.message || "Sign in failed.");
    }
  };

  $("signupForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const role = $("signupRole").value;
      const res = await Api.register({
        name: $("signupName").value.trim(),
        email: $("signupEmail").value.trim(),
        password: $("signupPassword").value,
        role,
        shelter_id: role === "shelter" ? $("signupShelterSelect").value : null
      });
      currentUser = res.user;
      applyRoleChrome();
      await refresh(false);
      Render.toast(`Welcome to Blanket Run, ${currentUser.name}!`, "ok");
    } catch (err) {
      showAuth(err.message || "Could not create account.");
    }
  };

  $("logoutBtn").onclick = () => {
    if (gpsWatchId !== null) { navigator.geolocation.clearWatch(gpsWatchId); gpsWatchId = null; }
    Api.logout();
    currentUser = null;
    adminTab = "overview";
    activityFilter = "__all__";
    volSearch = "";
    pinnedPointId = null;
    focusedItemKey = null;
    snowbotBooted = false;
    if ($("volSearchInput")) $("volSearchInput").value = "";
    if ($("volShareGpsBtn")) $("volShareGpsBtn").textContent = "Share Live GPS";
    if ($("volGpsHint")) $("volGpsHint").textContent = "";
    if (Render.resetTransientUi) Render.resetTransientUi();
    $("snowbotMessages").innerHTML = "";
    $("snowbotPanel").classList.add("hidden");
    $("snowbotFab").setAttribute("aria-expanded", "false");
    showAuth();
  };

  // Coordinator sub-tabs & controls
  document.querySelectorAll(".subnav-tab").forEach((btn) => {
    btn.onclick = () => { setAdminTab(btn.dataset.tab); if (state) Render.all(state, currentUser, ctx); };
  });

  $("activityFilterSelect").onchange = (e) => {
    activityFilter = e.target.value;
    if (state) Render.all(state, currentUser, ctx);
  };
  $("filterLocateBtn").onclick = () => {
    if (activityFilter !== "__all__") ctx.onLocateVolunteer(activityFilter);
  };
  $("volSearchInput").oninput = (e) => {
    volSearch = e.target.value;
    if (state) Render.all(state, currentUser, ctx);
  };

  $("toggleAddVolBtn").onclick = () => $("addVolunteerForm").classList.toggle("hidden");
  $("cancelAddVolBtn").onclick = () => $("addVolunteerForm").classList.add("hidden");
  $("addVolunteerForm").onsubmit = (e) => {
    e.preventDefault();
    runAction(async () => {
      const name = $("newVolunteerInput").value.trim();
      const email = $("newVolunteerEmail").value.trim();
      const password = $("newVolunteerPassword").value;
      if (!name) throw new Error("Enter a volunteer name.");
      await Api.addVolunteer({ name, email: email || undefined, password: password || undefined });
      $("newVolunteerInput").value = ""; $("newVolunteerEmail").value = ""; $("newVolunteerPassword").value = "";
      $("addVolunteerForm").classList.add("hidden");
      Render.toast(email ? `Added ${name} with login account.` : `Added ${name}.`, "ok");
    });
  };

  $("toggleAddCentreBtn").onclick = () => {
    $("addCentreDrawer").classList.toggle("hidden");
    $("addBundleDrawer").classList.add("hidden");
  };
  $("cancelAddCentreBtn").onclick = () => $("addCentreDrawer").classList.add("hidden");
  $("addCentreDrawer").onsubmit = (e) => {
    e.preventDefault();
    runAction(async () => {
      const name = $("newCentreName").value.trim();
      const [lat, lng] = $("newCentreArea").value.split(",").map(Number);
      if (!name) throw new Error("Enter a centre name.");
      await Api.addPoint({ name, lat, lng });
      $("newCentreName").value = ""; $("addCentreDrawer").classList.add("hidden");
      Render.toast(`Added centre "${name}".`, "ok");
    });
  };

  $("toggleAddBundleBtn").onclick = () => {
    $("addBundleDrawer").classList.toggle("hidden");
    $("addCentreDrawer").classList.add("hidden");
  };
  $("cancelAddBundleBtn").onclick = () => $("addBundleDrawer").classList.add("hidden");
  $("addBundleDrawer").onsubmit = (e) => {
    e.preventDefault();
    runAction(async () => {
      const qty = Number($("addQtyInput").value);
      if (!Number.isInteger(qty) || qty <= 0) throw new Error("Enter quantity above 0.");
      await Api.addBundle({ point_id: $("addPointSelect").value, item_type: $("addTypeSelect").value, qty });
      $("addQtyInput").value = ""; $("addBundleDrawer").classList.add("hidden");
      Render.toast("Stock added.", "ok");
    });
  };

  $("shelterRequestForm").onsubmit = (e) => {
    e.preventDefault();
    runAction(async () => {
      const addQty = Number($("shFormQtyInput").value);
      if (!Number.isInteger(qtyOrAdd(addQty)) || addQty <= 0) throw new Error("Enter quantity above 0.");

      const item_type = $("shFormTypeSelect").value;
      const existing = (state.requests || []).find(
        (r) => r.shelter_id === currentUser.shelter_id && r.item_type === item_type
      );

      if (existing) {
        const baseNeed = Math.max(Number(existing.qty_needed || 0), Number(existing.qty_delivered || 0));
        const newTotal = baseNeed + addQty;
        await Api.updateRequest({ request_id: existing.request_id, qty_needed: newTotal });
        Render.toast(`Added ${addQty} more (${newTotal} total needed).`, "ok");
      } else {
        await Api.addRequest({ shelter_id: currentUser.shelter_id, item_type, qty_needed: addQty });
        Render.toast("Supply request saved.", "ok");
      }

      $("shFormQtyInput").value = "";
    });
  };
  function qtyOrAdd(v) { return v; }

  $("assignCentreSelect").onchange = populateAssignShelters;
  $("assignShelterSelect").onchange = populateAssignItemsForShelter;
  $("closeAssignModalBtn").onclick = $("cancelAssignBtn").onclick = () => $("assignRunModal").classList.add("hidden");
  $("assignRunForm").onsubmit = (e) => {
    e.preventDefault();
    const vol = $("assignVolHidden").value;
    const pointId = $("assignCentreSelect").value;
    const sid = $("assignShelterSelect").value;
    if (!sid) { Render.toast("Choose a shelter with an open need.", "err"); return; }

    const picked = [];
    $("assignItemsList").querySelectorAll(".assign-item-row").forEach((row) => {
      const cb = row.querySelector('input[type="checkbox"]');
      const qInp = row.querySelector('input[type="number"]');
      if (!cb || !cb.checked) return;
      const qty = Number(qInp && qInp.value);
      picked.push({
        request_id: cb.dataset.requestId,
        item_type: cb.dataset.itemType,
        qty
      });
    });

    if (!picked.length) { Render.toast("Select at least one item to assign.", "err"); return; }
    if (picked.some((x) => !Number.isInteger(x.qty) || x.qty <= 0)) {
      Render.toast("Enter a whole quantity (1+) for every selected item.", "err");
      return;
    }

    $("assignRunModal").classList.add("hidden");
    runAction(async () => {
      for (const it of picked) {
        const req = state.requests.find((r) => r.request_id === it.request_id);
        await Api.claim({
          point_id: pointId,
          item_type: it.item_type,
          qty: it.qty,
          request_id: it.request_id,
          volunteer: vol,
          expected_request_version: req ? req.version : 1
        });
      }
      const summary = picked.map((x) => `${x.qty} ${ITEM_NAMES[x.item_type] || x.item_type}`).join(", ");
      Render.toast(`Assigned ${summary} to ${vol}.`, "ok");
    });
  };

  $("refreshBtn").onclick = () => refresh(false);
  $("fitMapBtn").onclick = () => window.ReliefMap && ReliefMap.fitAll();
  $("volShareGpsBtn").onclick = toggleLiveGps;
  $("volSimGpsBtn").onclick = simulateGpsStep;
  $("awsArchBtn").onclick = () => $("awsModal").classList.remove("hidden");
  $("closeAwsModalBtn").onclick = () => $("awsModal").classList.add("hidden");
  $("closePhotoModalBtn").onclick = () => $("photoModal").classList.add("hidden");
  $("toggleDemoToolsBtn").onclick = () => $("demoToolsDrawer").classList.toggle("hidden");

  $("simRaviBtn").onclick = () => runAction(async () => {
    const busySet = new Set((state.claims || []).filter((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)).map((c) => String(c.volunteer || "").trim().toLowerCase()));
    const freeVol = (state.volunteers || []).find((v) => v.name && !busySet.has(v.name.trim().toLowerCase()));
    if (!freeVol) throw new Error("All volunteers are currently en route.");
    const b = state.bundles.find((x) => x.status === "AVAILABLE" && state.requests.some((r) => r.item_type === x.item_type && r.qty_needed - r.qty_allocated > 0));
    if (!b) throw new Error("No matching open stock and shelter need.");
    const r = state.requests.find((x) => x.item_type === b.item_type && r.qty_needed - r.qty_allocated > 0);
    const q = Math.min(b.qty, r.qty_needed - r.qty_allocated);
    await Api.claim({ point_id: b.point_id, item_type: b.item_type, qty: q, request_id: r.request_id, volunteer: freeVol.name, expected_request_version: r.version });
    Render.toast(`Simulated ${freeVol.name} picking up ${q} ${b.item_type}.`, "info");
  });

  $("simShelterBtn").onclick = () => runAction(async () => {
    const r = state.requests.find((x) => x.qty_allocated > x.qty_delivered) || state.requests[0];
    await Api.updateRequest({ request_id: r.request_id, qty_needed: Math.max(0, r.qty_delivered || 0) });
    Render.toast("Simulated shelter dropping need.", "info");
  });

  $("resetDemoBtn").onclick = () => runAction(async () => {
    await Api.resetLocal();
    Render.toast("Local demo cache reset.", "ok");
  });

  // Floating Snowbot AI Assistant
  async function askSnowbot(q) {
    const prompt = String(q || "").trim();
    if (!prompt) return;
    Render.appendChat("user", prompt);
    $("snowbotInput").value = "";
    try {
      const res = await Api.agentRecommend({
        prompt,
        role: currentUser ? currentUser.role : "volunteer",
        volunteer: currentUser ? currentUser.name : undefined
      }, state);
      if (res.weather) Render.renderWeatherBadge(res.weather);
      Render.appendChat("bot", res.advice || "Done.");
    } catch (err) {
      Render.appendChat("bot", `Couldn't check right now: ${err.message}`);
    }
  }

  $("snowbotFab").onclick = () => {
    const panel = $("snowbotPanel");
    const openNow = !panel.classList.toggle("hidden");
    $("snowbotFab").setAttribute("aria-expanded", String(openNow));
    if (openNow) Api.getWeather().then((w) => Render.renderWeatherBadge(w)).catch(() => {});
  };
  $("closeSnowbotBtn").onclick = () => {
    $("snowbotPanel").classList.add("hidden");
    $("snowbotFab").setAttribute("aria-expanded", "false");
  };
  $("snowbotForm").onsubmit = (e) => { e.preventDefault(); askSnowbot($("snowbotInput").value); };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      $("photoModal").classList.add("hidden");
      $("awsModal").classList.add("hidden");
      $("assignRunModal").classList.add("hidden");
      $("snowbotPanel").classList.add("hidden");
    }
  });

  // Boot
  (async function boot() {
    await refresh(true);
    const sess = Api.getSession();
    if (sess && sess.user) {
      let validUser = sess.user;
      if (Api.isAws()) {
        try {
          const verified = await Api.me();
          if (verified && verified.user) validUser = verified.user;
        } catch (err) {
          if (err && (err.status === 401 || err.code === "AUTH_REQUIRED" || err.code === "INVALID_TOKEN")) {
            Api.logout();
            showAuth("Session expired — please sign in again.");
            validUser = null;
          }
        }
      }
      if (validUser) {
        currentUser = validUser;
        applyRoleChrome();
        await refresh(false);
      }
    } else {
      showAuth();
    }
    const pollMs = ((window.APP_CONFIG && window.APP_CONFIG.POLL_SECONDS) || 8) * 1000;
    setInterval(() => {
      if (!currentUser) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      const anyModalOpen = ["photoModal", "awsModal", "assignRunModal"].some((id) => !$(id).classList.contains("hidden"));
      if (!["INPUT", "SELECT", "TEXTAREA"].includes(tag) && !anyModalOpen) refresh(true);
    }, pollMs);
  })();
})();
