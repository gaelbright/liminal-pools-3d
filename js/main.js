// ============================================================================
// main.js — Core Non-Linear Gameplay Loop, Buoyancy/Collision Physics & State
// ============================================================================

import { clamp, lerp } from './math.js';
import { createPoolroomsWorld, CELL, GRID_W, GRID_H, CIRCUIT_LEVELS, ZONES } from './world.js';
import { PoolroomsRenderer } from './renderer.js';
import { NatatoriumAudio } from './audio.js';
import { GameUI } from './ui.js';

class LiminalPoolsGame {
  constructor() {
    this.canvas = document.getElementById('gl-canvas');
    this.world = createPoolroomsWorld();
    this.renderer = new PoolroomsRenderer(this.canvas, this.world);
    this.audio = new NatatoriumAudio();

    // Player & World Dynamic State
    this.state = {
      time: 0,
      started: false,
      camX: this.world.spawn.x,
      camY: this.world.spawn.y + 1.62,
      camZ: this.world.spawn.z,
      feetY: this.world.spawn.y,
      yaw: this.world.spawn.yaw,
      pitch: this.world.spawn.pitch,

      crouching: false,
      flashlight: false,
      currentZone: 0,
      underwaterAmt: 0.0,

      // Dynamic Dual Hydraulic Circuits
      circuitADrained: false,
      circuitBDrained: false,
      waterA: CIRCUIT_LEVELS.A_HIGH,
      waterB: CIRCUIT_LEVELS.B_HIGH,
      targetWaterA: CIRCUIT_LEVELS.A_HIGH,
      targetWaterB: CIRCUIT_LEVELS.B_HIGH,
      wetMarkA: CIRCUIT_LEVELS.A_HIGH + 0.14,
      wetMarkB: CIRCUIT_LEVELS.B_HIGH + 0.14,

      // Non-linear progression & multiple endings
      solarPortalUnlocked: false,
      deepPortalUnlocked: false,
      lucidMode: false,
      discoveredEndings: new Set(),
      visitedZones: new Set([0]),

      activePrompt: null
    };

    this.activeTarget = null;
    this.walkBobPhase = 0;
    this.stepDistanceAccum = 0;
    this.submergedHintCooldown = 0;
    this.echoCooldown = 0;

    // FPS counter for adaptive settings readout
    this.fpsFrames = 0;
    this.fpsTimer = 0;
    this.currentFps = 60;

    this.ui = new GameUI({
      onStartGame: () => this._startGame(),
      onUserGesture: () => this.audio.init(),
      onToggleFlashlight: () => this._toggleFlashlight(),
      onToggleCrouch: () => this._toggleCrouch(),
      onEchoPing: () => this._emitEchoPing(),
      onInteract: () => this._triggerInteract(),
      onScreenTap: () => {
        if (this.activeTarget) this._triggerInteract();
      },
      onChangeQuality: (q) => this.renderer.setQualityPreset(q),
      onChangeVolume: (v) => this.audio.setVolume(v),
      onRequestMapRender: () => this.ui.renderBlueprintMap(this.world, this.state)
    });

    // Reveal initial Atrium area on blueprint map
    this._markVisitedAround(this.state.camX, this.state.camZ);
    this.renderer.addRipple(this.state.camX, this.state.camZ - 2.6, 0.1, 0.85);

    window.addEventListener('resize', () => this.renderer.resize(false));

    this.lastTime = performance.now();
    requestAnimationFrame((now) => this._loop(now));
  }

  _startGame() {
    this.state.started = true;
    this.audio.init();
    this.renderer.addRipple(this.state.camX, this.state.camZ - 1.8, this.state.time, 1.0);
    this.ui.showToast(
      'El Atrio Solar',
      '4 rutas abiertas. Explora libremente, gira válvulas hidráulicas o usa el Pulso de Eco.',
      5200
    );
  }

  _toggleFlashlight() {
    this.audio.init();
    this.state.flashlight = !this.state.flashlight;
    if (navigator.vibrate) navigator.vibrate(12);
    this.ui.showToast(
      this.state.flashlight ? 'Linterna Sumergible: Encendida' : 'Linterna Sumergible: Apagada',
      'Útil en túneles drenados y en la Cisterna Esmeralda.',
      2100
    );
  }

