"use strict";

/**
 * ResQNet Realistic 3D Virtual Vehicle Twin (Three.js r147)
 * X-Ray cutaway fastback sedan showing visible 3D Engine, ESP32-S3 ECU chip,
 * seated occupants inside the 5-seat cabin, fuel tank, EV battery pack, and
 * per-zone 3D Fire Alert beacons + live 3D-projected callout badges.
 */
class ResQNetCar3D {
  constructor(containerEl) {
    this.container = containerEl;
    this.phase = "cruise";
    this.exploded = false;
    this.autoRotate = true;
    this.showLabels = true;
    this.isDragging = false;
    this.prevPointer = { x: 0, y: 0 };
    this.targetOrbit = { yaw: -0.68, pitch: 0.34, distance: 6.1 };
    this.currentOrbit = { yaw: -0.68, pitch: 0.34, distance: 6.1 };
    this.targetRollRad = 0;
    this.targetPitchRad = 0;
    this.wheelSpeed = 0.08;
    this.fireRiskLevel = "NORMAL";
    this.irFlameDetected = false;
    this.engineTempC = null;
    this.fuelVaporPpm = null;
    this.zoneStates = {
      engine_bay: "STANDBY",
      fuel_tank: "STANDBY",
      ev_battery: "STANDBY",
      cabin_mist: "STANDBY",
    };
    // Default standby visual: driver + front passenger seated to demonstrate cabin layout
    this.seatOccupancy = [
      { id: "driver", occupied: true, evidence: "standby" },
      { id: "front_passenger", occupied: true, evidence: "standby" },
      { id: "rear_left", occupied: false, evidence: "standby" },
      { id: "rear_center", occupied: false, evidence: "standby" },
      { id: "rear_right", occupied: false, evidence: "standby" },
    ];
    this.disposed = false;

    if (typeof THREE === "undefined" || !containerEl) {
      this.fallback = true;
      return;
    }

    this._initScene();
    this._buildRealisticSedan();
    this._initLabelOverlay();
    this._bindInteractions();
    this._animate();
  }

