window.Render = (() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const label = (t) => (t === "blanket" ? "Blankets" : "Jackets");
  const open = (r) => Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
  const shelterName = (s, shelterId) => (s.shelters.find((x) => x.shelter_id === shelterId) || {}).name || shelterId;
  const pointName = (s, pointId) => (s.points.find((x) => x.point_id === pointId) || {}).name || pointId;

  let bannerTimer = null;
  const selectedPhotos = new Map();
  const previewUrls = new Map();

  // Preserve transient form selections across 8-second background refreshes
  const savedQtyInputs = new Map();
  const savedShelterSelects = new Map();
  const savedRedirectSelects = new Map();
  const savedNeedInputs = new Map();

  function setPreviewSrc(claimId, file, imgEl) {
    if (previewUrls.has(claimId)) {
      URL.revokeObjectURL(previewUrls.get(claimId));
      previewUrls.delete(claimId);
    }
    if (file) {
      const url = URL.createObjectURL(file);
      previewUrls.set(claimId, url);
      imgEl.src = url;
      imgEl.classList.remove("hidden");
    } else {
      imgEl.src = "";
      imgEl.classList.add("hidden");
    }
  }

  function prunePhotoCache(claims) {
    const activeIds = new Set((claims || []).filter((c) => c.status === "CLAIMED").map((c) => c.claim_id));
    selectedPhotos.forEach((_, cid) => {
      if (!activeIds.has(cid)) selectedPhotos.delete(cid);
    });
    previewUrls.forEach((url, cid) => {
      if (!activeIds.has(cid)) {
        URL.revokeObjectURL(url);
        previewUrls.delete(cid);
      }
    });
  }

  function showSkeletons() {
    $("kpis").innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const sk = el("div", "kpi-card skeleton-card");
      sk.style.height = "84px";
      $("kpis").appendChild(sk);
    }
    $("pointsList").innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div>';
    $("requestsList").innerHTML = '<div class="skeleton-card"></div>';
    $("routeList").innerHTML = '<div class="skeleton-card"></div>';
  }

  function renderKpis(s) {
    const stock = s.bundles
      .filter((b) => b.status === "AVAILABLE")
      .reduce((sum, b) => sum + Number(b.qty || 0), 0);
    const need = s.requests.reduce((sum, r) => sum + Math.max(0, open(r)), 0);
    const road = s.requests.reduce((sum, r) => sum + Math.max(0, Number(r.qty_allocated || 0) - Number(r.qty_delivered || 0)), 0);
    const done = s.requests.reduce((sum, r) => sum + Number(r.qty_delivered || 0), 0);

    const cards = [
      ["In stock at centres", stock, "Available for pickup", "k-stock"],
      ["Open shelter need", need, "Remaining demand", "k-open"],
      ["On the road", road, "Assigned to volunteers", "k-road"],
      ["Delivered", done, "Handed over to shelters", "k-done"]
    ];

    const root = $("kpis");
    root.innerHTML = "";
    cards.forEach(([title, val, hint, cls]) => {
      const card = el("article", "kpi-card");
      card.append(
        el("span", "kpi-label", title),
        el("strong", `kpi-value ${cls}`, String(val)),
        el("span", "kpi-hint", hint)
      );
      root.appendChild(card);
    });
  }

  function renderVolunteers(s, me, ctx) {
    const root = $("volunteerList");
    root.innerHTML = "";

    const vols = s.volunteers || [];
    $("volunteerCountBadge").textContent = String(vols.length);

    if (!vols.length) {
      root.appendChild(el("div", "empty-box", "No volunteers added yet."));
      return;
    }

    const activeByVol = new Map();
    (s.claims || []).filter((c) => c.status === "CLAIMED").forEach((c) => {
      const k = String(c.volunteer || "").trim().toLowerCase();
      activeByVol.set(k, (activeByVol.get(k) || 0) + 1);
    });

    vols.forEach((v) => {
      const name = typeof v === "string" ? v : v.name;
      const key = name.toLowerCase();
      const isActive = key === String(me || "").trim().toLowerCase();
      const activeCount = activeByVol.get(key) || 0;

      const row = el("div", `volunteer-item${isActive ? " active" : ""}`);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(isActive));
      row.tabIndex = 0;

      const main = el("div", "volunteer-main");
      const avatar = el("span", "vol-avatar", name.slice(0, 1).toUpperCase());
      const nameEl = el("span", "vol-name", name);
      main.append(avatar, nameEl);

      const right = el("div", "vol-right");
      if (activeCount > 0) {
        right.appendChild(el("span", "tag tag-cl", `En Route (${activeCount})`));
        const locBtn = el("button", "vol-locate-btn", "Locate");
        locBtn.type = "button";
        locBtn.title = `Locate ${name} on the map`;
        locBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          ctx.onLocateVolunteer(name);
        });
        right.appendChild(locBtn);
      } else {
        right.appendChild(el("span", "tag tag-av", "Available"));
      }

      row.append(main, right);
      row.addEventListener("click", () => ctx.onSelectVolunteer(name));
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          ctx.onSelectVolunteer(name);
        }
      });

      root.appendChild(row);
    });
  }

  function renderPoints(s, me, ctx) {
    const root = $("pointsList");
    root.innerHTML = "";

    if (!s.points.length) {
      root.appendChild(el("div", "empty-box", "No distribution centres found."));
      return;
    }

    // Bring clicked/selected distribution centre to the top/front
    const orderedPoints = [...s.points].sort((a, b) => {
      if (ctx.pinnedPointId && a.point_id === ctx.pinnedPointId) return -1;
      if (ctx.pinnedPointId && b.point_id === ctx.pinnedPointId) return 1;
      return a.point_id.localeCompare(b.point_id);
    });

    orderedPoints.forEach((p) => {
      const isPinned = ctx.pinnedPointId === p.point_id;
      const card = el("article", `centre-card${isPinned ? " pinned" : ""}`);
      card.dataset.pointId = p.point_id;

      const bs = s.bundles.filter((b) => b.point_id === p.point_id);

      const top = el("div", "card-top");
      const titleBtn = el("button", "centre-title-btn", p.name);
      titleBtn.type = "button";
      titleBtn.title = "Bring this centre to the top";
      titleBtn.addEventListener("click", () => ctx.onPinCentre(p.point_id));
      top.appendChild(titleBtn);

      const chips = el("div", "summary-chips");
      if (isPinned) {
        chips.appendChild(el("span", "stat-chip pinned-chip", "Selected"));
      }

      // Consolidate unique item counts per centre (e.g. 20 + 8 blankets -> 28 blankets)
      const consolidated = ["blanket", "jacket"].map((t) => {
        const avQty = bs
          .filter((b) => b.item_type === t && b.status === "AVAILABLE")
          .reduce((sum, b) => sum + Number(b.qty || 0), 0);
        return { item_type: t, avQty };
      });

      consolidated.forEach(({ item_type, avQty }) => {
        if (avQty > 0) {
          chips.appendChild(el("span", "stat-chip av", `${avQty} ${label(item_type).toLowerCase()} ready`));
        }
      });

      const roadQty = bs.filter((b) => b.status === "CLAIMED").reduce((sum, b) => sum + Number(b.qty || 0), 0);
      const doneQty = bs.filter((b) => b.status === "DELIVERED").reduce((sum, b) => sum + Number(b.qty || 0), 0);
      if (roadQty) chips.appendChild(el("span", "stat-chip cl", `${roadQty} en route`));
      if (doneQty) chips.appendChild(el("span", "stat-chip", `${doneQty} delivered`));

      top.appendChild(chips);
      card.appendChild(top);

      const availableTypes = consolidated.filter((x) => x.avQty > 0);
      if (!availableTypes.length) {
        card.appendChild(el("div", "empty-box", "No stock currently available at this centre."));
      } else {
        const list = el("div", "bundle-list");

        availableTypes.forEach(({ item_type, avQty }) => {
          const rowKey = `${p.point_id}::${item_type}`;
          const isFocusedItem = ctx.focusedItemKey === rowKey;
          const row = el("div", `bundle-row${isFocusedItem ? " focused-item" : ""}`);
          row.dataset.itemKey = rowKey;

          const rowTop = el("div", "bundle-row-top");
          const item = el("div", "bundle-item");
          item.append(el("span", `item-dot ${item_type}`), el("span", "", `${avQty} ${label(item_type)}`));
          rowTop.append(item, el("span", "tag tag-av", "In stock"));

          const opts = s.requests.filter((r) => r.item_type === item_type && open(r) > 0);
          const controls = el("div", "bundle-dispatch-controls");

          const qtyInput = el("input", "bundle-qty-input");
          qtyInput.type = "number";
          qtyInput.min = "1";
          qtyInput.max = String(avQty);
          qtyInput.step = "1";
          qtyInput.inputMode = "numeric";
          qtyInput.setAttribute("aria-label", `Quantity of ${label(item_type)} to pick up from ${p.name}`);

          const sel = el("select");
          sel.setAttribute("aria-label", `Choose destination shelter for ${label(item_type)} from ${p.name}`);

          if (!s.requests.length) {
            sel.appendChild(new Option("No shelter requests", ""));
          } else if (!opts.length) {
            sel.appendChild(new Option("All shelter needs covered", ""));
          } else {
            opts.forEach((r) => {
              sel.appendChild(new Option(`${shelterName(s, r.shelter_id)} (needs ${open(r)})`, r.request_id));
            });
            const prevSel = savedShelterSelects.get(rowKey);
            if (prevSel && opts.some((r) => r.request_id === prevSel)) {
              sel.value = prevSel;
            }
          }

          const selectedReq = opts.find((r) => r.request_id === sel.value) || opts[0];
          const smartDefault = selectedReq ? Math.min(avQty, Math.max(1, open(selectedReq))) : avQty;
          const prevQty = savedQtyInputs.get(rowKey);
          qtyInput.value = prevQty && Number(prevQty) >= 1 && Number(prevQty) <= avQty ? prevQty : String(smartDefault);

          qtyInput.addEventListener("input", () => {
            savedQtyInputs.set(rowKey, qtyInput.value);
          });
          sel.addEventListener("change", () => {
            savedShelterSelects.set(rowKey, sel.value);
            const r = opts.find((x) => x.request_id === sel.value);
            if (r) {
              const suggested = Math.min(avQty, Math.max(1, open(r)));
              qtyInput.value = String(suggested);
              savedQtyInputs.set(rowKey, qtyInput.value);
            }
          });

          const btn = el("button", "btn btn-primary btn-sm", "Assign Pickup");
          btn.type = "button";
          btn.disabled = !opts.length;
          btn.addEventListener("click", () => {
            const chosenQty = Number(String(qtyInput.value || "").trim());
            ctx.onClaim({
              point_id: p.point_id,
              item_type,
              qty: chosenQty,
              request_id: sel.value
            });
          });

          controls.append(qtyInput, sel, btn);
          const hint = el("div", "assign-hint", `Assigning to ${me || "selected volunteer"} · Max ${avQty}`);
          row.append(rowTop, controls, hint);
          list.appendChild(row);
        });

        card.appendChild(list);
      }

      root.appendChild(card);
    });
  }

  function renderRequests(s, ctx) {
    const root = $("requestsList");
    root.innerHTML = "";

    if (!s.requests.length && Api.isAws()) {
      const box = el("div", "empty-box");
      box.appendChild(el("strong", "", "No shelter requests in live database yet"));
      box.appendChild(
        document.createTextNode(
          "Use + Add Request above to create one, or switch to Local Demo to explore sample data."
        )
      );
      const wrap = el("div", "empty-actions");
      const btn = el("button", "btn btn-primary btn-sm", "Switch to Local Demo");
      btn.type = "button";
      btn.onclick = () => ctx.onSwitchMode(false);
      wrap.appendChild(btn);
      box.appendChild(wrap);
      root.appendChild(box);
    }

    s.shelters.forEach((sh) => {
      const card = el("article", "shelter-card");
      // Deduplicate by item_type per shelter so successive updates never stack duplicate rows
      const rawReqs = s.requests.filter((r) => r.shelter_id === sh.shelter_id);
      const byType = new Map();
      rawReqs.forEach((r) => {
        const existing = byType.get(r.item_type);
        if (!existing || Number(r.changed_at || 0) >= Number(existing.changed_at || 0)) {
          byType.set(r.item_type, r);
        }
      });
      const reqs = Array.from(byType.values());

      const top = el("div", "card-top");
      top.appendChild(el("h3", "", sh.name));
      top.appendChild(el("span", "stat-chip", reqs.length ? `${reqs.length} active need${reqs.length === 1 ? "" : "s"}` : "No active requests"));
      card.appendChild(top);

      reqs.forEach((r) => {
        const row = el("div", "req-row");

        const head = el("div", "req-header");
        head.appendChild(el("span", "", `${label(r.item_type)}: ${r.qty_needed} needed`));
        if (r.changed_at && Date.now() - r.changed_at < 600000) {
          head.appendChild(el("span", "tag tag-ch", "Updated"));
        }

        const cap = Math.max(r.qty_needed, r.qty_allocated, 1);
        const bar = el("div", "progress-bar");
        const doneSeg = el("div", "progress-seg done");
        const roadSeg = el("div", "progress-seg road");
        doneSeg.style.width = `${Math.min(100, (r.qty_delivered / cap) * 100)}%`;
        roadSeg.style.width = `${Math.min(100, (Math.max(0, r.qty_allocated - r.qty_delivered) / cap) * 100)}%`;
        bar.append(doneSeg, roadSeg);

        const footer = el("div", "req-footer");
        const onRoad = Math.max(0, r.qty_allocated - r.qty_delivered);
        const remaining = Math.max(0, open(r));
        footer.appendChild(el("span", "nums", `${r.qty_delivered} delivered · ${onRoad} on road · ${remaining} open`));

        const editForm = el("div", "edit-need");
        const inp = el("input");
        inp.type = "number";
        inp.min = "0";
        inp.step = "1";
        inp.placeholder = "New need";
        inp.value = savedNeedInputs.get(r.request_id) || "";
        inp.setAttribute("aria-label", `Update ${label(r.item_type)} needed for ${sh.name}`);
        inp.addEventListener("input", () => savedNeedInputs.set(r.request_id, inp.value));

        const updBtn = el("button", "btn btn-ghost btn-sm", "Update");
        updBtn.type = "button";
        updBtn.onclick = () => {
          const val = inp.value;
          savedNeedInputs.delete(r.request_id);
          ctx.onUpdate(r.request_id, val);
        };
        editForm.append(inp, updBtn);
        footer.appendChild(editForm);

        row.append(head, bar, footer);

        if (open(r) < 0) {
          row.appendChild(
            el("div", "warn-callout", `Over-promised by ${-open(r)} items. Redirect or return an assigned pickup.`)
          );
        }

        card.appendChild(row);
      });

      root.appendChild(card);
    });
  }

  function renderRoute(s, me, ctx) {
    const activeName = me || "Volunteer";
    $("routeHeading").textContent = `${activeName}'s Route`;
    $("routeSub").textContent = `Assigned pickups and shelter drop-offs for ${activeName}`;

    const root = $("routeList");
    root.innerHTML = "";
    prunePhotoCache(s.claims);

    const mine = s.claims.filter(
      (c) => String(c.volunteer || "").trim().toLowerCase() === activeName.toLowerCase() && c.status === "CLAIMED"
    );
    $("routeCountBadge").textContent = String(mine.length);

    const trackBar = $("routeTrackBar");
    trackBar.innerHTML = "";
    if (mine.length) {
      trackBar.classList.remove("hidden");
      const hasLiveGps = mine.some((c) => typeof c.volunteer_lat === "number" && typeof c.volunteer_lng === "number");
      trackBar.appendChild(el("span", "", hasLiveGps ? `Live GPS active for ${activeName}` : `${activeName} en route`));
      const locateBtn = el("button", "btn btn-secondary btn-sm", `Locate ${activeName} on Map`);
      locateBtn.type = "button";
      locateBtn.addEventListener("click", () => ctx.onLocateVolunteer(activeName));
      trackBar.appendChild(locateBtn);
    } else {
      trackBar.classList.add("hidden");
    }

    if (!mine.length) {
      root.appendChild(
        el("div", "empty-box", `No active pickups for ${activeName} yet. Choose a quantity and shelter from Distribution Centres or apply the Best Route.`)
      );
      return;
    }

    // Order stops cleanly: compute total distance across pickups -> shelters
    if (mine.length > 1 && window.ReliefMap) {
      const pickupStops = new Set();
      const dropStops = new Set();
      let totalKm = 0;
      mine.forEach((c) => {
        const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
        const r = s.requests.find((x) => x.request_id === c.request_id);
        const pid = c.point_id || (b && b.point_id);
        const p = pid && s.points.find((x) => x.point_id === pid);
        const sh = r && s.shelters.find((x) => x.shelter_id === r.shelter_id);
        if (p) pickupStops.add(p.name);
        if (sh) dropStops.add(sh.name);
        if (p && sh) {
          const fromLL = ReliefMap.getCoord(p, "point_id");
          const toLL = ReliefMap.getCoord(sh, "shelter_id");
          totalKm += Number(ReliefMap.distanceKm(fromLL[1], fromLL[0], toLL[1], toLL[0]));
        }
      });
      const plan = el(
        "div",
        "route-plan-summary",
        `Combined Trip (${mine.length} pickups): ${Array.from(pickupStops).join(" + ")} → ${Array.from(dropStops).join(", ")} (~${totalKm.toFixed(1)} km)`
      );
      root.appendChild(plan);
    }

    mine.forEach((c) => {
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      if (!r) return;

      const itemType = c.item_type || (b && b.item_type) || "blanket";
      const pid = c.point_id || (b && b.point_id);
      const p = pid && s.points.find((x) => x.point_id === pid);
      const sh = s.shelters.find((x) => x.shelter_id === r.shelter_id);

      const card = el("article", "route-card");
      const top = el("div", "card-top");
      top.appendChild(el("h3", "", `${c.qty} ${label(itemType)}`));
      top.appendChild(el("span", "tag tag-cl", "In Transit"));

      const stops = el("div", "route-stops");
      stops.append(
        el("div", "", `Pick up: ${pointName(s, pid)}`),
        el("div", "", `Deliver to: ${shelterName(s, r.shelter_id)}`)
      );

      if (p && sh && window.ReliefMap) {
        const fromLL =
          typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number"
            ? [c.volunteer_lng, c.volunteer_lat]
            : ReliefMap.getCoord(p, "point_id");
        const toLL = ReliefMap.getCoord(sh, "shelter_id");
        const km = ReliefMap.distanceKm(fromLL[1], fromLL[0], toLL[1], toLL[0]);
        stops.append(el("div", "nums", `Estimated distance: ~${km} km`));
      }

      card.append(top, stops);

      if (open(r) < 0) {
        card.appendChild(
          el("div", "warn-callout", `${shelterName(s, r.shelter_id)} reduced demand by ${-open(r)}. Redirect or return this stock.`)
        );
      }

      // Optional S3 Delivery Proof Photo attachment
      const photoBox = el("div", "photo-box");
      const photoLabel = el("label", "photo-label", "Optional: delivery proof photo (Amazon S3)");
      const photoInput = el("input");
      photoInput.type = "file";
      photoInput.accept = "image/*";
      photoInput.setAttribute("capture", "environment");
      photoInput.setAttribute("aria-label", `Attach delivery photo for ${c.qty} ${label(itemType)}`);

      const preview = el("img", "photo-preview hidden");
      preview.alt = "Delivery proof preview";

      const existingFile = selectedPhotos.get(c.claim_id);
      if (existingFile) {
        setPreviewSrc(c.claim_id, existingFile, preview);
      }

      photoInput.addEventListener("change", () => {
        const file = photoInput.files && photoInput.files[0];
        if (file) {
          selectedPhotos.set(c.claim_id, file);
          setPreviewSrc(c.claim_id, file, preview);
        } else {
          selectedPhotos.delete(c.claim_id);
          setPreviewSrc(c.claim_id, null, preview);
        }
      });

      photoBox.append(photoLabel, photoInput, preview);
      card.appendChild(photoBox);

      const actions = el("div", "route-actions");
      const delBtn = el("button", "btn btn-primary btn-sm", "Mark Delivered");
      delBtn.type = "button";
      delBtn.onclick = () => {
        const file = selectedPhotos.get(c.claim_id) || null;
        selectedPhotos.delete(c.claim_id);
        ctx.onDeliver(c.claim_id, file);
      };

      const relBtn = el("button", "btn btn-warn btn-sm", "Return Stock");
      relBtn.type = "button";
      relBtn.onclick = () => {
        selectedPhotos.delete(c.claim_id);
        ctx.onRelease(c.claim_id);
      };

      actions.append(delBtn, relBtn);
      card.appendChild(actions);

      const alt = s.requests.filter((x) => x.request_id !== r.request_id && x.item_type === r.item_type && open(x) >= c.qty);
      if (alt.length) {
        const rd = el("div", "redirect-row");
        const sel = el("select");
        sel.setAttribute("aria-label", `Redirect ${c.qty} ${label(itemType)} to another shelter`);
        alt.forEach((a) => sel.appendChild(new Option(`${shelterName(s, a.shelter_id)} (needs ${open(a)})`, a.request_id)));
        const prevRd = savedRedirectSelects.get(c.claim_id);
        if (prevRd && alt.some((a) => a.request_id === prevRd)) sel.value = prevRd;
        sel.addEventListener("change", () => savedRedirectSelects.set(c.claim_id, sel.value));

        const goBtn = el("button", "btn btn-secondary btn-sm", "Redirect");
        goBtn.type = "button";
        goBtn.onclick = () => {
          savedRedirectSelects.delete(c.claim_id);
          ctx.onRedirect(c.claim_id, sel.value);
        };
        rd.append(sel, goBtn);
        card.appendChild(rd);
      }

      root.appendChild(card);
    });
  }

  function renderBestRoute(s, me, ctx) {
    const bar = $("bestRouteBar");
    const routes = LocalEngine.computeBestRoutes(s);
    const best = routes[0] || null;

    if (window.ReliefMap) {
      ReliefMap.drawBestRoute(best);
    }

    if (!best) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }

    bar.classList.remove("hidden");
    bar.innerHTML = "";

    const copy = el("div", "best-route-copy");
    copy.append(
      el("span", "best-route-badge", best.trips_saved > 0 ? "Best Multi-Stop Route" : "Best Route"),
      el("span", "", best.summary)
    );

    const actions = el("div", "map-toolbar");
    const applyBtn = el("button", "btn btn-primary btn-sm", `Assign to ${me || "Volunteer"}`);
    applyBtn.type = "button";
    applyBtn.addEventListener("click", () => ctx.onAssignBestRoute(best));
    actions.appendChild(applyBtn);

    bar.append(copy, actions);
  }

  function renderActivity(s, ctx) {
    const root = $("activityList");
    root.innerHTML = "";
    const recent = [...(s.claims || [])].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 6);

    if (!recent.length) {
      root.appendChild(el("li", "empty-box", "No pickups recorded yet."));
      return;
    }

    recent.forEach((c) => {
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      const li = el("li", "activity-item");
      const itemType = c.item_type || (b && b.item_type);
      const itemLabel = itemType ? label(itemType).toLowerCase() : "items";
      const target = r ? shelterName(s, r.shelter_id) : "shelter";
      const summary = `${c.volunteer} · ${c.status.toLowerCase()} ${c.qty} ${itemLabel} → ${target}`;
      li.appendChild(document.createTextNode(summary));
      li.appendChild(el("span", "activity-meta", new Date(c.created_at).toLocaleTimeString()));

      if (c.photo_url) {
        const viewBtn = el("button", "btn btn-secondary btn-sm photo-link-btn", "View Proof Photo");
        viewBtn.type = "button";
        viewBtn.onclick = () => ctx.onViewPhoto(c.photo_url, summary);
        li.appendChild(viewBtn);
      }

      root.appendChild(li);
    });
  }

  function renderAgent(agentResult, me, ctx) {
    if (!agentResult) return;
    $("agentAdviceText").textContent = agentResult.advice || "";
    const row = $("agentActionRow");
    row.innerHTML = "";

    if (agentResult.best_route) {
      row.classList.remove("hidden");
      const btn = el("button", "btn btn-primary btn-sm", `Apply Recommended Route for ${me || "Volunteer"}`);
      btn.type = "button";
      btn.addEventListener("click", () => ctx.onAssignBestRoute(agentResult.best_route));
      row.appendChild(btn);

      if (agentResult.engine === "amazon-bedrock") {
        row.appendChild(el("span", "stat-chip av", "Amazon Bedrock Live"));
      }
    } else {
      row.classList.add("hidden");
    }
  }

  function banner(msg, kind) {
    const b = $("banner");
    clearTimeout(bannerTimer);
    if (!msg) {
      b.className = "banner hidden";
      b.textContent = "";
      return;
    }
    b.textContent = msg;
    b.className = `banner ${kind || "info"}`;
    if (kind === "ok") {
      bannerTimer = setTimeout(() => b.classList.add("hidden"), 3500);
    }
  }

  return {
    showSkeletons,
    banner,
    renderAgent,
    all: (s, me, ctx) => {
      renderKpis(s);
      renderVolunteers(s, me, ctx);
      renderPoints(s, me, ctx);
      renderRequests(s, ctx);
      renderRoute(s, me, ctx);
      renderBestRoute(s, me, ctx);
      renderActivity(s, ctx);
      if (window.ReliefMap) {
        ReliefMap.update(s, {
          pinnedPointId: ctx.pinnedPointId,
          onCentreClick: ctx.onPinCentre,
          onCentreItemClick: ctx.onFocusCentreItem
        });
      }
    }
  };
})();