  _toggleCrouch() {
    this.state.crouching = !this.state.crouching;
    if (navigator.vibrate) navigator.vibrate(10);
  }

  _emitEchoPing() {
    this.audio.init();
    if (this.echoCooldown > 0) return;
    this.echoCooldown = 1.4;
    if (navigator.vibrate) navigator.vibrate([14, 40, 18]);

    // Create expanding visual ripple ring around player's feet in water
    this.renderer.addRipple(this.state.camX, this.state.camZ, this.state.time, 1.65);

    // Find nearest unactivated Resonator (or unlocked Exit Portal if >= 3 tuned)
    let nearest = null;
    let bestDist = Infinity;
    for (const r of this.world.resonators) {
      if (r.activated) continue;
      const d = Math.hypot(r.x - this.state.camX, r.z - this.state.camZ);
      if (d < bestDist) {
        bestDist = d;
        nearest = r;
      }
    }

    if (nearest) {
      nearest.echoHinted = true;
      // Compute stereo pan relative to camera right vector (cos(yaw), 0, -sin(yaw))
      const dx = nearest.x - this.state.camX;
      const dz = nearest.z - this.state.camZ;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      const rightX = Math.cos(this.state.yaw);
      const rightZ = -Math.sin(this.state.yaw);
      const fwdX = -Math.sin(this.state.yaw);
      const fwdZ = -Math.cos(this.state.yaw);

      const pan = clamp((dx * rightX + dz * rightZ) / len, -0.95, 0.95);
      const fwdDot = (dx * fwdX + dz * fwdZ) / len;
      const delaySec = clamp(len / 34.0, 0.28, 1.25);

      this.audio.playEchoPing(pan, delaySec, nearest.freq, true);

      let dirWord = 'frente a ti';
      if (fwdDot < -0.45) dirWord = 'detrás de ti';
      else if (pan < -0.38) dirWord = 'a tu izquierda';
      else if (pan > 0.38) dirWord = 'a tu derecha';

      this.ui.showToast(
        'Eco Armónico Detectado',
        `Resonancia en ${nearest.zoneName} (${Math.round(len)} m, ${dirWord}).`,
        3600
      );
    } else {
      this.audio.playEchoPing(0, 0.4, 659.25, true);
      this.ui.showToast(
        'Todos los Resonadores Armonizados',
        'El Portal Solar del Atrio y el Umbral del Sumidero resuenan al unísono.',
        3800
      );
    }
  }

  _updateProgressionFlags() {
    const tunedCount = this.world.resonators.filter(r => r.activated).length;
    this.state.solarPortalUnlocked = tunedCount >= 3;
    this.state.deepPortalUnlocked = (tunedCount >= 2) && this.state.circuitBDrained;
  }