  _initScene() {
    const w = Math.max(280, this.container.clientWidth || 520);
    const h = Math.max(200, this.container.clientHeight || 260);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 100);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.container.innerHTML = "";
    this.container.style.position = "relative";
    this.container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.AmbientLight(0xe0f2fe, 0.82));
    this.scene.add(new THREE.HemisphereLight(0xf0f9ff, 0x0b1c3a, 0.78));

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(5, 9, 6);
    this.scene.add(keyLight);

    const rimBlue = new THREE.DirectionalLight(0x38bdf8, 0.95);
    rimBlue.position.set(-7, 4, -6);
    this.scene.add(rimBlue);

    this.alertLight = new THREE.PointLight(0xff2e4c, 0.0, 9);
    this.alertLight.position.set(0, 2.5, 0);
    this.scene.add(this.alertLight);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(7.2, 64),
      new THREE.MeshPhongMaterial({ color: 0x071734, shininess: 95, transparent: true, opacity: 0.72 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.62;
    this.scene.add(floor);

    this.gridHelper = new THREE.GridHelper(18, 24, 0x38bdf8, 0x173262);
    this.gridHelper.position.y = -0.61;
    this.gridHelper.material.opacity = 0.26;
    this.gridHelper.material.transparent = true;
    this.scene.add(this.gridHelper);

    this.perimeterRing = new THREE.Mesh(
      new THREE.RingGeometry(2.68, 2.76, 72),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
    );
    this.perimeterRing.rotation.x = -Math.PI / 2;
    this.perimeterRing.position.y = -0.60;
    this.scene.add(this.perimeterRing);

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.container);
  }

  _buildSculptedBodyShape() {
    const s = new THREE.Shape();
    s.moveTo(-2.12, -0.14);
    s.lineTo(-2.18, 0.14);
    s.quadraticCurveTo(-2.18, 0.36, -1.96, 0.42);
    s.lineTo(-1.58, 0.48);
    s.bezierCurveTo(-1.26, 0.56, -0.96, 0.88, -0.58, 0.94);
    s.bezierCurveTo(-0.18, 0.99, 0.22, 0.98, 0.52, 0.90);
    s.bezierCurveTo(0.84, 0.76, 1.04, 0.52, 1.24, 0.46);
    s.bezierCurveTo(1.62, 0.42, 1.98, 0.34, 2.16, 0.20);
    s.quadraticCurveTo(2.26, 0.04, 2.18, -0.16);
    s.lineTo(1.76, -0.16);
    s.absarc(1.36, -0.16, 0.40, 0, Math.PI, false);
    s.lineTo(-0.96, -0.16);
    s.absarc(-1.36, -0.16, 0.40, 0, Math.PI, false);
    s.lineTo(-2.12, -0.14);
    return s;
  }

  _buildCanopyShape() {
    const s = new THREE.Shape();
    s.moveTo(-1.46, 0.48);
    s.bezierCurveTo(-1.14, 0.62, -0.88, 0.90, -0.52, 0.95);
    s.bezierCurveTo(-0.16, 1.00, 0.24, 0.99, 0.50, 0.91);
    s.bezierCurveTo(0.82, 0.77, 1.02, 0.53, 1.18, 0.48);
    s.lineTo(-1.46, 0.48);
    return s;
  }

  _createAlloyWheel() {
    const wg = new THREE.Group();
    const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.25, 32);
    tireGeo.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(tireGeo, new THREE.MeshPhongMaterial({ color: 0x111827, shininess: 22 })));

    const rotor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 0.06, 24),
      new THREE.MeshPhongMaterial({ color: 0x94a3b8, shininess: 110 })
    );
    rotor.rotation.x = Math.PI / 2;
    wg.add(rotor);

    const caliper = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.14, 0.12),
      new THREE.MeshPhongMaterial({ color: 0xdc2626, shininess: 90 })
    );
    caliper.position.set(0.12, 0.08, 0.05);
    wg.add(caliper);

    const rimMat = new THREE.MeshPhongMaterial({ color: 0xe2e8f0, shininess: 130 });
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.26, 16), rimMat);
    hub.rotation.x = Math.PI / 2;
    wg.add(hub);

    const outerBarrel = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.022, 10, 28), rimMat);
    outerBarrel.position.z = 0.11;
    wg.add(outerBarrel);

    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.42, 0.025), rimMat);
      spoke.rotation.z = (i * Math.PI) / 5;
      spoke.position.z = 0.115;
      wg.add(spoke);
    }
    return wg;
  }

  _createSeatedOccupant(colorHex = 0x38bdf8) {
    const person = new THREE.Group();
    const mat = new THREE.MeshPhongMaterial({
      color: colorHex,
      emissive: colorHex,
      emissiveIntensity: 0.28,
      shininess: 85,
      transparent: true,
      opacity: 0.94,
    });

    // Head
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 16), mat);
    head.position.set(0, 0.46, -0.02);
    person.add(head);

    // Neck
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.06, 10), mat);
    neck.position.set(0, 0.36, -0.02);
    person.add(neck);

    // Torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.28, 0.13), mat);
    torso.position.set(0, 0.21, -0.03);
    torso.rotation.x = -0.14;
    person.add(torso);

    // Thighs & Shins
    [-0.06, 0.06].forEach((lx) => {
      const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.22), mat);
      thigh.position.set(lx, 0.06, 0.09);
      const shin = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.18, 0.065), mat);
      shin.position.set(lx, -0.04, 0.19);
      person.add(thigh, shin);
    });

    // Arms reaching forward
    [-0.125, 0.125].forEach((ax) => {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.055, 0.22), mat);
      arm.position.set(ax, 0.24, 0.08);
      arm.rotation.x = 0.22;
      person.add(arm);
    });

    return person;
  }

  _buildEngineAndFuelAndBattery() {
    // 1. VISIBLE 3D ENGINE BLOCK ASSEMBLY (Front Bay z = +1.42)
    this.engineGroup = new THREE.Group();
    this.engineGroup.position.set(0, 0.08, 1.44);

    const blockMat = new THREE.MeshPhongMaterial({
      color: 0x94a3b8,
      emissive: 0x1e293b,
      shininess: 110,
    });
    const engineBlock = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.36, 0.64), blockMat);
    engineBlock.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(engineBlock.geometry),
        new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.7 })
      )
    );
    this.engineGroup.add(engineBlock);
    this.engineBlockMesh = engineBlock;

    // Dual Valve Covers + Intake Runners
    const coverMat = new THREE.MeshPhongMaterial({ color: 0xdc2626, shininess: 100 });
    [-0.22, 0.22].forEach((cx) => {
      const vc = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.56), coverMat);
      vc.position.set(cx, 0.22, 0);
      this.engineGroup.add(vc);
    });

    // Cooling Radiator at very front
    const radiator = new THREE.Mesh(
      new THREE.BoxGeometry(0.96, 0.28, 0.07),
      new THREE.MeshPhongMaterial({ color: 0x38bdf8, emissive: 0x0369a1, shininess: 90 })
    );
    radiator.position.set(0, 0.0, 0.44);
    this.engineGroup.add(radiator);

    // 4 Cylinder Piston Heads visible on top
    for (let i = 0; i < 4; i++) {
      const cyl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, 0.14, 12),
        new THREE.MeshPhongMaterial({ color: 0xf1f5f9, shininess: 120 })
      );
      cyl.position.set(0, 0.21, -0.21 + i * 0.14);
      this.engineGroup.add(cyl);
    }
    this.carRoot.add(this.engineGroup);

    // 2. VISIBLE 3D ESP32-S3 ECU CHIP MODULE (Mounted behind dashboard firewall z = +0.78)
    this.ecuGroup = new THREE.Group();
    this.ecuGroup.position.set(0, 0.34, 0.78);

    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.04, 0.20),
      new THREE.MeshPhongMaterial({ color: 0x059669, emissive: 0x064e3b, shininess: 80 })
    );
    pcb.rotation.x = 0.35;
    this.ecuGroup.add(pcb);

    // Silver ESP32-S3-WROOM-1 RF Shield Can
    const chipShield = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.045, 0.12),
      new THREE.MeshPhongMaterial({ color: 0xe2e8f0, shininess: 140 })
    );
    chipShield.position.set(-0.04, 0.04, 0);
    chipShield.rotation.x = 0.35;
    this.ecuGroup.add(chipShield);

    // Status LED + 4G/LoRa Telemetry Antenna Mast
    this.ecuLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.025, 10, 10),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    this.ecuLed.position.set(0.10, 0.04, 0.03);
    this.ecuGroup.add(this.ecuLed);

    const antenna = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, 0.014, 0.22, 8),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    antenna.position.set(0.13, 0.13, -0.05);
    this.ecuGroup.add(antenna);

    // Glowing ECU Beacon Halo
    this.ecuHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.22, 32),
      new THREE.MeshBasicMaterial({ color: 0x10b981, side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
    );
    this.ecuHalo.rotation.x = -Math.PI / 2;
    this.ecuHalo.position.set(0, 0.05, 0);
    this.ecuGroup.add(this.ecuHalo);
    this.carRoot.add(this.ecuGroup);

    // 3. VISIBLE FUEL TANK (Rear z = -1.52)
    this.fuelTankMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.16, 0.92, 18),
      new THREE.MeshPhongMaterial({ color: 0xf59e0b, emissive: 0x78350f, shininess: 80, transparent: true, opacity: 0.88 })
    );
    this.fuelTankMesh.rotation.z = Math.PI / 2;
    this.fuelTankMesh.position.set(0, 0.04, -1.52);
    this.carRoot.add(this.fuelTankMesh);

    // 4. UNDERBODY EV BATTERY PACK (z = 0.0)
    const evPack = new THREE.Mesh(
      new THREE.BoxGeometry(1.32, 0.12, 1.92),
      new THREE.MeshPhongMaterial({ color: 0x1d4ed8, emissive: 0x0b2545, shininess: 85, transparent: true, opacity: 0.88 })
    );
    evPack.position.set(0, -0.22, 0.0);
    evPack.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(evPack.geometry),
        new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 })
      )
    );
    this.batteryGroup.add(evPack);
    this.evPackMesh = evPack;
  }

  _buildRealisticSedan() {
    this.carRoot = new THREE.Group();
    this.scene.add(this.carRoot);

    this.chassisGroup = new THREE.Group();
    this.cabinGroup = new THREE.Group();
    this.interiorGroup = new THREE.Group();
    this.batteryGroup = new THREE.Group();
    this.wheels = [];
    this.carRoot.add(this.chassisGroup, this.interiorGroup, this.cabinGroup, this.batteryGroup);

    // 1. Translucent X-Ray Pearl-White Body Shell so internals are ALWAYS visible!
    const bodyGeo = new THREE.ExtrudeGeometry(this._buildSculptedBodyShape(), {
      depth: 1.56,
      bevelEnabled: true,
      bevelThickness: 0.14,
      bevelSize: 0.06,
      bevelSegments: 5,
      curveSegments: 24,
    });
    bodyGeo.translate(0, 0, -0.78);
    bodyGeo.rotateY(-Math.PI / 2);

    const xrayPaint = new THREE.MeshPhongMaterial({
      color: 0xf8fafc,
      specular: 0x93c5fd,
      shininess: 115,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.chassisGroup.add(new THREE.Mesh(bodyGeo, xrayPaint));

    const bodyEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(bodyGeo, 24),
      new THREE.LineBasicMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.65 })
    );
    this.chassisGroup.add(bodyEdges);

    // Aero Splitters, Skirts, Grille, LEDs, Mirrors
    const aeroMat = new THREE.MeshPhongMaterial({ color: 0x0f2d52, shininess: 80 });
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.05, 0.24), aeroMat);
    splitter.position.set(0, -0.17, 2.16);
    this.chassisGroup.add(splitter);

    [-0.86, 0.86].forEach((x) => {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.07, 1.92), aeroMat);
      skirt.position.set(x, -0.15, 0);
      this.chassisGroup.add(skirt);
    });

    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.05, 0.18), aeroMat);
    spoiler.position.set(0, 0.50, -2.02);
    spoiler.rotation.x = 0.22;
    this.chassisGroup.add(spoiler);

    const ledWhite = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
    [-0.64, 0.64].forEach((x) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.075, 0.10), ledWhite);
      hl.position.set(x, 0.18, 2.18);
      hl.rotation.y = x > 0 ? -0.18 : 0.18;
      this.chassisGroup.add(hl);
    });

    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(1.52, 0.065, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xff2e4c })
    );
    tailBar.position.set(0, 0.34, -2.16);
    this.chassisGroup.add(tailBar);

    [-0.95, 0.95].forEach((x) => {
      const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.09, 0.14), aeroMat);
      mirror.position.set(x, 0.48, 0.72);
      this.chassisGroup.add(mirror);
    });

    // 2. Clear Tinted Canopy Glass
    const canopyGeo = new THREE.ExtrudeGeometry(this._buildCanopyShape(), {
      depth: 1.34,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.05,
      bevelSegments: 4,
      curveSegments: 20,
    });
    canopyGeo.translate(0, 0, -0.67);
    canopyGeo.rotateY(-Math.PI / 2);

    this.cabinGroup.add(
      new THREE.Mesh(
        canopyGeo,
        new THREE.MeshPhongMaterial({
          color: 0x1e40af,
          specular: 0xe0f2fe,
          shininess: 140,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
        })
      )
    );
    this.cabinGroup.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(canopyGeo, 28),
        new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.72 })
      )
    );

    // 3. Visible 5-Seat Cabin + Seated People Inside
    const seatMat = new THREE.MeshPhongMaterial({ color: 0x1e293b, shininess: 40 });
    const seatCoords = [
      { id: "driver", pos: [0.36, 0.16, 0.24] },
      { id: "front_passenger", pos: [-0.36, 0.16, 0.24] },
      { id: "rear_left", pos: [-0.38, 0.16, -0.58] },
      { id: "rear_center", pos: [0.0, 0.16, -0.58] },
      { id: "rear_right", pos: [0.38, 0.16, -0.58] },
    ];
    this.occupantMeshes = {};
    seatCoords.forEach(({ id, pos }) => {
      const [x, y, z] = pos;
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.34), seatMat);
      base.position.set(x, y, z);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.38, 0.08), seatMat);
      back.position.set(x, y + 0.20, z - 0.14);
      back.rotation.x = -0.18;
      this.interiorGroup.add(base, back);

      const occupant = this._createSeatedOccupant(0x38bdf8);
      occupant.position.set(x, y + 0.05, z);
      this.interiorGroup.add(occupant);
      this.occupantMeshes[id] = occupant;
    });

    const steering = new THREE.Mesh(
      new THREE.TorusGeometry(0.11, 0.018, 8, 20),
      new THREE.MeshPhongMaterial({ color: 0xe2e8f0, shininess: 90 })
    );
    steering.position.set(0.36, 0.42, 0.56);
    steering.rotation.x = -0.35;
    this.interiorGroup.add(steering);

    // 4. Engine, ESP32-S3 ECU, Fuel Tank, EV Battery
    this._buildEngineAndFuelAndBattery();

    // 5. Four Multi-Spoke Alloy Wheels
    [
      [-0.86, -0.24, 1.36],
      [0.86, -0.24, 1.36],
      [-0.86, -0.24, -1.36],
      [0.86, -0.24, -1.36],
    ].forEach(([x, y, z]) => {
      const wg = this._createAlloyWheel();
      if (x < 0) wg.rotation.y = Math.PI;
      wg.position.set(x, y, z);
      this.carRoot.add(wg);
      this.wheels.push({ group: wg, baseY: y, baseX: x, isLeft: x < 0 });
    });

    // 6. Airbags
    const airbagMat = new THREE.MeshPhongMaterial({
      color: 0xe0f2fe,
      emissive: 0x0284c7,
      transparent: true,
      opacity: 0.72,
    });
    this.frontAirbags = new THREE.Group();
    [-0.36, 0.36].forEach((x) => {
      const bag = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 16), airbagMat);
      bag.position.set(x, 0.48, 0.50);
      this.frontAirbags.add(bag);
    });
    this.frontAirbags.scale.set(0.01, 0.01, 0.01);
    this.interiorGroup.add(this.frontAirbags);

    this.sideCurtains = new THREE.Group();
    [-0.64, 0.64].forEach((x) => {
      const cur = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.26, 1.44), airbagMat);
      cur.position.set(x, 0.60, -0.18);
      this.sideCurtains.add(cur);
    });
    this.sideCurtains.scale.set(0.01, 0.01, 0.01);
    this.interiorGroup.add(this.sideCurtains);

    // 7. Per-Zone Fire Alert Spheres + Particle Clouds
    const zoneCenters = {
      engine_bay: [0, 0.20, 1.44],
      fuel_tank: [0, 0.08, -1.52],
      ev_battery: [0, -0.22, 0.0],
      cabin_mist: [0, 0.66, -0.14],
    };
    this.zoneBeacons = {};
    this.suppressionClouds = {};
    Object.entries(zoneCenters).forEach(([key, center]) => {
      // Glowing Fire/Thermal Alert Core
      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0xff2e4c, transparent: true, opacity: 0.0, wireframe: true })
      );
      beacon.position.set(center[0], center[1], center[2]);
      this.carRoot.add(beacon);
      this.zoneBeacons[key] = beacon;

      // Particle Plume
      const count = 90;
      const positions = new Float32Array(count * 3);
      const baseOffsets = [];
      for (let i = 0; i < count; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const rad = 0.14 + Math.random() * 0.45;
        const ox = Math.sin(phi) * Math.cos(theta) * rad;
        const oy = Math.cos(phi) * rad * 0.7;
        const oz = Math.sin(phi) * Math.sin(theta) * rad;
        baseOffsets.push([ox, oy, oz]);
        positions[i * 3] = ox;
        positions[i * 3 + 1] = oy;
        positions[i * 3 + 2] = oz;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const pMat = new THREE.PointsMaterial({ color: 0xff2e4c, size: 0.09, transparent: true, opacity: 0.0 });
      const pts = new THREE.Points(pGeo, pMat);
      pts.position.set(center[0], center[1], center[2]);
      this.carRoot.add(pts);
      this.suppressionClouds[key] = { pts, baseOffsets };
    });
  }

  _initLabelOverlay() {
    this.labelOverlay = document.createElement("div");
    this.labelOverlay.className = "car-3d-labels-overlay";
    this.container.appendChild(this.labelOverlay);

    this.calloutSpecs = [
      { id: "engine", anchor: new THREE.Vector3(0, 0.44, 1.48), text: "ENGINE BAY", zoneKey: "engine_bay" },
      { id: "ecu", anchor: new THREE.Vector3(0.10, 0.56, 0.78), text: "ESP32-S3 ECU", zoneKey: null },
      { id: "occupants", anchor: new THREE.Vector3(0, 0.86, 0.05), text: "OCCUPANTS", zoneKey: "cabin_mist" },
      { id: "fuel", anchor: new THREE.Vector3(0, 0.28, -1.52), text: "FUEL TANK", zoneKey: "fuel_tank" },
      { id: "battery", anchor: new THREE.Vector3(0, -0.32, 0.0), text: "EV BATTERY", zoneKey: "ev_battery" },
    ];

    this.labelElements = {};
    this.calloutSpecs.forEach((spec) => {
      const el = document.createElement("div");
      el.className = `car-3d-pin-label pin-${spec.id}`;
      el.innerHTML = `<span class="pin-dot"></span><span class="pin-text">${spec.text}</span>`;
      this.labelOverlay.appendChild(el);
      this.labelElements[spec.id] = el;
    });
  }

  _updateProjectedLabels() {
    if (!this.labelOverlay || !this.camera || !this.renderer) return;
    this.labelOverlay.style.display = this.showLabels ? "block" : "none";
    if (!this.showLabels) return;

    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w <= 0 || h <= 0) return;

    const occCount = this.seatOccupancy.filter((s) => s.occupied).length;

    this.calloutSpecs.forEach((spec) => {
      const el = this.labelElements[spec.id];
      const worldPos = spec.anchor.clone();
      // Apply exploded offsets so labels stay attached cleanly
      if (this.exploded && spec.id === "battery") worldPos.y -= 0.52;
      if (this.exploded && spec.id === "occupants") worldPos.y += 0.1;
      worldPos.applyMatrix4(this.carRoot.matrixWorld);

      const projected = worldPos.project(this.camera);
      if (projected.z > 1) {
        el.style.opacity = "0";
        return;
      }
      const x = (projected.x * 0.5 + 0.5) * w;
      const y = (-projected.y * 0.5 + 0.5) * h;

      el.style.left = `${x.toFixed(1)}px`;
      el.style.top = `${y.toFixed(1)}px`;
      el.style.opacity = "1";

      const txtEl = el.querySelector(".pin-text");
      el.classList.remove("fire-alert", "foam-active", "safe-ok");

      if (spec.id === "occupants") {
        txtEl.textContent = `PEOPLE INSIDE: ${occCount}`;
      } else if (spec.id === "ecu") {
        txtEl.textContent = "ESP32-S3 ECU CHIP";
      } else if (spec.id === "engine") {
        const st = this.zoneStates.engine_bay;
        if (this.irFlameDetected || this.fireRiskLevel === "CRITICAL_ACTIVE_FIRE" || st === "AUTO_DISCHARGED" || st === "MANUAL_DISCHARGED") {
          el.classList.add("fire-alert");
          txtEl.textContent = `ENGINE FIRE ALERT${this.engineTempC != null ? ` (${this.engineTempC}°C)` : ""}`;
        } else if (this.fireRiskLevel === "HIGH_FIRE_IGNITION_RISK" || this.fireRiskLevel === "ELEVATED_OVERHEAT_RISK") {
          el.classList.add("fire-alert");
          txtEl.textContent = `ENGINE OVERHEAT${this.engineTempC != null ? ` (${this.engineTempC}°C)` : ""}`;
        } else {
          txtEl.textContent = `ENGINE${this.engineTempC != null ? ` (${this.engineTempC}°C)` : ""}`;
        }
      } else if (spec.id === "fuel") {
        const st = this.zoneStates.fuel_tank;
        if (st === "AUTO_DISCHARGED" || st === "MANUAL_DISCHARGED" || this.fireRiskLevel === "HIGH_FIRE_IGNITION_RISK" || this.fireRiskLevel === "CRITICAL_ACTIVE_FIRE") {
          el.classList.add("fire-alert");
          txtEl.textContent = `FUEL FIRE RISK${this.fuelVaporPpm != null ? ` (${Math.round(this.fuelVaporPpm)}ppm)` : ""}`;
        } else {
          txtEl.textContent = "FUEL TANK";
        }
      } else if (spec.id === "battery") {
        const st = this.zoneStates.ev_battery;
        if (st === "AUTO_DISCHARGED" || st === "MANUAL_DISCHARGED") {
          el.classList.add("fire-alert");
          txtEl.textContent = "BATTERY FIRE / MIST";
        } else {
          txtEl.textContent = "EV BATTERY";
        }
      }
    });
  }

  _bindInteractions() {
    const dom = this.renderer.domElement;
    dom.style.cursor = "grab";

    dom.addEventListener("pointerdown", (e) => {
      this.isDragging = true;
      this.autoRotate = false;
      this.prevPointer = { x: e.clientX, y: e.clientY };
      dom.style.cursor = "grabbing";
    });

    window.addEventListener("pointermove", (e) => {
      if (!this.isDragging || this.disposed) return;
      const dx = e.clientX - this.prevPointer.x;
      const dy = e.clientY - this.prevPointer.y;
      this.prevPointer = { x: e.clientX, y: e.clientY };
      this.targetOrbit.yaw -= dx * 0.01;
      this.targetOrbit.pitch = Math.max(0.06, Math.min(1.25, this.targetOrbit.pitch + dy * 0.008));
    });

    window.addEventListener("pointerup", () => {
      if (this.isDragging) {
        this.isDragging = false;
        dom.style.cursor = "grab";
      }
    });

    dom.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.targetOrbit.distance = Math.max(3.6, Math.min(10.5, this.targetOrbit.distance + e.deltaY * 0.004));
      },
      { passive: false }
    );
  }

  setCameraPreset(preset) {
    this.autoRotate = preset === "iso";
    const map = {
      iso: { yaw: -0.68, pitch: 0.34, distance: 6.1 },
      top: { yaw: 0.0, pitch: 1.24, distance: 6.8 },
      side: { yaw: Math.PI / 2, pitch: 0.14, distance: 6.0 },
      front: { yaw: 0.12, pitch: 0.24, distance: 5.4 },
      under: { yaw: -0.78, pitch: 0.08, distance: 6.0 },
    };
    if (map[preset]) Object.assign(this.targetOrbit, map[preset]);
  }

  setExploded(exploded) {
    this.exploded = Boolean(exploded);
  }

  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
  }

  setShowLabels(visible) {
    this.showLabels = Boolean(visible);
  }

  updateFromPhaseAndIncident(phase, incident = null) {
    this.phase = phase;
    if (incident) {
      const dyn = incident.context_packet.impact_and_power;
      const vh = incident.context_packet.vehicle_and_hazards;
      const seats = incident.context_packet.passengers_and_seats?.seats || [];

      this.targetRollRad = (Number(dyn.mpu6050_roll_deg?.value || 0) * Math.PI) / 180;
      this.targetPitchRad = (Number(dyn.mpu6050_pitch_deg?.value || 0) * Math.PI) / 180;
      this.wheelSpeed = phase === "cruise" ? Math.max(0.05, Number(dyn.speed_kmph?.value || 0) * 0.0022) : 0;
      this.airbagsDeployed = incident.active_protection.front_airbags?.value !== "STANDBY";
      this.fireRiskLevel = incident.fire_risk_level || "NORMAL";
      this.irFlameDetected = Boolean(vh.ir_flame_detected?.value);
      this.engineTempC = vh.engine_temp_c?.value ?? null;
      this.fuelVaporPpm = vh.fuel_vapor_ppm?.value ?? null;

      const zones = incident.suppression?.zones || {};
      Object.keys(this.zoneStates).forEach((k) => {
        this.zoneStates[k] = zones[k]?.status || "STANDBY";
      });

      if (seats.length) {
        this.seatOccupancy = seats.map((s) => ({
          id: s.seat_id,
          occupied: s.occupied === true,
          evidence: s.evidence,
        }));
      }
    } else {
      this.targetRollRad = phase === "impact" ? -0.26 : 0;
      this.targetPitchRad = phase === "impact" ? 0.12 : 0;
      this.wheelSpeed = phase === "cruise" ? 0.10 : 0;
      this.airbagsDeployed = phase === "airbags" || phase === "foam" || phase === "rescue";
      this.fireRiskLevel = phase === "foam" ? "CRITICAL_ACTIVE_FIRE" : "NORMAL";
      this.irFlameDetected = phase === "foam";
      this.engineTempC = null;
      this.fuelVaporPpm = null;
      const foamOn = phase === "foam";
      Object.keys(this.zoneStates).forEach((k) => {
        this.zoneStates[k] = foamOn ? "MANUAL_DISCHARGED" : "STANDBY";
      });
      this.seatOccupancy = [
        { id: "driver", occupied: true, evidence: "standby" },
        { id: "front_passenger", occupied: true, evidence: "standby" },
        { id: "rear_left", occupied: false, evidence: "standby" },
        { id: "rear_center", occupied: false, evidence: "standby" },
        { id: "rear_right", occupied: false, evidence: "standby" },
      ];
    }

    // Update seated 3D figures visibility & color
    this.seatOccupancy.forEach((s) => {
      const mesh = this.occupantMeshes[s.id];
      if (!mesh) return;
      mesh.visible = Boolean(s.occupied);
      const col = s.evidence === "estimated" ? 0xf59e0b : 0x38bdf8;
      mesh.traverse((child) => {
        if (child.isMesh && child.material) {
          child.material.color.setHex(col);
          child.material.emissive.setHex(col);
        }
      });
    });
  }

  resize() {
    if (!this.renderer || !this.camera || !this.container) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _animate() {
    if (this.disposed) return;
    requestAnimationFrame(() => this._animate());

    const t = performance.now() * 0.0022;
    if (this.autoRotate && !this.isDragging) {
      this.targetOrbit.yaw += 0.0042;
    }

    this.currentOrbit.yaw += (this.targetOrbit.yaw - this.currentOrbit.yaw) * 0.09;
    this.currentOrbit.pitch += (this.targetOrbit.pitch - this.currentOrbit.pitch) * 0.09;
    this.currentOrbit.distance += (this.targetOrbit.distance - this.currentOrbit.distance) * 0.09;

    const r = this.currentOrbit.distance;
    const cp = Math.cos(this.currentOrbit.pitch);
    this.camera.position.set(
      Math.sin(this.currentOrbit.yaw) * cp * r,
      Math.sin(this.currentOrbit.pitch) * r + 0.32,
      Math.cos(this.currentOrbit.yaw) * cp * r
    );
    this.camera.lookAt(0, 0.24, 0);

    this.carRoot.rotation.z += (this.targetRollRad - this.carRoot.rotation.z) * 0.08;
    this.carRoot.rotation.x += (this.targetPitchRad - this.carRoot.rotation.x) * 0.08;

    const targetCabinY = this.exploded ? 0.78 : 0;
    const targetBatY = this.exploded ? -0.52 : 0;
    const targetShellY = this.exploded ? 0.16 : 0;
    this.cabinGroup.position.y += (targetCabinY - this.cabinGroup.position.y) * 0.1;
    this.batteryGroup.position.y += (targetBatY - this.batteryGroup.position.y) * 0.1;
    this.chassisGroup.position.y += (targetShellY - this.chassisGroup.position.y) * 0.1;

    this.wheels.forEach((w) => {
      w.group.rotation.x += w.isLeft ? -this.wheelSpeed : this.wheelSpeed;
      const targetX = this.exploded ? w.baseX * 1.32 : w.baseX;
      w.group.position.x += (targetX - w.group.position.x) * 0.1;
    });

    // Pulse ESP32-S3 ECU LED & Halo
    const ledPulse = 0.75 + 0.25 * Math.sin(t * 4);
    this.ecuHalo.scale.set(ledPulse, ledPulse, 1);

    // Glow Engine Block when overheating / fire risk
    const engineHot =
      this.irFlameDetected ||
      this.fireRiskLevel === "CRITICAL_ACTIVE_FIRE" ||
      this.fireRiskLevel === "HIGH_FIRE_IGNITION_RISK" ||
      this.fireRiskLevel === "ELEVATED_OVERHEAT_RISK";
    if (this.engineBlockMesh) {
      this.engineBlockMesh.material.emissive.setHex(engineHot ? 0xb91c1c : 0x1e293b);
    }

    const bagTarget = this.airbagsDeployed ? 1.0 : 0.01;
    this.frontAirbags.scale.lerp(new THREE.Vector3(bagTarget, bagTarget, bagTarget), 0.14);
    this.sideCurtains.scale.lerp(new THREE.Vector3(bagTarget, bagTarget, bagTarget), 0.14);

    // Per-Zone Fire Beacons & Particle Clouds
    let anyDischarged = false;
    Object.entries(this.suppressionClouds).forEach(([k, cloud], idx) => {
      const st = this.zoneStates[k];
      const active = st === "AUTO_DISCHARGED" || st === "MANUAL_DISCHARGED";
      const armed = st === "ARMED";
      const ext = st === "CONFIRMED_EXTINGUISHED";
      const beacon = this.zoneBeacons[k];

      if (active || armed || (engineHot && k === "engine_bay")) {
        anyDischarged = true;
        beacon.material.color.setHex(armed ? 0xf59e0b : 0xff2e4c);
        beacon.material.opacity = 0.55 + 0.3 * Math.sin(t * 4 + idx);
        const bs = 0.9 + 0.3 * Math.sin(t * 3 + idx);
        beacon.scale.set(bs, bs, bs);
      } else {
        beacon.material.opacity = 0;
      }

      if (active || ext) {
        cloud.pts.material.color.setHex(ext ? 0x10b981 : k === "cabin_mist" || k === "ev_battery" ? 0x38bdf8 : 0xff2e4c);
        cloud.pts.material.opacity = active ? 0.88 : 0.45;
        const pulse = 0.85 + 0.35 * ((t * 0.9 + idx * 0.3) % 1);
        const posArr = cloud.pts.geometry.attributes.position.array;
        for (let i = 0; i < cloud.baseOffsets.length; i++) {
          const [bx, by, bz] = cloud.baseOffsets[i];
          posArr[i * 3] = bx * pulse;
          posArr[i * 3 + 1] = by * pulse + Math.sin(t * 3 + i) * 0.03;
          posArr[i * 3 + 2] = bz * pulse;
        }
        cloud.pts.geometry.attributes.position.needsUpdate = true;
        cloud.pts.rotation.y += 0.025;
      } else {
        cloud.pts.material.opacity = 0;
      }
    });

    if (this.phase === "impact" || anyDischarged || engineHot) {
      this.perimeterRing.material.color.setHex(0xff2e4c);
      this.alertLight.intensity = 1.4 + 0.6 * Math.sin(t * 3);
    } else if (this.phase === "rescue") {
      this.perimeterRing.material.color.setHex(0x10b981);
      this.alertLight.intensity = 0;
    } else {
      this.perimeterRing.material.color.setHex(0x38bdf8);
      this.alertLight.intensity = 0;
    }

    if (this.phase === "cruise") {
      this.gridHelper.position.z = ((t * 1.8) % 0.75) - 0.375;
    }

    this.carRoot.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
    this._updateProjectedLabels();
  }
}

window.ResQNetCar3D = ResQNetCar3D;
