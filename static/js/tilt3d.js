"use strict";

/**
 * Per-element 3D Spatial Tilt & Specular Bevel Engine
 * Gives every card and interactive panel subtle physical 3D rotation and depth on hover.
 */
(function initPerElement3D() {
  const SELECTOR = ".kpi-card, .subcard, .dir-card, .bed-desk-card, .model-card, .incident-card, .agency-card, .hospital-card";

  document.addEventListener("pointermove", (e) => {
    const card = e.target.closest(SELECTOR);
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const rx = (0.5 - ny) * 5.2;
    const ry = (nx - 0.5) * 6.4;

    card.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
    card.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
    card.style.setProperty("--mx", `${(nx * 100).toFixed(1)}%`);
    card.style.setProperty("--my", `${(ny * 100).toFixed(1)}%`);
    card.classList.add("tilting-3d");
  });

  document.addEventListener(
    "pointerout",
    (e) => {
      const card = e.target.closest(SELECTOR);
      if (!card) return;
      if (e.relatedTarget && card.contains(e.relatedTarget)) return;
      card.classList.remove("tilting-3d");
      card.style.removeProperty("--rx");
      card.style.removeProperty("--ry");
    },
    true
  );

  window.staggerLayerCards = function (rootEl) {
    if (!rootEl) return;
    const items = rootEl.querySelectorAll(
      ".panel, .subcard, .kpi-card, .dir-card, .bed-desk-card, .model-card, .guide-step-item"
    );
    items.forEach((el, idx) => {
      el.style.setProperty("--stagger", String(Math.min(idx, 12)));
      el.classList.remove("cascade-3d-in");
      void el.offsetWidth;
      el.classList.add("cascade-3d-in");
    });
  };
})();