  _triggerInteract() {
    if (!this.activeTarget) return;
    this.audio.init();
    if (navigator.vibrate) navigator.vibrate(22);

    const t = this.activeTarget;

    if (t.kind === 'resonator') {
      const res = t.obj;
      if (!res.activated) {
        res.activated = true;
        this._updateProgressionFlags();
        const tunedCount = this.world.resonators.filter(r => r.activated).length;
        this.audio.playResonatorChord(res.freq, tunedCount);
        this.renderer.addRipple(res.x, res.z, this.state.time, 1.5);

        let sub = `Resonadores activos: ${tunedCount} / 5.`;
        if (tunedCount === 3) {
          sub = '¡3/5 armonizados! El Portal del Ascenso Solar se ha abierto en el Atrio.';
        } else if (tunedCount === 5) {
          sub = '¡5/5 armonizados! Has alcanzado resonancia completa en el complejo.';
        }
        this.ui.showToast(res.name, sub, 4600);
      }
    } else if (t.kind === 'valve') {
      const v = t.obj;
      v.targetAngle = (v.targetAngle || 0) + Math.PI * 1.5;
      if (v.circuit === 'A') {
        this.state.circuitADrained = !this.state.circuitADrained;
        this.state.targetWaterA = this.state.circuitADrained ? CIRCUIT_LEVELS.A_LOW : CIRCUIT_LEVELS.A_HIGH;
        this.audio.playValveSurge(this.state.circuitADrained);
        this.renderer.addRipple(this.state.camX, this.state.camZ, this.state.time, 1.35);
        this.ui.showToast(
          this.state.circuitADrained ? 'Circuito A: Drenando (-1.05 m)' : 'Circuito A: Inundando (-0.06 m)',
          this.state.circuitADrained
            ? 'Un pasaje sumergido entre la Galería de Columnas y la Cisterna ha quedado expuesto.'
            : 'Las piscinas del Atrio, Galería y Cisterna vuelven a su nivel superior.',
          4600
        );
      } else {
        this.state.circuitBDrained = !this.state.circuitBDrained;
        this.state.targetWaterB = this.state.circuitBDrained ? CIRCUIT_LEVELS.B_LOW : CIRCUIT_LEVELS.B_HIGH;
        this._updateProgressionFlags();
        this.audio.playValveSurge(this.state.circuitBDrained);
        this.renderer.addRipple(this.state.camX, this.state.camZ, this.state.time, 1.35);
        this.ui.showToast(
          this.state.circuitBDrained ? 'Circuito B: Drenando Abismo (-2.35 m)' : 'Circuito B: Inundando Rotonda (-0.06 m)',
          this.state.circuitBDrained
            ? 'La escalera sumergida y la Cámara del Sumidero bajo el Óculo han emergido.'
            : 'Ahora puedes flotar a través del pozo abisal hacia el Santuario Cenital Norte.',
          4800
        );
      }
    } else if (t.kind === 'gate') {
      const g = t.obj;
      if (!g.open) {
        g.open = true;
        this.audio.playGateLatch();
        this.ui.showToast(
          'Atajo Desbloqueado',
          'La compuerta entre El Atrio Solar y La Rotonda del Óculo está abierta.',
          3800
        );
      }
    } else if (t.kind === 'anomaly') {
      const a = t.obj;
      const isNew = !a.discovered;
      a.discovered = true;
      this.audio.playWaterDrip(0, 0.09);
      if (a.kind === 'floatie') {
        this.renderer.addRipple(a.x, a.z, this.state.time, 1.1);
      }
      this.ui.showToast(a.title + (isNew ? ' (Registrada)' : ''), a.note, 5200);
    } else if (t.kind === 'exit') {
      this._triggerEnding(t.obj);
    }
  }

  _triggerEnding(exitObj) {
    const tunedCount = this.world.resonators.filter(r => r.activated).length;
    const anomCount = this.world.anomalies.filter(a => a.discovered).length;

    let endingKey = exitObj.id;
    let eyebrow = 'FINAL I — RUTA SOLAR';
    let title = 'El Ascenso Solar';
    let description = 'Subes por los peldaños de luz cálida sobre el espejo del Atrio. El eco del agua clorada se disuelve en una brisa abierta, aunque sabes que bajo las baldosas quedan cámaras aún sumergidas.';

    if (tunedCount === 5 && anomCount >= 4) {
      endingKey = 'lucid_dream';
      this.state.lucidMode = true;
      eyebrow = 'FINAL III — ARMONIZACIÓN TOTAL';
      title = 'Sueño Lúcido en las Piscinas';
      description = 'Al sincronizar los cinco resonadores y comprender las anomalías del complejo, la arquitectura entera despierta en una penumbra bioluminiscente. El laberinto ya no es una trampa: responde a tu presencia.';
    } else if (exitObj.id === 'deep_threshold') {
      eyebrow = 'FINAL II — RUTA ABISAL';
      title = 'El Umbral del Sumidero';
      description = 'Tras drenar la Rotonda del Óculo y descender hasta su cámara más profunda, cruzas la bóveda hidráulica hacia un océano subterráneo silencioso e infinito bajo columnas de mármol.';
    }

    this.state.discoveredEndings.add(endingKey);
    this.audio.playResonatorChord(523.25, 5);

    this.ui.showEndingModal({
      eyebrow,
      title,
      description,
      resonators: tunedCount,
      anomalies: anomCount,
      zonesVisited: this.state.visitedZones.size,
      endingsCount: this.state.discoveredEndings.size
    });
  }

