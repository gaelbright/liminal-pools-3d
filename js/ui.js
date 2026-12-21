// ============================================================================
// ui.js — Mobile Dual-Thumb Controls, Desktop Input, Live Blueprint Map & HUD
// ============================================================================

import { clamp } from './math.js';
import { GRID_W, GRID_H, CELL, ZONES } from './world.js';

const ZONE_MAP_COLORS = [
  '#8be9ef', // 0: Atrio Solar
  '#56cfe1', // 1: Galería de Columnas
  '#f4b266', // 2: Baños Termales de Ámbar
  '#72aef8', // 3: Rotonda del Óculo
  '#4ad6a8', // 4: Cisterna Esmeralda
  '#e8ecc7'  // 5: Acueducto Suspendido
];

export class GameUI {
  constructor(callbacks) {
    this.cb = callbacks;

    // Input state exposed to main game loop
    this.input = {
      moveX: 0,      // -1 (left) .. +1 (right)
      moveZ: 0,      // -1 (back) .. +1 (forward)
      lookDX: 0,     // accumulated yaw radians delta this frame
      lookDY: 0,     // accumulated pitch radians delta this frame
      sprint: false
    };

    this.keys = new Set();
    this.sensitivity = 1.0;

    // Multi-touch identifiers
    this.joyTouchId = null;
    this.joyOriginX = 0;
    this.joyOriginY = 0;
    this.joyVecX = 0;
    this.joyVecY = 0;

    this.lookTouchId = null;
    this.lookLastX = 0;
    this.lookLastY = 0;
    this.lookStartX = 0;
    this.lookStartY = 0;
    this.lookStartTime = 0;

    // Desktop drag-look fallback (works even if iframe blocks PointerLock!)
    this.mouseDragging = false;
    this.mouseLastX = 0;
    this.mouseLastY = 0;

    this.toastTimer = null;
    this.modalOpen = true; // Starts on Title Screen modal

    this._cacheDOM();
    this._bindEvents();
  }

  _cacheDOM() {
    this.elTouchLayer = document.getElementById('touch-layer');
    this.elJoyZone = document.getElementById('joystick-zone');
    this.elJoyKnob = document.getElementById('joystick-knob');
    this.elReticle = document.getElementById('reticle');
    this.elSubmerge = document.getElementById('submerge-overlay');

    this.elZoneName = document.getElementById('zone-name');
    this.elResPips = document.getElementById('resonator-pips');
    this.elAnomalyCount = document.getElementById('anomaly-count');

    this.elToast = document.getElementById('toast-banner');
    this.elToastTitle = document.getElementById('toast-title');
    this.elToastSub = document.getElementById('toast-sub');

    this.elInteract = document.getElementById('interact-prompt');
    this.elInteractText = document.getElementById('interact-text');

    this.btnFlashlight = document.getElementById('btn-flashlight');
    this.btnEcho = document.getElementById('btn-echo');
    this.btnCrouch = document.getElementById('btn-crouch');
    this.btnMap = document.getElementById('btn-map');
    this.btnSettings = document.getElementById('btn-settings');
    this.btnFullscreen = document.getElementById('btn-fullscreen');

    this.modalStart = document.getElementById('modal-start');
    this.modalMap = document.getElementById('modal-map');
    this.modalSettings = document.getElementById('modal-settings');
    this.modalEnding = document.getElementById('modal-ending');

    this.mapCanvas = document.getElementById('map-canvas');
    this.elCircuitAState = document.getElementById('circuit-a-status');
    this.elCircuitBState = document.getElementById('circuit-b-status');
    this.elFpsReadout = document.getElementById('fps-readout');

    this.elEndingEyebrow = document.getElementById('ending-eyebrow');
    this.elEndingTitle = document.getElementById('ending-title');
    this.elEndingDesc = document.getElementById('ending-desc');
    this.elEndingStats = document.getElementById('ending-stats');
  }

