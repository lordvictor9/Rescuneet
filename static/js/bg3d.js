"use strict";

/**
 * Real-Time 3D Interactive Highway & Telemetry Mesh Background (Canvas 3D Projection)
 * Gives the dashboard continuous depth without blocking clicks or heavy WebGL deps.
 */
(function init3DBackdrop() {
  const canvas = document.getElementById("bg-3d-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let width = 0;
  let height = 0;
  let pointerX = 0;
  let pointerY = 0;
  let offsetZ = 0;
  let alertMode = "normal"; // normal | warn | critical

  window.setResQNet3DBackdropMode = function (mode) {
    alertMode = mode || "normal";
  };

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width;
    canvas.height = height;
  }

  window.addEventListener("resize", resize);
  window.addEventListener("mousemove", (e) => {
    pointerX = (e.clientX / Math.max(1, width) - 0.5) * 2;
    pointerY = (e.clientY / Math.max(1, height) - 0.5) * 2;
  });

  resize();

  const nodes = Array.from({ length: 34 }, (_, i) => ({
    x: (Math.sin(i * 1.7) * 0.9) * 900,
    y: -120 - (i % 5) * 65,
    z: 100 + (i / 34) * 1400,
    size: 1.8 + (i % 3),
  }));

  function project(x, y, z) {
    const fov = 420;
    const scale = fov / (fov + z);
    const cx = width * 0.5 + pointerX * 36;
    const cy = height * 0.44 + pointerY * 18;
    return {
      sx: cx + x * scale,
      sy: cy + y * scale,
      scale,
    };
  }

  function frame() {
    ctx.clearRect(0, 0, width, height);

    const gridColor =
      alertMode === "critical"
        ? "rgba(239, 68, 68, 0.24)"
        : alertMode === "warn"
        ? "rgba(245, 158, 11, 0.22)"
        : "rgba(56, 189, 248, 0.20)";

    const laneColor =
      alertMode === "critical"
        ? "rgba(255, 46, 76, 0.48)"
        : "rgba(96, 165, 250, 0.36)";

    offsetZ = (offsetZ + 2.4) % 120;

    // 3D Perspective Highway Floor Grid
    ctx.lineWidth = 1;
    ctx.strokeStyle = gridColor;

    for (let gx = -1200; gx <= 1200; gx += 160) {
      const p1 = project(gx, 240, 40);
      const p2 = project(gx, 240, 1500);
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();
    }

    for (let gz = 60; gz <= 1500; gz += 120) {
      const zVal = gz - offsetZ;
      if (zVal < 20) continue;
      const left = project(-1200, 240, zVal);
      const right = project(1200, 240, zVal);
      ctx.beginPath();
      ctx.moveTo(left.sx, left.sy);
      ctx.lineTo(right.sx, right.sy);
      ctx.stroke();
    }

    // Center Highway Glowing Rails
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = laneColor;
    [-110, 110].forEach((lx) => {
      const p1 = project(lx, 238, 25);
      const p2 = project(lx, 238, 1450);
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();
    });

    // Floating 3D Telemetry Nodes
    nodes.forEach((n) => {
      n.z -= 2.2;
      if (n.z < 30) n.z = 1480;
      const p = project(n.x, n.y, n.z);
      const alpha = Math.max(0.08, Math.min(0.75, 1 - n.z / 1500));
      ctx.fillStyle =
        alertMode === "critical"
          ? `rgba(248, 113, 113, ${alpha})`
          : `rgba(147, 197, 253, ${alpha})`;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, Math.max(1, n.size * p.scale * 2.2), 0, Math.PI * 2);
      ctx.fill();
    });

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();