  // --------------------------------------------------------------------------
  // Look-Ray + Proximity Detection for Context-Sensitive Interactions
  // --------------------------------------------------------------------------
  _updateActiveInteractable() {
    const cosP = Math.cos(this.state.pitch);
    const sinP = Math.sin(this.state.pitch);
    const fx = -Math.sin(this.state.yaw) * cosP;
    const fy = sinP;
    const fz = -Math.cos(this.state.yaw) * cosP;

    let best = null;
    let bestScore = Infinity;

    const consider = (kind, obj, tx, ty, tz, maxDist, label) => {
      const dx = tx - this.state.camX;
      const dy = ty - this.state.camY;
      const dz = tz - this.state.camZ;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDist) return;
      const dot = (dx * fx + dy * fy + dz * fz) / Math.max(dist, 0.001);
      // Require player to look roughly toward the object (wide ergonomic cone for mobile!)
      if (dot < 0.52 && dist > 1.35) return;
      const score = dist * (1.35 - dot * 0.65);
      if (score < bestScore) {
        bestScore = score;
        best = { kind, obj, label };
      }
    };

    for (const r of this.world.resonators) {
      if (!r.activated) {
        consider('resonator', r, r.x, r.y + 1.35, r.z, 3.1, `Armonizar ${r.name.split('—')[0].trim()}`);
      }
    }

    for (const v of this.world.valves) {
      const action = (v.circuit === 'A')
        ? (this.state.circuitADrained ? 'Inundar Circuito A' : 'Drenar Circuito A')
        : (this.state.circuitBDrained ? 'Inundar Circuito B' : 'Drenar Circuito B');
      consider('valve', v, v.x, v.y + 1.05, v.z, 2.85, `Girar Válvula: ${action}`);
    }

    const g = this.world.shortcutGate;
    if (!g.open) {
      consider('gate', g, g.x, g.y + 1.25, g.z, 2.9, 'Abrir Compuerta de Atajo');
    }

    for (const a of this.world.anomalies) {
      const ay = (a.kind === 'floatie') ? Math.max(-0.24, this.state.waterA + 0.05) : a.y;
      consider('anomaly', a, a.x, ay, a.z, 3.0, a.discovered ? 'Releer Anomalía' : 'Inspeccionar Anomalía');
    }

    if (this.state.solarPortalUnlocked) {
      const ex = this.world.exits[0];
      const tuned = this.world.resonators.filter(r => r.activated).length;
      const anom = this.world.anomalies.filter(a => a.discovered).length;
      const lbl = (tuned === 5 && anom >= 4) ? 'Cruzar al Sueño Lúcido (Final III)' : 'Cruzar Portal del Ascenso Solar';
      consider('exit', ex, ex.x, ex.y + 1.25, ex.z, 3.2, lbl);
    }

    if (this.state.deepPortalUnlocked) {
      const ex = this.world.exits[1];
      const tuned = this.world.resonators.filter(r => r.activated).length;
      const anom = this.world.anomalies.filter(a => a.discovered).length;
      const lbl = (tuned === 5 && anom >= 4) ? 'Despertar Sueño Lúcido (Final III)' : 'Cruzar Umbral del Sumidero Profundo';
      consider('exit', ex, ex.x, ex.y + 1.15, ex.z, 3.2, lbl);
    }