  _bindTap(el, fn) {
    if (!el) return;
    let lastTouchTs = 0;
    el.addEventListener('touchend', (e) => {
      e.preventDefault();
      e.stopPropagation();
      lastTouchTs = performance.now();
      fn(e);
    }, { passive: false });
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (performance.now() - lastTouchTs < 380) return;
      fn(e);
    });
  }

  _bindEvents() {
    // Title Screen Start
    this._bindTap(document.getElementById('btn-start-game'), () => {
      this.modalStart.classList.remove('open');
      this.modalOpen = false;
      this.cb.onStartGame();
    });

    // Top HUD & Mobile Action Pills
    this._bindTap(this.btnFlashlight, () => this.cb.onToggleFlashlight());
    this._bindTap(this.btnEcho, () => this.cb.onEchoPing());
    this._bindTap(this.btnCrouch, () => this.cb.onToggleCrouch());
    this._bindTap(this.elInteract, () => this.cb.onInteract());
    this._bindTap(this.btnMap, () => this.toggleMapModal());
    this._bindTap(document.getElementById('btn-close-map'), () => this.toggleMapModal(false));
    this._bindTap(this.btnSettings, () => this.toggleSettingsModal());
    this._bindTap(document.getElementById('btn-close-settings'), () => this.toggleSettingsModal(false));
    this._bindTap(document.getElementById('btn-continue-exploring'), () => {
      this.modalEnding.classList.remove('open');
      this.modalOpen = false;
    });

    if (this.btnFullscreen) {
      this._bindTap(this.btnFullscreen, () => {
        const root = document.documentElement;
        if (!document.fullscreenElement && root.requestFullscreen) {
          root.requestFullscreen().catch(() => {});
        } else if (document.exitFullscreen && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      });
    }

    // Settings Controls (Quality Segmented Buttons, Sensitivity, Audio Volume)
    document.querySelectorAll('[data-quality]').forEach((btn) => {
      this._bindTap(btn, () => {
        document.querySelectorAll('[data-quality]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.cb.onChangeQuality(btn.getAttribute('data-quality'));
      });
    });

    const sensSlider = document.getElementById('slider-sensitivity');
    if (sensSlider) {
      sensSlider.addEventListener('input', () => {
        this.sensitivity = parseFloat(sensSlider.value) || 1.0;
      });
    }

    const volSlider = document.getElementById('slider-volume');
    if (volSlider) {
      volSlider.addEventListener('input', () => {
        this.cb.onChangeVolume(parseFloat(volSlider.value));
      });
    }

    // ------------------------------------------------------------------------
    // MOBILE MULTI-TOUCH DUAL-THUMB CONTROLS (Left = Joystick, Right = Look)
    // ------------------------------------------------------------------------
    const maxJoyR = 42;

    this.elTouchLayer.addEventListener('touchstart', (e) => {
      if (this.modalOpen) return;
      e.preventDefault();
      document.body.classList.add('touch-detected');
      this.cb.onUserGesture();

      const viewW = window.innerWidth;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.clientX < viewW * 0.45 && this.joyTouchId === null) {
          this.joyTouchId = t.identifier;
          const rect = this.elJoyZone.getBoundingClientRect();
          this.joyOriginX = rect.left + rect.width * 0.5;
          this.joyOriginY = rect.top + rect.height * 0.5;
          // If thumb lands far from resting ring, use thumb start point as ergonomic center
          if (Math.hypot(t.clientX - this.joyOriginX, t.clientY - this.joyOriginY) > 78) {
            this.joyOriginX = t.clientX;
            this.joyOriginY = t.clientY;
          }
          this.elJoyZone.classList.add('active');
          this._updateJoystickFromTouch(t.clientX, t.clientY, maxJoyR);
        } else if (this.lookTouchId === null) {
          this.lookTouchId = t.identifier;
          this.lookLastX = t.clientX;
          this.lookLastY = t.clientY;
          this.lookStartX = t.clientX;
          this.lookStartY = t.clientY;
          this.lookStartTime = performance.now();
        }
      }
    }, { passive: false });

    this.elTouchLayer.addEventListener('touchmove', (e) => {
      if (this.modalOpen) return;
      e.preventDefault();

      const lookScale = 0.0044 * this.sensitivity;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.joyTouchId) {
          this._updateJoystickFromTouch(t.clientX, t.clientY, maxJoyR);
        } else if (t.identifier === this.lookTouchId) {
          const dx = t.clientX - this.lookLastX;
          const dy = t.clientY - this.lookLastY;
          this.lookLastX = t.clientX;
          this.lookLastY = t.clientY;
          this.input.lookDX -= dx * lookScale;
          this.input.lookDY -= dy * lookScale;
        }
      }
    }, { passive: false });

    const endTouches = (e) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.joyTouchId) {
          this.joyTouchId = null;
          this.joyVecX = 0;
          this.joyVecY = 0;
          this.elJoyZone.classList.remove('active');
          this.elJoyKnob.style.transform = 'translate3d(0px, 0px, 0px)';
        } else if (t.identifier === this.lookTouchId) {
          const elapsed = performance.now() - this.lookStartTime;
          const moved = Math.hypot(t.clientX - this.lookStartX, t.clientY - this.lookStartY);
          this.lookTouchId = null;
          // Quick tap on right view triggers context interaction if looking at an object!
          if (elapsed < 220 && moved < 14 && !this.modalOpen) {
            this.cb.onScreenTap();
          }
        }
      }
    };

    this.elTouchLayer.addEventListener('touchend', endTouches, { passive: false });
    this.elTouchLayer.addEventListener('touchcancel', endTouches, { passive: false });

    // ------------------------------------------------------------------------
    // DESKTOP POINTER LOCK + FALLBACK DRAG-LOOK + KEYBOARD CONTROLS
    // ------------------------------------------------------------------------
    this.elTouchLayer.addEventListener('mousedown', (e) => {
      if (this.modalOpen || e.button !== 0) return;
      this.cb.onUserGesture();
      this.mouseDragging = true;
      this.mouseLastX = e.clientX;
      this.mouseLastY = e.clientY;

      if (document.pointerLockElement !== this.elTouchLayer && this.elTouchLayer.requestPointerLock) {
        try {
          const p = this.elTouchLayer.requestPointerLock();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      } else if (document.pointerLockElement === this.elTouchLayer) {
        this.cb.onInteract();
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (this.modalOpen) return;
      const scale = 0.0024 * this.sensitivity;
      if (document.pointerLockElement === this.elTouchLayer) {
        this.input.lookDX -= e.movementX * scale;
        this.input.lookDY -= e.movementY * scale;
      } else if (this.mouseDragging) {
        const dx = e.clientX - this.mouseLastX;
        const dy = e.clientY - this.mouseLastY;
        this.mouseLastX = e.clientX;
        this.mouseLastY = e.clientY;
        this.input.lookDX -= dx * scale * 1.35;
        this.input.lookDY -= dy * scale * 1.35;
      }
    });

    window.addEventListener('mouseup', () => {
      this.mouseDragging = false;
    });

    window.addEventListener('keydown', (e) => {
      const code = e.code;
      if (code === 'KeyM' || code === 'Tab') {
        if (!this.modalStart.classList.contains('open')) {
          e.preventDefault();
          this.toggleMapModal();
        }
        return;
      }
      if (code === 'Escape') {
        if (this.modalMap.classList.contains('open')) this.toggleMapModal(false);
        else if (this.modalSettings.classList.contains('open')) this.toggleSettingsModal(false);
        return;
      }
      if (this.modalOpen) return;

      this.cb.onUserGesture();
      this.keys.add(code);

      if (code === 'KeyE' || code === 'Enter') {
        this.cb.onInteract();
      } else if (code === 'KeyF') {
        this.cb.onToggleFlashlight();
      } else if (code === 'KeyQ') {
        this.cb.onEchoPing();
      } else if (code === 'KeyC') {
        this.cb.onToggleCrouch();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  _updateJoystickFromTouch(clientX, clientY, maxR) {
    let dx = clientX - this.joyOriginX;
    let dy = clientY - this.joyOriginY;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    this.elJoyKnob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0px)`;

    const normX = dx / maxR;
    const normY = dy / maxR;
    const mag = Math.hypot(normX, normY);
    if (mag < 0.10) {
      this.joyVecX = 0;
      this.joyVecY = 0;
    } else {
      const rescale = (mag - 0.10) / 0.90;
      this.joyVecX = (normX / mag) * rescale;
      this.joyVecY = (normY / mag) * rescale;
    }
  }

  pollMovement() {
    let kx = 0, kz = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kz += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kz -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;

    if (kx !== 0 || kz !== 0) {
      const len = Math.hypot(kx, kz);
      kx /= len;
      kz /= len;
    }

    // Combine touch joystick & keyboard
    let mx = clamp(kx + this.joyVecX, -1, 1);
    let mz = clamp(kz - this.joyVecY, -1, 1);
    const mag = Math.hypot(mx, mz);
    if (mag > 1) {
      mx /= mag;
      mz /= mag;
    }

    this.input.moveX = mx;
    this.input.moveZ = mz;
    this.input.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    return this.input;
  }

  consumeLookDelta() {
    const dx = this.input.lookDX;
    const dy = this.input.lookDY;
    this.input.lookDX = 0;
    this.input.lookDY = 0;
    return { dx, dy };
  }

  // --------------------------------------------------------------------------
  // HUD Updates, Toasts, & Modals
  // --------------------------------------------------------------------------
  updateHUD(state, world) {
    const zone = ZONES[state.currentZone] || ZONES[0];
    this.elZoneName.textContent = zone.name;

    // Resonator pips
    const pips = this.elResPips.children;
    for (let i = 0; i < world.resonators.length; i++) {
      if (pips[i]) {
        pips[i].classList.toggle('active', world.resonators[i].activated);
      }
    }

    const foundAnom = world.anomalies.filter(a => a.discovered).length;
    this.elAnomalyCount.textContent = `${foundAnom}/${world.anomalies.length}`;

    // Context interact prompt & reticle
    if (state.activePrompt && !this.modalOpen) {
      this.elInteractText.textContent = state.activePrompt;
      this.elInteract.classList.add('visible');
      this.elReticle.classList.add('interactive');
    } else {
      this.elInteract.classList.remove('visible');
      this.elReticle.classList.remove('interactive');
    }

    this.btnFlashlight.classList.toggle('sun-active', state.flashlight);
    this.btnCrouch.classList.toggle('active', state.crouching);
    this.elSubmerge.style.opacity = (state.underwaterAmt * 0.85).toFixed(2);
  }

  showToast(title, subtitle = '', durationMs = 3800) {
    this.elToastTitle.textContent = title;
    this.elToastSub.textContent = subtitle;
    this.elToast.classList.add('visible');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.elToast.classList.remove('visible');
    }, durationMs);
  }

  toggleMapModal(forceState) {
    const open = (typeof forceState === 'boolean') ? forceState : !this.modalMap.classList.contains('open');
    this.modalSettings.classList.remove('open');
    this.modalMap.classList.toggle('open', open);
    this.modalOpen = open;
    if (open) {
      if (document.pointerLockElement) document.exitPointerLock?.();
      this.cb.onRequestMapRender();
    }
  }

  toggleSettingsModal(forceState) {
    const open = (typeof forceState === 'boolean') ? forceState : !this.modalSettings.classList.contains('open');
    this.modalMap.classList.remove('open');
    this.modalSettings.classList.toggle('open', open);
    this.modalOpen = open;
    if (open && document.pointerLockElement) {
      document.exitPointerLock?.();
    }
  }

  showEndingModal(endingData) {
    if (document.pointerLockElement) document.exitPointerLock?.();
    this.elEndingEyebrow.textContent = endingData.eyebrow;
    this.elEndingTitle.textContent = endingData.title;
    this.elEndingDesc.textContent = endingData.description;
    this.elEndingStats.innerHTML = `
      <div class="feature-item"><strong>Resonadores</strong><span>${endingData.resonators} / 5 armonizados</span></div>
      <div class="feature-item"><strong>Anomalías</strong><span>${endingData.anomalies} / 6 registradas</span></div>
      <div class="feature-item"><strong>Zonas Exploradas</strong><span>${endingData.zonesVisited} / 6 sectores</span></div>
      <div class="feature-item"><strong>Finales Descubiertos</strong><span>${endingData.endingsCount} / 3 rutas</span></div>
    `;
    this.modalEnding.classList.add('open');
    this.modalOpen = true;
  }

  // --------------------------------------------------------------------------
  // Render Live Fog-of-War Non-Linear Architectural Blueprint Map
  // --------------------------------------------------------------------------
  renderBlueprintMap(world, state) {
    const canvas = this.mapCanvas;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width * dpr));
    const h = Math.max(210, Math.floor(rect.height * dpr));
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#091417';
    ctx.fillRect(0, 0, w, h);

    // Subtle architectural grid lines
    ctx.strokeStyle = 'rgba(130, 210, 220, 0.06)';
    ctx.lineWidth = 1;
    const gridStep = Math.round(w / 14);
    for (let x = 0; x < w; x += gridStep) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y < h; y += gridStep) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    // Map bounds crop: active architectural cells span cx: 3..42, cz: 2..41
    const minCX = 3, maxCX = 42;
    const minCZ = 2, maxCZ = 41;
    const spanX = maxCX - minCX + 1;
    const spanZ = maxCZ - minCZ + 1;
    const scale = Math.min((w - 24) / spanX, (h - 20) / spanZ);
    const offX = (w - spanX * scale) * 0.5;
    const offY = (h - spanZ * scale) * 0.5;

    const toMapX = (wx) => offX + ((wx / CELL) - minCX) * scale;
    const toMapY = (wz) => offY + ((wz / CELL) - minCZ) * scale;

    // Draw discovered cells
    for (let cz = minCZ; cz <= maxCZ; cz++) {
      for (let cx = minCX; cx <= maxCX; cx++) {
        const c = world.getCell(cx, cz);
        if (!c || !c.open || !c.visited) continue;

        const px = offX + (cx - minCX) * scale;
        const py = offY + (cz - minCZ) * scale;

        ctx.fillStyle = ZONE_MAP_COLORS[c.zone] || '#8be9ef';
        const waterY = (c.circuit === 1) ? state.waterB : (c.circuit === 0 ? state.waterA : -99);
        const submerged = c.floorY < waterY - 0.04;
        ctx.globalAlpha = submerged ? 0.42 : 0.72;
        ctx.fillRect(px, py, Math.ceil(scale), Math.ceil(scale));

        // Outline walls against solid neighbors
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = 'rgba(220, 248, 252, 0.45)';
        ctx.lineWidth = Math.max(1, scale * 0.1);
        const nN = world.getCell(cx, cz - 1);
        const nS = world.getCell(cx, cz + 1);
        const nW = world.getCell(cx - 1, cz);
        const nE = world.getCell(cx + 1, cz);
        if (!nN || !nN.open) { ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + scale, py); ctx.stroke(); }
        if (!nS || !nS.open) { ctx.beginPath(); ctx.moveTo(px, py + scale); ctx.lineTo(px + scale, py + scale); ctx.stroke(); }
        if (!nW || !nW.open) { ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py + scale); ctx.stroke(); }
        if (!nE || !nE.open) { ctx.beginPath(); ctx.moveTo(px + scale, py); ctx.lineTo(px + scale, py + scale); ctx.stroke(); }
      }
    }
    ctx.globalAlpha = 1.0;

    // Draw Hydraulic Valves (if their cell was visited)
    for (const v of world.valves) {
      const vc = world.getCell(Math.floor(v.x / CELL), Math.floor(v.z / CELL));
      if (!vc || !vc.visited) continue;
      const mx = toMapX(v.x), my = toMapY(v.z);
      ctx.fillStyle = '#f6ad55';
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(3.5, scale * 0.42), 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw Resonators (visited or faintly hinted if echoed!)
    for (const r of world.resonators) {
      const rc = world.getCell(Math.floor(r.x / CELL), Math.floor(r.z / CELL));
      if (!rc || (!rc.visited && !r.echoHinted && !r.activated)) continue;
      const mx = toMapX(r.x), my = toMapY(r.z);
      ctx.fillStyle = r.activated ? '#4fd1c5' : '#fbd38d';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(4.5, scale * 0.55), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Draw Player Position & View Cone
    const px = toMapX(state.camX);
    const py = toMapY(state.camZ);
    const dirAngle = -state.yaw - Math.PI * 0.5; // yaw=0 looks along -Z (up on map!)

    ctx.fillStyle = 'rgba(110, 242, 250, 0.24)';
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, scale * 2.4, dirAngle - 0.5, dirAngle + 0.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(px, py, Math.max(4, scale * 0.48), 0, Math.PI * 2);
    ctx.fill();

    // Update Hydraulic Circuit Readouts
    if (this.elCircuitAState) {
      this.elCircuitAState.textContent = state.circuitADrained ? 'DRENADO (-1.05 m)' : 'INUNDADO (-0.06 m)';
    }
    if (this.elCircuitBState) {
      this.elCircuitBState.textContent = state.circuitBDrained ? 'DRENADO (-2.35 m)' : 'INUNDADO (-0.06 m)';
    }
  }
}