    this.activeTarget = best;
    this.state.activePrompt = best ? best.label : null;
  }

  // --------------------------------------------------------------------------
  // Circle-vs-Grid-AABB + Pillar + Buoyancy Physics Solver
  // --------------------------------------------------------------------------
  _isCellBlocking(cx, cz, supportY, notifySubmerged = false) {
    const c = this.world.getCell(cx, cz);
    if (!c || !c.open) return true;

    const waterY = (c.circuit === 1) ? this.state.waterB : (c.circuit === 0 ? this.state.waterA : -99.0);

    // Check breathing headroom above water/floor (blocks flooded low-arch sunken tunnels!)
    const surfaceBottom = Math.max(c.floorY, waterY);
    if (c.ceilY - surfaceBottom < 0.58) {
      if (notifySubmerged && this.submergedHintCooldown <= 0) {
        this.submergedHintCooldown = 4.5;
        this.ui.showToast(
          'Pasaje Sumergido',
          'El techo del arco está bajo el agua. Gira una Válvula Hidráulica para drenar este sector.',
          3800
        );
      }
      return true;
    }

    // For non-stair cells, block if ledge jumps up > 0.44m above current feet/buoyant support!
    if (!c.stair && c.floorY > supportY + 0.44) {
      return true;
    }

    // Even for stair cells, check the nearest edge floor elevation so you can't climb stairs sideways over a high wall!
    if (c.stair) {
      const sampleX = clamp(this.state.camX, cx * CELL + 0.05, (cx + 1) * CELL - 0.05);
      const sampleZ = clamp(this.state.camZ, cz * CELL + 0.05, (cz + 1) * CELL - 0.05);
      const stairH = this.world.sampleFloorHeight(sampleX, sampleZ);
      if (stairH > supportY + 0.52) {
        return true;
      }
    }

    return false;
  }

  _resolveCollisions(nx, nz, supportY) {
    const R = 0.36;
    let px = nx;
    let pz = nz;

    const baseCX = Math.floor(px / CELL);
    const baseCZ = Math.floor(pz / CELL);

    // 1. Circle vs 3x3 surrounding grid cell AABBs
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const tx = baseCX + dx;
        const tz = baseCZ + dz;
        if (!this._isCellBlocking(tx, tz, supportY, true)) continue;

        const minX = tx * CELL, maxX = (tx + 1) * CELL;
        const minZ = tz * CELL, maxZ = (tz + 1) * CELL;
        const qx = clamp(px, minX, maxX);
        const qz = clamp(pz, minZ, maxZ);
        const vx = px - qx;
        const vz = pz - qz;
        const d2 = vx * vx + vz * vz;
        if (d2 < R * R) {
          const d = Math.sqrt(d2);
          if (d > 1e-5) {
            px += (vx / d) * (R - d);
            pz += (vz / d) * (R - d);
          } else {
            px += dx * -0.05;
            pz += dz * -0.05;
          }
        }
      }
    }

    // 2. Circle vs Cylindrical Architectural Pillars
    for (const p of this.world.pillars) {
      if (this.state.feetY > p.y1 || this.state.feetY + 1.6 < p.y0) continue;
      const vx = px - p.x;
      const vz = pz - p.z;
      const minD = R + p.radius;
      const d2 = vx * vx + vz * vz;
      if (d2 < minD * minD) {
        const d = Math.sqrt(d2) || 0.001;
        px = p.x + (vx / d) * minD;
        pz = p.z + (vz / d) * minD;
      }
    }

    // 3. Circle vs Pedestals (Central Echo Pedestal & Resonators)
    const pushCircle = (cx, cz, cr) => {
      const vx = px - cx, vz = pz - cz;
      const minD = R + cr;
      const d2 = vx * vx + vz * vz;
      if (d2 < minD * minD) {
        const d = Math.sqrt(d2) || 0.001;
        px = cx + (vx / d) * minD;
        pz = cz + (vz / d) * minD;
      }
    };

    pushCircle(22.5 * CELL, 22.5 * CELL, 0.44);
    for (const r of this.world.resonators) {
      if (Math.abs(this.state.feetY - r.y) < 1.3) {
        pushCircle(r.x, r.z, 0.32);
      }
    }

    // 4. Closed Shortcut Gate Barrier at x = 29.0 * CELL, z in [15*CELL, 16*CELL]
    const gate = this.world.shortcutGate;
    if (!gate.open) {
      const minX = gate.x - 0.14, maxX = gate.x + 0.14;
      const minZ = 15 * CELL, maxZ = 16 * CELL;
      const qx = clamp(px, minX, maxX);
      const qz = clamp(pz, minZ, maxZ);
      const vx = px - qx, vz = pz - qz;
      const d2 = vx * vx + vz * vz;
      if (d2 < R * R) {
        const d = Math.sqrt(d2) || 0.001;
        px += (vx / d) * (R - d);
        pz += (vz / d) * (R - d);
      }
    }

    return { px, pz };
  }

  _markVisitedAround(wx, wz) {
    const cx = Math.floor(wx / CELL);
    const cz = Math.floor(wz / CELL);
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx * dx + dz * dz > 6) continue;
        const c = this.world.getCell(cx + dx, cz + dz);
        if (c && c.open) {
          c.visited = true;
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Frame Update & Render Loop
  // --------------------------------------------------------------------------
  _loop(now) {
    const rawDt = (now - this.lastTime) * 0.001;
    this.lastTime = now;
    const dt = Math.min(rawDt, 0.05);

    this.state.time += dt;
    if (this.submergedHintCooldown > 0) this.submergedHintCooldown -= dt;
    if (this.echoCooldown > 0) this.echoCooldown -= dt;

    // FPS tracking
    this.fpsFrames++;
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsTimer);
      this.fpsFrames = 0;
      this.fpsTimer = 0;
      if (this.ui.elFpsReadout) {
        this.ui.elFpsReadout.textContent = `${this.currentFps} FPS · ${this.renderer.width}×${this.renderer.height}`;
      }
    }

    // Animate hydraulic water levels & slow wet-tile evaporation trail
    const waterSpeed = 0.62 * dt;
    const moveToward = (curr, target, step) => {
      if (Math.abs(target - curr) <= step) return target;
      return curr + Math.sign(target - curr) * step;
    };
    this.state.waterA = moveToward(this.state.waterA, this.state.targetWaterA, waterSpeed);
    this.state.waterB = moveToward(this.state.waterB, this.state.targetWaterB, waterSpeed * 1.35);

    this.state.wetMarkA = Math.max(this.state.waterA + 0.14, this.state.wetMarkA - dt * 0.025);
    this.state.wetMarkB = Math.max(this.state.waterB + 0.14, this.state.wetMarkB - dt * 0.032);

    // Animate valve wheels & shortcut sluice gate
    for (const v of this.world.valves) {
      if (v.targetAngle !== undefined) {
        v.angle = lerp(v.angle, v.targetAngle, clamp(dt * 7.0, 0, 1));
      }
    }
    const gate = this.world.shortcutGate;
    gate.openProgress = lerp(gate.openProgress, gate.open ? 1.0 : 0.0, clamp(dt * 4.5, 0, 1));

    // Player Camera & Movement Update
    if (this.state.started && !this.ui.modalOpen) {
      const look = this.ui.consumeLookDelta();
      this.state.yaw += look.dx;
      this.state.pitch = clamp(this.state.pitch + look.dy, -1.42, 1.42);

      const mv = this.ui.pollMovement();
      const hereCell = this.world.getCell(Math.floor(this.state.camX / CELL), Math.floor(this.state.camZ / CELL));
      const waterHere = (hereCell && hereCell.circuit === 1)
        ? this.state.waterB
        : ((hereCell && hereCell.circuit === 0) ? this.state.waterA : -99.0);

      const floorHere = this.world.sampleFloorHeight(this.state.camX, this.state.camZ);
      const rawWaterDepth = Math.max(0, waterHere - floorHere);
      const isSwimming = rawWaterDepth > 1.22;

      // Movement speed adjusts naturally when wading in waist-deep water or buoyantly swimming
      let speed = mv.sprint ? 4.35 : 3.35;
      if (this.state.crouching) speed *= 0.65;
      if (isSwimming) speed *= 0.80;
      else if (rawWaterDepth > 0.35) speed *= 0.84;

      const fwdX = -Math.sin(this.state.yaw);
      const fwdZ = -Math.cos(this.state.yaw);
      const rightX = Math.cos(this.state.yaw);
      const rightZ = -Math.sin(this.state.yaw);

      const velX = (fwdX * mv.moveZ + rightX * mv.moveX) * speed;
      const velZ = (fwdZ * mv.moveZ + rightZ * mv.moveX) * speed;

      const supportY = Math.max(this.state.feetY, waterHere - 0.30);
      const resolved = this._resolveCollisions(
        this.state.camX + velX * dt,
        this.state.camZ + velZ * dt,
        supportY
      );

      const movedDist = Math.hypot(resolved.px - this.state.camX, resolved.pz - this.state.camZ);
      this.state.camX = resolved.px;
      this.state.camZ = resolved.pz;

      // Vertical support + natural buoyancy in deep pools
      const newCell = this.world.getCell(Math.floor(this.state.camX / CELL), Math.floor(this.state.camZ / CELL));
      if (newCell && newCell.open) {
        if (this.state.currentZone !== newCell.zone) {
          this.state.currentZone = newCell.zone;
          const isFirstVisit = !this.state.visitedZones.has(newCell.zone);
          this.state.visitedZones.add(newCell.zone);
          if (isFirstVisit) {
            this.ui.showToast(ZONES[newCell.zone].name, 'Nuevo sector descubierto en el Plano Hidráulico.', 3400);
          }
        }
        this._markVisitedAround(this.state.camX, this.state.camZ);
      }

      const targetFloor = this.world.sampleFloorHeight(this.state.camX, this.state.camZ);
      const activeWater = (newCell && newCell.circuit === 1)
        ? this.state.waterB
        : ((newCell && newCell.circuit === 0) ? this.state.waterA : -99.0);

      // Buoyant feet level keeps player floating smoothly at eye height ~0.48m above water in deep pools!
      const buoyantFeet = activeWater - 1.14;
      const targetFeetY = (targetFloor < 900) ? Math.max(targetFloor, buoyantFeet) : this.state.feetY;
      this.state.feetY = lerp(this.state.feetY, targetFeetY, clamp(dt * 11.5, 0, 1));

      // Head-bob, footsteps, and interactive water ripples!
      const eyeHeight = this.state.crouching ? 1.02 : 1.62;
      let bobOffset = 0;
      const waterDepthAtPos = Math.max(0, activeWater - targetFloor);
      const nowSwimming = waterDepthAtPos > 1.22;

      if (movedDist > 0.002) {
        this.walkBobPhase += movedDist * (nowSwimming ? 2.1 : 3.4);
        bobOffset = Math.sin(this.walkBobPhase) * (nowSwimming ? 0.032 : 0.026);
        this.stepDistanceAccum += movedDist;

        const stepInterval = nowSwimming ? 1.55 : 1.32;
        if (this.stepDistanceAccum >= stepInterval) {
          this.stepDistanceAccum = 0;
          this.audio.playFootstep(waterDepthAtPos, nowSwimming);
          if (waterDepthAtPos > 0.02) {
            this.renderer.addRipple(this.state.camX, this.state.camZ, this.state.time, nowSwimming ? 0.95 : 0.72);
          }
        }
      } else if (nowSwimming) {
        // Gentle idle buoyant breathing bob while floating in deep pool
        bobOffset = Math.sin(this.state.time * 1.6) * 0.022;
      }

      // Clamp camera below low ceilings
      const maxCamY = (newCell && newCell.open) ? (newCell.ceilY - 0.24) : 10.0;
      this.state.camY = Math.min(maxCamY, this.state.feetY + eyeHeight + bobOffset);

      // Compute subtle underwater lens amount if player crouches deep in water
      const submergeMargin = activeWater - this.state.camY;
      this.state.underwaterAmt = clamp((submergeMargin + 0.08) / 0.18, 0, 1);

      this._updateActiveInteractable();
    } else {
      // Gentle cinematic title-screen camera breathing sway before pressing Start
      this.ui.consumeLookDelta();
      if (!this.state.started) {
        this.state.camY = 1.62 + Math.sin(this.state.time * 0.85) * 0.02;
      }
    }

    this.audio.updateAmbience(dt);
    this.ui.updateHUD(this.state, this.world);
    this.renderer.render(this.state, dt);

    requestAnimationFrame((t) => this._loop(t));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    window.__poolroomsGame = new LiminalPoolsGame();
  } catch (err) {
    console.error(err);
    const desc = document.querySelector('#modal-start .modal-desc');
    if (desc) {
      desc.textContent = 'Error iniciando motor WebGL2: ' + err.message;
    }
  }
});
