// ============================================================================
// world.js — Non-Linear 6-Zone Poolrooms Architectural Generator & GI Baker
// ============================================================================

import { clamp, lerp } from './math.js';

export const GRID_W = 44;
export const GRID_H = 44;
export const CELL = 2.0;

export const ZONES = [
  { id: 0, name: 'El Atrio Solar', tile: [0.93, 0.95, 0.95], fog: [0.80, 0.90, 0.92], fogDensity: 0.017 },
  { id: 1, name: 'La Galería de Columnas', tile: [0.88, 0.94, 0.95], fog: [0.74, 0.88, 0.91], fogDensity: 0.019 },
  { id: 2, name: 'Baños Termales de Ámbar', tile: [0.95, 0.89, 0.81], fog: [0.86, 0.76, 0.65], fogDensity: 0.021 },
  { id: 3, name: 'La Rotonda del Óculo', tile: [0.90, 0.93, 0.96], fog: [0.72, 0.85, 0.92], fogDensity: 0.016 },
  { id: 4, name: 'La Cisterna Esmeralda', tile: [0.77, 0.90, 0.87], fog: [0.16, 0.30, 0.31], fogDensity: 0.026 },
  { id: 5, name: 'El Acueducto Suspendido', tile: [0.94, 0.95, 0.93], fog: [0.88, 0.93, 0.94], fogDensity: 0.014 }
];

// Hydraulic circuit target elevations (meters)
export const CIRCUIT_LEVELS = {
  A_HIGH: -0.06,
  A_LOW:  -1.05,
  B_HIGH: -0.06,
  B_LOW:  -2.35
};

// Dynamic vertex collector for world & prop meshes
class MeshBuilder {
  constructor() {
    this.verts = []; // stride 12 floats: pos(3), norm(3), col(3), gi(4) -> wait: 3+3+3+4+2 = 15 floats!
  }

  pushVertex(px, py, pz, nx, ny, nz, r, g, b, gir, gig, gib, ao, matId, circuitId) {
    this.verts.push(px, py, pz, nx, ny, nz, r, g, b, gir, gig, gib, ao, matId, circuitId);
  }

  // Add a quad (v0 -> v1 -> v2 -> v3 counter-clockwise) with optional subdivision for smooth vertex GI
  addQuad(v0, v1, v2, v3, normal, color, matId, circuitId, subdivU = 1, subdivV = 1, giSampler = null) {
    const [nx, ny, nz] = normal;
    const [r, g, b] = color;

    const sample = (p) => {
      if (!giSampler) return [0.75, 0.80, 0.82, 0.92];
      return giSampler(p[0], p[1], p[2], nx, ny, nz);
    };

    for (let iu = 0; iu < subdivU; iu++) {
      const u0 = iu / subdivU;
      const u1 = (iu + 1) / subdivU;
      for (let iv = 0; iv < subdivV; iv++) {
        const t0 = iv / subdivV;
        const t1 = (iv + 1) / subdivV;

        const p00 = bilerp3(v0, v1, v3, v2, u0, t0);
        const p10 = bilerp3(v0, v1, v3, v2, u1, t0);
        const p11 = bilerp3(v0, v1, v3, v2, u1, t1);
        const p01 = bilerp3(v0, v1, v3, v2, u0, t1);

        const g00 = sample(p00);
        const g10 = sample(p10);
        const g11 = sample(p11);
        const g01 = sample(p01);

        // Triangle 1: p00, p10, p11
        this.pushVertex(p00[0], p00[1], p00[2], nx, ny, nz, r, g, b, g00[0], g00[1], g00[2], g00[3], matId, circuitId);
        this.pushVertex(p10[0], p10[1], p10[2], nx, ny, nz, r, g, b, g10[0], g10[1], g10[2], g10[3], matId, circuitId);
        this.pushVertex(p11[0], p11[1], p11[2], nx, ny, nz, r, g, b, g11[0], g11[1], g11[2], g11[3], matId, circuitId);

        // Triangle 2: p00, p11, p01
        this.pushVertex(p00[0], p00[1], p00[2], nx, ny, nz, r, g, b, g00[0], g00[1], g00[2], g00[3], matId, circuitId);
        this.pushVertex(p11[0], p11[1], p11[2], nx, ny, nz, r, g, b, g11[0], g11[1], g11[2], g11[3], matId, circuitId);
        this.pushVertex(p01[0], p01[1], p01[2], nx, ny, nz, r, g, b, g01[0], g01[1], g01[2], g01[3], matId, circuitId);
      }
    }
  }

  addBox(x0, y0, z0, x1, y1, z1, color, matId, circuitId, giSampler = null) {
    // +Y top
    this.addQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], color, matId, circuitId, 1, 1, giSampler);
    // -Y bottom
    this.addQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color, matId, circuitId, 1, 1, giSampler);
    // +Z front
    this.addQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color, matId, circuitId, 1, 1, giSampler);
    // -Z back
    this.addQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], color, matId, circuitId, 1, 1, giSampler);
    // +X right
    this.addQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], color, matId, circuitId, 1, 1, giSampler);
    // -X left
    this.addQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color, matId, circuitId, 1, 1, giSampler);
  }

  addCylinder(cx, y0, y1, cz, radius, segs, color, matId, circuitId, giSampler = null, capEnds = false) {
    const vRings = Math.max(1, Math.round((y1 - y0) / 1.4));
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      for (let r = 0; r < vRings; r++) {
        const ya = lerp(y0, y1, r / vRings);
        const yb = lerp(y0, y1, (r + 1) / vRings);

        const p00 = [cx + c0 * radius, ya, cz + s0 * radius];
        const p10 = [cx + c1 * radius, ya, cz + s1 * radius];
        const p11 = [cx + c1 * radius, yb, cz + s1 * radius];
        const p01 = [cx + c0 * radius, yb, cz + s0 * radius];

        const g00 = giSampler ? giSampler(p00[0], ya, p00[2], c0, 0, s0) : [0.75, 0.8, 0.82, 0.9];
        const g10 = giSampler ? giSampler(p10[0], ya, p10[2], c1, 0, s1) : [0.75, 0.8, 0.82, 0.9];
        const g11 = giSampler ? giSampler(p11[0], yb, p11[2], c1, 0, s1) : [0.75, 0.8, 0.82, 0.9];
        const g01 = giSampler ? giSampler(p01[0], yb, p01[2], c0, 0, s0) : [0.75, 0.8, 0.82, 0.9];

        const [cr, cg, cb] = color;
        // Winding order outward when Y is up and angles go +X -> +Z: (p00, p01, p11) & (p00, p11, p10)
        this.pushVertex(p00[0], p00[1], p00[2], c0, 0, s0, cr, cg, cb, g00[0], g00[1], g00[2], g00[3], matId, circuitId);
        this.pushVertex(p01[0], p01[1], p01[2], c0, 0, s0, cr, cg, cb, g01[0], g01[1], g01[2], g01[3], matId, circuitId);
        this.pushVertex(p11[0], p11[1], p11[2], c1, 0, s1, cr, cg, cb, g11[0], g11[1], g11[2], g11[3], matId, circuitId);

        this.pushVertex(p00[0], p00[1], p00[2], c0, 0, s0, cr, cg, cb, g00[0], g00[1], g00[2], g00[3], matId, circuitId);
        this.pushVertex(p11[0], p11[1], p11[2], c1, 0, s1, cr, cg, cb, g11[0], g11[1], g11[2], g11[3], matId, circuitId);
        this.pushVertex(p10[0], p10[1], p10[2], c1, 0, s1, cr, cg, cb, g10[0], g10[1], g10[2], g10[3], matId, circuitId);
      }

      if (capEnds) {
        const gTop = giSampler ? giSampler(cx, y1, cz, 0, 1, 0) : [0.8, 0.85, 0.88, 0.95];
        const [cr, cg, cb] = color;
        this.pushVertex(cx, y1, cz, 0, 1, 0, cr, cg, cb, gTop[0], gTop[1], gTop[2], gTop[3], matId, circuitId);
        this.pushVertex(cx + c1 * radius, y1, cz + s1 * radius, 0, 1, 0, cr, cg, cb, gTop[0], gTop[1], gTop[2], gTop[3], matId, circuitId);
        this.pushVertex(cx + c0 * radius, y1, cz + s0 * radius, 0, 1, 0, cr, cg, cb, gTop[0], gTop[1], gTop[2], gTop[3], matId, circuitId);
      }
    }
  }

  // Add a 3D Torus (used for brass/chrome valve wheels, lifebuoy floatie, resonator rings)
  addTorus(cx, cy, cz, majorR, tubeR, segMajor, segTube, axis, color, matId, circuitId, giVal = [0.85, 0.9, 0.92, 0.95]) {
    const [cr, cg, cb] = color;
    for (let i = 0; i < segMajor; i++) {
      const u0 = (i / segMajor) * Math.PI * 2;
      const u1 = ((i + 1) / segMajor) * Math.PI * 2;
      for (let j = 0; j < segTube; j++) {
        const v0 = (j / segTube) * Math.PI * 2;
        const v1 = ((j + 1) / segTube) * Math.PI * 2;

        const pt = (u, v) => {
          const r = majorR + tubeR * Math.cos(v);
          const h = tubeR * Math.sin(v);
          const nxL = Math.cos(u) * Math.cos(v);
          const nyL = Math.sin(v);
          const nzL = Math.sin(u) * Math.cos(v);
          if (axis === 'Y') {
            return { p: [cx + r * Math.cos(u), cy + h, cz + r * Math.sin(u)], n: [nxL, nyL, nzL] };
          } else if (axis === 'Z') {
            return { p: [cx + r * Math.cos(u), cy + r * Math.sin(u), cz + h], n: [nxL, nzL, nyL] };
          } else {
            return { p: [cx + h, cy + r * Math.sin(u), cz + r * Math.cos(u)], n: [nyL, nzL, nxL] };
          }
        };

        const a = pt(u0, v0), b = pt(u1, v0), c = pt(u1, v1), d = pt(u0, v1);
        const push = (vtx) => this.pushVertex(
          vtx.p[0], vtx.p[1], vtx.p[2], vtx.n[0], vtx.n[1], vtx.n[2],
          cr, cg, cb, giVal[0], giVal[1], giVal[2], giVal[3], matId, circuitId
        );
        push(a); push(b); push(c);
        push(a); push(c); push(d);
      }
    }
  }

  toFloat32Array() {
    return new Float32Array(this.verts);
  }
}

function bilerp3(v0, v1, v3, v2, u, t) {
  const ax = v0[0] + (v1[0] - v0[0]) * u;
  const ay = v0[1] + (v1[1] - v0[1]) * u;
  const az = v0[2] + (v1[2] - v0[2]) * u;
  const bx = v3[0] + (v2[0] - v3[0]) * u;
  const by = v3[1] + (v2[1] - v3[1]) * u;
  const bz = v3[2] + (v2[2] - v3[2]) * u;
  return [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t];
}

// ============================================================================
// Build Complete Non-Linear 6-Zone Poolrooms World
// ============================================================================
export function createPoolroomsWorld() {
  const cells = new Array(GRID_W * GRID_H);
  for (let i = 0; i < cells.length; i++) {
    cells[i] = {
      open: false,
      floorY: 0.0,
      ceilY: 5.0,
      zone: 0,
      circuit: 0, // 0 = Circuit A, 1 = Circuit B, 2 = Dry/Static
      skylight: 'none',
      arch: null,  // 'NS' or 'EW' (arch opening axis)
      stair: null, // { dir: 'N'|'S'|'E'|'W', y0, y1 }
      lapStripe: false,
      visited: false
    };
  }

  const idx = (cx, cz) => cz * GRID_W + cx;
  const getCell = (cx, cz) => (cx >= 0 && cx < GRID_W && cz >= 0 && cz < GRID_H) ? cells[idx(cx, cz)] : null;

  const carveRect = (x0, z0, x1, z1, props) => {
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = getCell(cx, cz);
        if (!c) continue;
        c.open = true;
        Object.assign(c, props);
      }
    }
  };

  const setStair = (cx, cz, dir, y0, y1, extra = {}) => {
    const c = getCell(cx, cz);
    if (!c) return;
    c.open = true;
    c.floorY = Math.min(y0, y1);
    c.stair = { dir, y0, y1 };
    Object.assign(c, extra);
  };

  // --------------------------------------------------------------------------
  // ZONE 0: EL ATRIO SOLAR (Central Sunlit Hub, cx: 18..26, cz: 18..26)
  // --------------------------------------------------------------------------
  carveRect(18, 18, 26, 26, { floorY: 0.0, ceilY: 5.6, zone: 0, circuit: 0, skylight: 'none', stair: null });
  // Sunken sunlit mirror pool basin
  carveRect(19, 19, 25, 25, { floorY: -0.42, ceilY: 5.6, zone: 0, circuit: 0 });
  // Grand central skylight openings over the Atrium pool
  carveRect(20, 20, 24, 20, { skylight: 'well' });
  carveRect(20, 24, 24, 24, { skylight: 'well' });
  getCell(22, 22).skylight = 'well';
  // Central Echo Basin Plinth (cx=22, cz=22)
  carveRect(22, 22, 22, 22, { floorY: 0.14, ceilY: 6.4, zone: 0, circuit: 0, skylight: 'well' });

  // --------------------------------------------------------------------------
  // ROUTE 1 (North): Atrium -> ZONE 1: LA GALERÍA DE COLUMNAS
  // --------------------------------------------------------------------------
  carveRect(21, 13, 23, 17, { floorY: -0.24, ceilY: 4.8, zone: 0, circuit: 0 });
  carveRect(21, 17, 23, 17, { arch: 'NS' });
  getCell(22, 15).skylight = 'well';
  carveRect(21, 13, 23, 13, { arch: 'NS' });

  // Zone 1: La Galería de Columnas (cx: 13..24, cz: 4..12)
  carveRect(13, 4, 24, 12, { floorY: -0.66, ceilY: 5.8, zone: 1, circuit: 0 });
  // Dry perimeter walkways on South and East edges
  carveRect(24, 5, 24, 11, { floorY: 0.0, ceilY: 5.8, zone: 1, circuit: 0 });
  setStair(23, 11, 'E', -0.66, 0.0, { ceilY: 5.8, zone: 1, circuit: 0 });
  // Diagonal clerestory skylights across the hypostyle columns
  for (let cx = 14; cx <= 22; cx += 3) {
    getCell(cx, 5).skylight = 'well';
    getCell(cx + 1, 9).skylight = 'well';
  }
  // North Shrine Island for Resonator I (cx: 17..19, cz: 5..6)
  carveRect(17, 5, 19, 6, { floorY: 0.08, ceilY: 6.2, zone: 1, circuit: 0 });
  getCell(18, 5).skylight = 'well';
  setStair(18, 7, 'N', -0.66, 0.08, { ceilY: 5.8, zone: 1, circuit: 0 });

  // Waterfall Colonnade Passage East: Column Gallery -> Oculus Rotunda (cx: 25..28, cz: 8..10)
  carveRect(25, 8, 28, 10, { floorY: -0.18, ceilY: 4.6, zone: 1, circuit: 0 });
  getCell(26, 9).skylight = 'well';
  carveRect(25, 8, 25, 10, { arch: 'EW' });
  carveRect(28, 8, 28, 10, { arch: 'EW' });

  // Secret Low-Water Sunken Tunnel: Column Gallery <-> Emerald Cistern!
  // Submerged when Circuit A is HIGH (-0.06m), walkable when Circuit A is LOW (-1.05m)!
  setStair(12, 9, 'W', -0.66, -1.38, { ceilY: 3.4, zone: 1, circuit: 0 });
  setStair(11, 9, 'W', -1.38, -2.12, { ceilY: 2.2, zone: 1, circuit: 0 });
  carveRect(8, 9, 10, 10, { floorY: -2.12, ceilY: -0.18, zone: 4, circuit: 0 }); // Low ceiling (-0.18m)!
  carveRect(8, 11, 9, 12, { floorY: -2.12, ceilY: 3.6, zone: 4, circuit: 0 });
  setStair(8, 13, 'S', -2.12, -1.40, { ceilY: 4.2, zone: 4, circuit: 0 });
  setStair(8, 14, 'S', -1.40, -0.68, { ceilY: 4.6, zone: 4, circuit: 0 });
  setStair(8, 15, 'S', -0.68, 0.0, { ceilY: 5.2, zone: 4, circuit: 0 });

  // --------------------------------------------------------------------------
  // ROUTE 2 (East): Atrium -> ZONE 2: LOS BAÑOS TERMALES DE ÁMBAR
  // --------------------------------------------------------------------------
  carveRect(27, 21, 30, 23, { floorY: 0.0, ceilY: 4.6, zone: 2, circuit: 1 });
  carveRect(27, 21, 27, 23, { arch: 'EW' });
  carveRect(29, 21, 29, 23, { arch: 'EW' });
  getCell(28, 22).skylight = 'amberLamp';

  // Zone 2: Amber Thermal Baths (cx: 31..40, cz: 18..27)
  carveRect(31, 18, 34, 27, { floorY: -0.18, ceilY: 5.0, zone: 2, circuit: 1 });
  // Dry North-West corner pedestal for Hydraulic Valve B1
  carveRect(31, 18, 32, 19, { floorY: 0.04, ceilY: 5.0, zone: 2, circuit: 1 });
  // Stepped deeper middle thermal bath
  carveRect(35, 19, 37, 26, { floorY: -0.78, ceilY: 5.2, zone: 2, circuit: 1 });
  setStair(35, 22, 'E', -0.18, -0.78, { ceilY: 5.2, zone: 2, circuit: 1 });
  setStair(35, 23, 'E', -0.18, -0.78, { ceilY: 5.2, zone: 2, circuit: 1 });
  // Warm Grotto Shrine Pavilion for Resonator II (cx: 38..40, cz: 21..24)
  carveRect(38, 21, 40, 24, { floorY: 0.08, ceilY: 5.4, zone: 2, circuit: 1 });
  setStair(38, 22, 'E', -0.78, 0.08, { ceilY: 5.2, zone: 2, circuit: 1 });
  getCell(39, 22).skylight = 'well';
  getCell(33, 20).skylight = 'amberLamp';
  getCell(33, 25).skylight = 'amberLamp';
  getCell(36, 21).skylight = 'well';
  getCell(36, 24).skylight = 'amberLamp';

  // North Thermal Canal: Amber Baths -> Oculus Rotunda (cx: 33..35, cz: 13..17)
  carveRect(33, 13, 35, 17, { floorY: -0.20, ceilY: 4.6, zone: 2, circuit: 1 });
  carveRect(33, 17, 35, 17, { arch: 'NS' });
  getCell(34, 15).skylight = 'amberLamp';
  carveRect(33, 13, 35, 13, { arch: 'NS' });

  // --------------------------------------------------------------------------
  // ZONE 3: LA ROTONDA DEL ÓCULO (cx: 29..39, cz: 4..12)
  // --------------------------------------------------------------------------
  carveRect(29, 5, 39, 12, { floorY: -0.20, ceilY: 8.2, zone: 3, circuit: 1 });
  // Chamfer corners to form a grand octagonal rotunda dome!
  getCell(29, 5).open = false;
  getCell(39, 5).open = false;
  getCell(29, 12).open = false;
  getCell(39, 12).open = false;

  // Grand Central Oculus Skylight (3x3 overhead circular/octagonal beam)
  carveRect(33, 7, 35, 9, { skylight: 'oculus' });

  // Central Deep Abyssal Shaft (cx: 32..36, cz: 6..10) with wrap-around submerged stairs!
  carveRect(32, 6, 36, 10, { floorY: -3.40, ceilY: 8.2, zone: 3, circuit: 1 });
  carveRect(33, 7, 35, 9, { floorY: -3.40, ceilY: 8.6, zone: 3, circuit: 1, skylight: 'oculus' });
  // Wrap-around submerged staircase along West & South inner shaft rim: -0.20 -> -3.40m
  carveRect(31, 10, 31, 10, { floorY: -0.20, ceilY: 8.2, zone: 3, circuit: 1 });
  setStair(32, 10, 'E', -0.20, -1.00, { ceilY: 8.2, zone: 3, circuit: 1 });
  setStair(33, 10, 'E', -1.00, -1.80, { ceilY: 8.2, zone: 3, circuit: 1 });
  setStair(34, 10, 'E', -1.80, -2.60, { ceilY: 8.2, zone: 3, circuit: 1 });
  setStair(35, 10, 'E', -2.60, -3.40, { ceilY: 8.2, zone: 3, circuit: 1 });
  // Keep solid safety parapet wall between North outer ring and North Shrine so Shrine MUST be crossed via floating over the abyss!
  getCell(31, 5).open = false;
  getCell(37, 5).open = false;
  getCell(32, 5).open = false;
  getCell(36, 5).open = false;
  // North Isolated Cenital Shrine Alcove (cx: 33..35, cz: 3..5) — reachable when Circuit B is HIGH (-0.06m)!
  carveRect(33, 3, 35, 5, { floorY: 0.08, ceilY: 6.4, zone: 3, circuit: 1 });
  getCell(34, 4).skylight = 'well';

  // Dry South-East Rotunda Rim Pedestal for Secondary Valve B2 (cx=37, cz=11)
  carveRect(37, 11, 38, 11, { floorY: 0.04, ceilY: 8.2, zone: 3, circuit: 1 });

  // Hidden Lower Underwater Sump Chamber ("La Cámara del Sumidero", Exit 2!)
  // Accessible at bottom of Rotunda (-3.40m) ONLY when Circuit B is DRAINED (-2.35m)!
  carveRect(37, 7, 41, 9, { floorY: -3.40, ceilY: -1.22, zone: 3, circuit: 1 });
  carveRect(39, 7, 41, 9, { floorY: -3.05, ceilY: -1.10, zone: 3, circuit: 1 });
  setStair(38, 8, 'E', -3.40, -2.28, { ceilY: -0.60, zone: 3, circuit: 1 });
  carveRect(39, 7, 41, 9, { floorY: -2.28, ceilY: 0.40, zone: 3, circuit: 1 });

  // Shortcut Passage: Rotunda South-West <-> Atrium North-East (cx: 27..30, cz: 11..17)
  carveRect(29, 12, 30, 15, { floorY: 0.0, ceilY: 4.5, zone: 3, circuit: 1 });
  carveRect(26, 15, 28, 17, { floorY: 0.0, ceilY: 4.5, zone: 0, circuit: 0 });
  carveRect(28, 15, 28, 17, { arch: 'EW' });

  // --------------------------------------------------------------------------
  // ROUTE 3 (West): Atrium -> ZONE 4: LA CISTERNA ESMERALDA
  // --------------------------------------------------------------------------
  setStair(17, 22, 'W', 0.0, -0.35, { ceilY: 4.6, zone: 4, circuit: 0 });
  carveRect(14, 21, 16, 23, { floorY: -0.35, ceilY: 4.6, zone: 4, circuit: 0 });
  getCell(15, 22).skylight = 'fluorescent';
  carveRect(14, 21, 14, 23, { arch: 'EW' });

  // Zone 4: Emerald Sub-Cistern (cx: 4..13, cz: 16..28)
  carveRect(4, 16, 13, 28, { floorY: 0.0, ceilY: 5.2, zone: 4, circuit: 0 });
  // Deep Municipal Lap Pool Basin (cx: 6..11, cz: 18..26)
  carveRect(6, 18, 11, 26, { floorY: -1.55, ceilY: 5.2, zone: 4, circuit: 0 });
  for (let cz = 18; cz <= 26; cz++) {
    getCell(7, cz).lapStripe = true;
    getCell(10, cz).lapStripe = true;
  }
  // Pool entry stairs at North and South ends of the lap pool
  setStair(9, 18, 'S', 0.0, -0.78, { ceilY: 5.2, zone: 4, circuit: 0 });
  setStair(9, 19, 'S', -0.78, -1.55, { ceilY: 5.2, zone: 4, circuit: 0 });
  setStair(9, 26, 'N', 0.0, -0.78, { ceilY: 5.2, zone: 4, circuit: 0 });
  setStair(9, 25, 'N', -0.78, -1.55, { ceilY: 5.2, zone: 4, circuit: 0 });

  // Fluorescent strip lights across the Cistern ceiling
  for (let cz = 17; cz <= 27; cz += 3) {
    getCell(6, cz).skylight = 'fluorescent';
    getCell(11, cz).skylight = 'fluorescent';
  }

  // Elevated Cantilevered Diving Platform / Shrine in Cistern (cx: 5..8, cz: 22)
  setStair(5, 20, 'S', 0.0, 0.45, { ceilY: 5.2, zone: 4, circuit: 2 });
  setStair(5, 21, 'S', 0.45, 0.90, { ceilY: 5.2, zone: 4, circuit: 2 });
  carveRect(5, 22, 8, 23, { floorY: 0.90, ceilY: 5.2, zone: 4, circuit: 2 });

  // --------------------------------------------------------------------------
  // ROUTE 4 (South Elevated Loop): ZONE 5: EL ACUEDUCTO SUSPENDIDO
  // Connects West Cistern + Central Atrium + East Thermal Baths at +1.80m!
  // --------------------------------------------------------------------------
  // Central Atrium South Grand Stairway (cx: 21..23, cz: 27..31): 0.0 -> +1.80m
  setStair(22, 27, 'S', 0.0, 0.45, { ceilY: 5.8, zone: 0, circuit: 2 });
  setStair(22, 28, 'S', 0.45, 0.90, { ceilY: 6.0, zone: 5, circuit: 2 });
  setStair(22, 29, 'S', 0.90, 1.35, { ceilY: 6.2, zone: 5, circuit: 2 });
  setStair(22, 30, 'S', 1.35, 1.80, { ceilY: 6.6, zone: 5, circuit: 2 });
  carveRect(21, 31, 23, 32, { floorY: 1.80, ceilY: 6.6, zone: 5, circuit: 2 });
  getCell(22, 27).arch = 'NS';

  // West Cistern South Stairwell (cx: 10..11, cz: 29..33): 0.0 -> +1.80m
  setStair(10, 29, 'S', 0.0, 0.45, { ceilY: 5.4, zone: 4, circuit: 2 });
  setStair(10, 30, 'S', 0.45, 0.90, { ceilY: 5.8, zone: 5, circuit: 2 });
  setStair(10, 31, 'S', 0.90, 1.35, { ceilY: 6.2, zone: 5, circuit: 2 });
  setStair(10, 32, 'S', 1.35, 1.80, { ceilY: 6.6, zone: 5, circuit: 2 });

  // East Thermal Baths South Stairwell (cx: 33..34, cz: 28..32): -0.18 -> +1.80m
  setStair(33, 28, 'S', -0.18, 0.32, { ceilY: 5.4, zone: 2, circuit: 2 });
  setStair(33, 29, 'S', 0.32, 0.82, { ceilY: 5.8, zone: 5, circuit: 2 });
  setStair(33, 30, 'S', 0.82, 1.32, { ceilY: 6.2, zone: 5, circuit: 2 });
  setStair(33, 31, 'S', 1.32, 1.80, { ceilY: 6.6, zone: 5, circuit: 2 });
  carveRect(33, 32, 33, 32, { floorY: 1.80, ceilY: 6.6, zone: 5, circuit: 2 });

  // Main Suspended Aqueduct Sky-Gallery (cx: 10..34, cz: 33..36)
  carveRect(10, 33, 34, 36, { floorY: 1.80, ceilY: 6.6, zone: 5, circuit: 2 });
  // Shallow serene sky-reflecting mirror channel down center of the Aqueduct
  carveRect(12, 34, 32, 35, { floorY: 1.62, ceilY: 6.6, zone: 5, circuit: 2 });
  // Walkways cross at cx=22
  carveRect(21, 33, 23, 36, { floorY: 1.80, ceilY: 6.8, zone: 5, circuit: 2 });
  for (let cx = 12; cx <= 32; cx += 4) {
    getCell(cx, 34).skylight = 'well';
    getCell(cx, 36).skylight = 'horizonWindow';
  }

  // Mirador del Horizonte Shrine Overlook (cx: 20..24, cz: 37..40) for Resonator V!
  carveRect(20, 37, 24, 40, { floorY: 1.98, ceilY: 7.2, zone: 5, circuit: 2 });
  getCell(22, 38).skylight = 'oculus';
  getCell(20, 40).skylight = 'horizonWindow';
  getCell(22, 40).skylight = 'horizonWindow';
  getCell(24, 40).skylight = 'horizonWindow';

  // --------------------------------------------------------------------------
  // Architectural Cylindrical Pillars (with physical collision circles!)
  // --------------------------------------------------------------------------
  const pillars = [];
  const addPillar = (x, z, y0, y1, radius, zone, circuit) => {
    pillars.push({ x, z, y0, y1, radius, zone, circuit });
  };

  // Atrium Solar colonnade pillars (8 grand white tiled pillars framing the mirror pool)
  const atriumPillarCoords = [
    [19.0, 19.0], [25.0, 19.0], [19.0, 25.0], [25.0, 25.0],
    [21.0, 19.0], [23.0, 19.0], [21.0, 25.0], [23.0, 25.0]
  ];
  for (const [gx, gz] of atriumPillarCoords) {
    addPillar((gx + 0.5) * CELL, (gz + 0.5) * CELL, -0.36, 5.6, 0.36, 0, 0);
  }

  // Zone 1: Hypostyle Column Gallery (forest of 12 tall tiled columns in glowing water)
  for (let gx = 15; gx <= 21; gx += 3) {
    for (let gz = 6; gz <= 11; gz += 2.5) {
      // Avoid blocking stairs at (18, 7)
      if (Math.abs(gx - 18) < 0.5 && Math.abs(gz - 6) < 1.8) continue;
      addPillar((gx + 0.5) * CELL, (gz + 0.2) * CELL, -0.68, 5.8, 0.40, 1, 0);
    }
  }

  // Zone 2: Amber Thermal Baths pillars
  addPillar(34.5 * CELL, 20.5 * CELL, -0.20, 5.0, 0.35, 2, 1);
  addPillar(34.5 * CELL, 25.5 * CELL, -0.20, 5.0, 0.35, 2, 1);

  // Zone 3: Rotunda perimeter monumental columns
  const rotundaCols = [
    [31.2, 6.2], [37.8, 6.2], [31.2, 11.2], [37.8, 11.2]
  ];
  for (const [gx, gz] of rotundaCols) {
    addPillar(gx * CELL, gz * CELL, -0.22, 8.2, 0.44, 3, 1);
  }

  // Zone 5: Suspended Aqueduct colonnade pillars
  for (let gx = 13; gx <= 31; gx += 6) {
    if (Math.abs(gx - 22) < 2) continue;
    addPillar((gx + 0.5) * CELL, 33.8 * CELL, 1.60, 6.6, 0.32, 5, 2);
    addPillar((gx + 0.5) * CELL, 35.8 * CELL, 1.60, 6.6, 0.32, 5, 2);
  }

  // --------------------------------------------------------------------------
  // Interactive Non-Linear Objects: Resonators, Hydraulic Valves, Shortcut Gate, Anomalies, Exits
  // --------------------------------------------------------------------------
  const resonators = [
    {
      id: 0,
      name: 'Resonador I — Eco del Alba',
      zoneName: 'La Galería de Columnas',
      x: 18.5 * CELL, y: 0.08, z: 5.5 * CELL,
      color: [0.35, 0.96, 0.92],
      freq: 392.0, // G4
      activated: false
    },
    {
      id: 1,
      name: 'Resonador II — Eco Termal',
      zoneName: 'Baños Termales de Ámbar',
      x: 39.5 * CELL, y: 0.08, z: 22.5 * CELL,
      color: [1.0, 0.74, 0.32],
      freq: 440.0, // A4
      activated: false
    },
    {
      id: 2,
      name: 'Resonador III — Eco Cenital',
      zoneName: 'La Rotonda del Óculo',
      x: 34.5 * CELL, y: 0.08, z: 4.0 * CELL,
      color: [0.48, 0.84, 1.0],
      freq: 523.25, // C5
      activated: false
    },
    {
      id: 3,
      name: 'Resonador IV — Eco Nocturno',
      zoneName: 'La Cisterna Esmeralda',
      x: 8.2 * CELL, y: 0.90, z: 22.5 * CELL,
      color: [0.30, 1.0, 0.72],
      freq: 587.33, // D5
      activated: false
    },
    {
      id: 4,
      name: 'Resonador V — Eco del Horizonte',
      zoneName: 'El Acueducto Suspendido',
      x: 22.5 * CELL, y: 1.98, z: 39.2 * CELL,
      color: [0.98, 0.92, 0.68],
      freq: 659.25, // E5
      activated: false
    }
  ];

  const valves = [
    {
      id: 'A1',
      circuit: 'A',
      name: 'Válvula Hidráulica A (Galería)',
      x: 24.4 * CELL, y: 0.0, z: 8.5 * CELL,
      angle: 0
    },
    {
      id: 'A2',
      circuit: 'A',
      name: 'Válvula Hidráulica A (Cisterna)',
      x: 12.4 * CELL, y: 0.0, z: 19.5 * CELL,
      angle: 0
    },
    {
      id: 'B1',
      circuit: 'B',
      name: 'Válvula Hidráulica B (Termas)',
      x: 31.6 * CELL, y: 0.04, z: 18.6 * CELL,
      angle: 0
    },
    {
      id: 'B2',
      circuit: 'B',
      name: 'Válvula Hidráulica B (Rotonda)',
      x: 37.6 * CELL, y: 0.04, z: 11.5 * CELL,
      angle: 0
    }
  ];

  const shortcutGate = {
    id: 'gate_rotunda_atrium',
    name: 'Compuerta de Atajo (Atrio ↔ Rotonda)',
    cx: 28, cz: 15,
    x: 29.0 * CELL, y: 0.0, z: 15.5 * CELL,
    rotY: Math.PI * 0.5,
    open: false,
    openProgress: 0.0
  };

  const anomalies = [
    {
      id: 0,
      title: 'Anomalía #1: El Flotador Solitario',
      note: 'Un salvavidas rojo y blanco mece el agua tibia sin que haya brisa alguna.',
      x: 20.5 * CELL, y: -0.06, z: 21.2 * CELL,
      circuit: 0,
      kind: 'floatie',
      discovered: false
    },
    {
      id: 1,
      title: 'Anomalía #2: Intercomunicador de Piscina',
      note: 'Del auricular cromado solo sale el murmullo lejano de olas rompiendo bajo techo.',
      x: 13.3 * CELL, y: 1.35, z: 25.5 * CELL,
      circuit: 2,
      kind: 'phone',
      discovered: false
    },
    {
      id: 2,
      title: 'Anomalía #3: Reloj sin Agujas',
      note: 'La esfera empañada vibra a 60 Hz, suspendida en una tarde perpetua.',
      x: 15.5 * CELL, y: 1.65, z: 4.15 * CELL,
      circuit: 2,
      kind: 'clock',
      discovered: false
    },
    {
      id: 3,
      title: 'Anomalía #4: Placa Termohidráulica 1997',
      note: '«Nivel freático infinito. No vaciar simultáneamente ambos sifones sin supervisión.»',
      x: 37.5 * CELL, y: 0.45, z: 26.8 * CELL,
      circuit: 2,
      kind: 'plaque',
      discovered: false
    },
    {
      id: 4,
      title: 'Anomalía #5: Ventanal al Vacío Blanco',
      note: 'Más allá del arco no hay ciudad ni cielo: solo una neblina cálida que huele a cloro y lluvia.',
      x: 16.5 * CELL, y: 3.0, z: 36.85 * CELL,
      circuit: 2,
      kind: 'window',
      discovered: false
    },
    {
      id: 5,
      title: 'Anomalía #6: Drenaje Abisal del Óculo',
      note: 'En el fondo drenado de la rotonda se escucha tu propio paso medio segundo antes de darlo.',
      x: 34.5 * CELL, y: -3.35, z: 8.5 * CELL,
      circuit: 1,
      kind: 'drain',
      discovered: false
    }
  ];

  const exits = [
    {
      id: 'solar_ascent',
      name: 'Portal del Ascenso Solar',
      x: 22.5 * CELL, y: 0.14, z: 22.5 * CELL,
      minResonators: 3,
      requiresDrainedB: false
    },
    {
      id: 'deep_threshold',
      name: 'Umbral del Sumidero Profundo',
      x: 40.5 * CELL, y: -2.28, z: 8.5 * CELL,
      minResonators: 2,
      requiresDrainedB: true
    }
  ];

  // --------------------------------------------------------------------------
  // Light Sources Collection (for GI Baker + Real-time Dynamic Point Lights)
  // --------------------------------------------------------------------------
  const giEmissives = [];
  const dynamicLights = [];
  const volumetricShafts = [];

  for (let cz = 0; cz < GRID_H; cz++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const c = getCell(cx, cz);
      if (!c || !c.open) continue;
      const wx = (cx + 0.5) * CELL;
      const wz = (cz + 0.5) * CELL;

      if (c.skylight === 'well') {
        giEmissives.push({ x: wx, y: c.ceilY - 0.1, z: wz, color: [1.35, 1.32, 1.24], radius: 13.5 });
        // Water turquoise bounce virtual emitter below skylight
        giEmissives.push({ x: wx, y: c.floorY + 0.35, z: wz, color: [0.22, 0.56, 0.60], radius: 8.5 });
        volumetricShafts.push({ x: wx, yTop: c.ceilY + 0.35, yBot: c.floorY, z: wz, rx: 0.82, rz: 0.82, color: [1.0, 0.97, 0.90] });
      } else if (c.skylight === 'oculus') {
        giEmissives.push({ x: wx, y: c.ceilY - 0.1, z: wz, color: [1.65, 1.62, 1.55], radius: 18.0 });
        giEmissives.push({ x: wx, y: -0.2, z: wz, color: [0.24, 0.66, 0.76], radius: 11.0 });
        if (cx === 34 && cz === 8) {
          volumetricShafts.push({ x: wx, yTop: c.ceilY + 0.6, yBot: -2.2, z: wz, rx: 2.45, rz: 2.45, color: [0.96, 0.98, 1.0] });
        } else if (cx === 22 && cz === 38) {
          volumetricShafts.push({ x: wx, yTop: c.ceilY + 0.4, yBot: c.floorY, z: wz, rx: 1.35, rz: 1.35, color: [1.0, 0.97, 0.90] });
        }
      } else if (c.skylight === 'fluorescent') {
        giEmissives.push({ x: wx, y: c.ceilY - 0.15, z: wz, color: [0.58, 0.84, 0.80], radius: 9.5 });
        dynamicLights.push({ x: wx, y: c.ceilY - 0.35, z: wz, radius: 8.5, color: [0.42, 0.66, 0.64] });
      } else if (c.skylight === 'amberLamp') {
        giEmissives.push({ x: wx, y: c.floorY + 1.4, z: wz, color: [1.18, 0.72, 0.32], radius: 10.5 });
        dynamicLights.push({ x: wx, y: c.floorY + 0.85, z: wz, radius: 9.0, color: [1.25, 0.68, 0.24] });
      } else if (c.skylight === 'horizonWindow') {
        giEmissives.push({ x: wx, y: c.floorY + 2.2, z: wz + 0.6, color: [1.28, 1.30, 1.28], radius: 12.0 });
      }
    }
  }

  // Add underwater cyan pool-niche lights in Cistern, Rotunda Abyss, and Sunken Tunnel
  const underwaterNiches = [
    { x: 11.8 * CELL, y: -1.15, z: 20.5 * CELL, radius: 8.0, color: [0.16, 0.78, 0.86] },
    { x: 11.8 * CELL, y: -1.15, z: 24.5 * CELL, radius: 8.0, color: [0.16, 0.78, 0.86] },
    { x: 9.5 * CELL, y: -1.55, z: 9.5 * CELL, radius: 7.5, color: [0.20, 0.82, 0.88] },
    { x: 34.5 * CELL, y: -2.40, z: 8.5 * CELL, radius: 10.5, color: [0.18, 0.76, 0.96] },
    { x: 40.2 * CELL, y: -1.40, z: 8.5 * CELL, radius: 8.5, color: [0.30, 0.88, 0.98] },
    { x: 22.5 * CELL, y: -0.10, z: 22.5 * CELL, radius: 8.0, color: [0.40, 0.85, 0.88] }
  ];
  for (const nl of underwaterNiches) {
    dynamicLights.push(nl);
    giEmissives.push({ x: nl.x, y: nl.y, z: nl.z, color: nl.color.map(v => v * 0.65), radius: nl.radius });
  }

  // --------------------------------------------------------------------------
  // Fast 12-Ray Hemisphere AO & Multi-Source Radiosity GI Baker (Cached Lattice)
  // --------------------------------------------------------------------------
  const HEMI_DIRS = [
    [0, 1, 0],
    [0.707, 0.707, 0], [-0.707, 0.707, 0], [0, 0.707, 0.707], [0, 0.707, -0.707],
    [0.5, 0.5, 0.707], [-0.5, 0.5, 0.707], [0.5, 0.5, -0.707], [-0.5, 0.5, -0.707],
    [0.92, 0.38, 0.0], [-0.92, 0.38, 0.0], [0.0, 0.38, 0.92]
  ];

  const isPointSolid = (wx, wy, wz) => {
    const cx = Math.floor(wx / CELL);
    const cz = Math.floor(wz / CELL);
    const c = getCell(cx, cz);
    if (!c || !c.open) return true;
    if (wy < c.floorY - 0.05 || wy > c.ceilY + 0.05) return true;
    return false;
  };

  const giCache = new Map();
  const sampleGI = (px, py, pz, nx, ny, nz) => {
    // Quantize to 0.33m spatial + normal key so shared vertices reuse instantly
    const kx = Math.round(px * 3), ky = Math.round(py * 3), kz = Math.round(pz * 3);
    const kn = (Math.round(nx * 2) + 2) * 25 + (Math.round(ny * 2) + 2) * 5 + (Math.round(nz * 2) + 2);
    const key = (((kx & 511) * 128 + ((ky + 32) & 127)) * 512 + (kz & 511)) * 128 + kn;
    const cached = giCache.get(key);
    if (cached) return cached;

    const ox = px + nx * 0.12;
    const oy = py + ny * 0.12;
    const oz = pz + nz * 0.12;

    // Ambient Occlusion via 3D grid short-range + mid-range raymarch
    let openScore = 0;
    let totalWeight = 0;

    // Build tangent basis around N
    let ux = 1, uy = 0, uz = 0;
    if (Math.abs(nx) > 0.8) { ux = 0; uy = 0; uz = 1; }
    let tx = ny * uz - nz * uy;
    let ty = nz * ux - nx * uz;
    let tz = nx * uy - ny * ux;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen; ty /= tLen; tz /= tLen;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    for (let i = 0; i < HEMI_DIRS.length; i++) {
      const hd = HEMI_DIRS[i];
      const dx = tx * hd[0] + nx * hd[1] + bx * hd[2];
      const dy = ty * hd[0] + ny * hd[1] + by * hd[2];
      const dz = tz * hd[0] + nz * hd[1] + bz * hd[2];

      let hitDist = 3.2;
      const steps = [0.32, 0.75, 1.35, 2.25];
      for (let s = 0; s < steps.length; s++) {
        const d = steps[s];
        if (isPointSolid(ox + dx * d, oy + dy * d, oz + dz * d)) {
          hitDist = d;
          break;
        }
      }
      const w = hd[1];
      openScore += (hitDist / 3.2) * w;
      totalWeight += w;
    }

    const ao = clamp(0.24 + 0.78 * (openScore / Math.max(totalWeight, 0.001)), 0.18, 1.0);

    // Accumulate direct + soft bounced radiosity from architectural skylights, windows, and lamps
    const cx = clamp(Math.floor(px / CELL), 0, GRID_W - 1);
    const cz = clamp(Math.floor(pz / CELL), 0, GRID_H - 1);
    const cellHere = getCell(cx, cz);
    const baseAmb = (cellHere && cellHere.zone === 4)
      ? [0.055, 0.095, 0.10] // Deeper liminal contrast in Emerald Cistern
      : [0.11, 0.145, 0.155];

    let ir = baseAmb[0], ig = baseAmb[1], ib = baseAmb[2];

    for (let i = 0; i < giEmissives.length; i++) {
      const em = giEmissives[i];
      const lx = em.x - ox;
      const ly = em.y - oy;
      const lz = em.z - oz;
      const d2 = lx * lx + ly * ly + lz * lz;
      const r2 = em.radius * em.radius;
      if (d2 > r2) continue;

      const d = Math.sqrt(d2) || 0.001;
      const ndotl = (lx * nx + ly * ny + lz * nz) / d;
      // Wrap lighting simulates multi-bounce tiled room radiosity while preserving cylindrical 3D relief
      const wrap = clamp(ndotl * 0.66 + 0.36, 0.07, 1.0);

      // Coarse 2-point line-of-sight shadow attenuation
      let vis = 1.0;
      if (d > 1.8) {
        if (isPointSolid(ox + lx * 0.38, oy + ly * 0.38, oz + lz * 0.38)) vis *= 0.36;
        if (isPointSolid(ox + lx * 0.70, oy + ly * 0.70, oz + lz * 0.70)) vis *= 0.42;
      }

      const falloff = Math.pow(1.0 - d / em.radius, 1.92) / (1.0 + d2 * 0.082);
      const contrib = wrap * vis * falloff * 1.05;
      ir += em.color[0] * contrib;
      ig += em.color[1] * contrib;
      ib += em.color[2] * contrib;
    }

    const res = [Math.min(ir, 1.72), Math.min(ig, 1.72), Math.min(ib, 1.72), ao];
    giCache.set(key, res);
    return res;
  };

  // --------------------------------------------------------------------------
  // Helper: Edge Floor Elevation of a Cell on Side ('N' | 'S' | 'W' | 'E')
  // --------------------------------------------------------------------------
  const getEdgeFloorRange = (c, side) => {
    if (!c.stair) return [c.floorY, c.floorY];
    const { dir, y0, y1 } = c.stair;
    const lo = Math.min(y0, y1);
    const hi = Math.max(y0, y1);
    // Entry edge is opposite of dir, exit edge is dir
    if (
      (dir === 'S' && side === 'N') ||
      (dir === 'N' && side === 'S') ||
      (dir === 'E' && side === 'W') ||
      (dir === 'W' && side === 'E')
    ) {
      return [y0, y0];
    }
    if (dir === side) {
      return [y1, y1];
    }
    // Lateral cheek side of staircase spans from lo to hi
    return [lo, hi];
  };

  // --------------------------------------------------------------------------
  // Compile Static Architectural World Mesh (Tiles, Steps, Arches, Skylights, Pillars)
  // --------------------------------------------------------------------------
  const worldMesh = new MeshBuilder();

  for (let cz = 0; cz < GRID_H; cz++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const c = getCell(cx, cz);
      if (!c || !c.open) continue;

      const x0 = cx * CELL;
      const x1 = (cx + 1) * CELL;
      const z0 = cz * CELL;
      const z1 = (cz + 1) * CELL;
      const tileCol = ZONES[c.zone].tile;
      const floorCol = c.lapStripe ? [0.16, 0.36, 0.52] : tileCol;
      const floorMat = c.lapStripe ? 1 : 0;

      // 1. FLOOR OR 5-STEP TILED STAIRCASE
      if (!c.stair) {
        worldMesh.addQuad(
          [x0, c.floorY, z1], [x1, c.floorY, z1], [x1, c.floorY, z0], [x0, c.floorY, z0],
          [0, 1, 0], floorCol, floorMat, c.circuit, 2, 2, sampleGI
        );
      } else {
        const NSTEPS = 5;
        const { dir, y0, y1 } = c.stair;
        for (let s = 0; s < NSTEPS; s++) {
          const tA = s / NSTEPS;
          const tB = (s + 1) / NSTEPS;
          const yCurr = (s === NSTEPS - 1) ? y1 : lerp(y0, y1, tB);
          const treadY = (s === 0) ? lerp(y0, y1, 0.2) : yCurr;
          const prevY = (s === 0) ? y0 : lerp(y0, y1, tA);

          if (dir === 'S') {
            const za = lerp(z0, z1, tA), zb = lerp(z0, z1, tB);
            worldMesh.addQuad([x0, treadY, zb], [x1, treadY, zb], [x1, treadY, za], [x0, treadY, za], [0, 1, 0], tileCol, 0, c.circuit, 2, 1, sampleGI);
            if (Math.abs(treadY - prevY) > 0.005) {
              if (treadY > prevY) {
                worldMesh.addQuad([x1, prevY, za], [x0, prevY, za], [x0, treadY, za], [x1, treadY, za], [0, 0, -1], tileCol, 1, c.circuit, 2, 1, sampleGI);
              } else {
                worldMesh.addQuad([x0, treadY, za], [x1, treadY, za], [x1, prevY, za], [x0, prevY, za], [0, 0, 1], tileCol, 1, c.circuit, 2, 1, sampleGI);
              }
            }
          } else if (dir === 'N') {
            const za = lerp(z1, z0, tA), zb = lerp(z1, z0, tB);
            worldMesh.addQuad([x0, treadY, za], [x1, treadY, za], [x1, treadY, zb], [x0, treadY, zb], [0, 1, 0], tileCol, 0, c.circuit, 2, 1, sampleGI);
            if (Math.abs(treadY - prevY) > 0.005) {
              if (treadY > prevY) {
                worldMesh.addQuad([x0, prevY, za], [x1, prevY, za], [x1, treadY, za], [x0, treadY, za], [0, 0, 1], tileCol, 1, c.circuit, 2, 1, sampleGI);
              } else {
                worldMesh.addQuad([x1, treadY, za], [x0, treadY, za], [x0, prevY, za], [x1, prevY, za], [0, 0, -1], tileCol, 1, c.circuit, 2, 1, sampleGI);
              }
            }
          } else if (dir === 'E') {
            const xa = lerp(x0, x1, tA), xb = lerp(x0, x1, tB);
            worldMesh.addQuad([xa, treadY, z1], [xb, treadY, z1], [xb, treadY, z0], [xa, treadY, z0], [0, 1, 0], tileCol, 0, c.circuit, 1, 2, sampleGI);
            if (Math.abs(treadY - prevY) > 0.005) {
              if (treadY > prevY) {
                worldMesh.addQuad([xa, prevY, z0], [xa, prevY, z1], [xa, treadY, z1], [xa, treadY, z0], [-1, 0, 0], tileCol, 1, c.circuit, 1, 2, sampleGI);
              } else {
                worldMesh.addQuad([xa, treadY, z1], [xa, treadY, z0], [xa, prevY, z0], [xa, prevY, z1], [1, 0, 0], tileCol, 1, c.circuit, 1, 2, sampleGI);
              }
            }
          } else if (dir === 'W') {
            const xa = lerp(x1, x0, tA), xb = lerp(x1, x0, tB);
            worldMesh.addQuad([xb, treadY, z1], [xa, treadY, z1], [xa, treadY, z0], [xb, treadY, z0], [0, 1, 0], tileCol, 0, c.circuit, 1, 2, sampleGI);
            if (Math.abs(treadY - prevY) > 0.005) {
              if (treadY > prevY) {
                worldMesh.addQuad([xa, prevY, z1], [xa, prevY, z0], [xa, treadY, z0], [xa, treadY, z1], [1, 0, 0], tileCol, 1, c.circuit, 1, 2, sampleGI);
              } else {
                worldMesh.addQuad([xa, treadY, z0], [xa, treadY, z1], [xa, prevY, z1], [xa, prevY, z0], [-1, 0, 0], tileCol, 1, c.circuit, 1, 2, sampleGI);
              }
            }
          }
        }
      }

      // 2. CEILING / RECESSED SKYLIGHT WELL / FLUORESCENT FIXTURE
      if (c.skylight === 'well' || c.skylight === 'oculus') {
        const wellTop = c.ceilY + 1.15;
        const inset = (c.skylight === 'oculus') ? 0.0 : 0.22;
        const sx0 = x0 + inset, sx1 = x1 - inset, sz0 = z0 + inset, sz1 = z1 - inset;

        if (inset > 0.01) {
          worldMesh.addQuad([x0, c.ceilY, z0], [x1, c.ceilY, z0], [x1, c.ceilY, sz0], [x0, c.ceilY, sz0], [0, -1, 0], tileCol, 0, c.circuit, 2, 1, sampleGI);
          worldMesh.addQuad([x0, c.ceilY, sz1], [x1, c.ceilY, sz1], [x1, c.ceilY, z1], [x0, c.ceilY, z1], [0, -1, 0], tileCol, 0, c.circuit, 2, 1, sampleGI);
          worldMesh.addQuad([x0, c.ceilY, sz0], [sx0, c.ceilY, sz0], [sx0, c.ceilY, sz1], [x0, c.ceilY, sz1], [0, -1, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
          worldMesh.addQuad([sx1, c.ceilY, sz0], [x1, c.ceilY, sz0], [x1, c.ceilY, sz1], [sx1, c.ceilY, sz1], [0, -1, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
        }
        worldMesh.addQuad([sx0, c.ceilY, sz0], [sx1, c.ceilY, sz0], [sx1, wellTop, sz0], [sx0, wellTop, sz0], [0, 0, 1], tileCol, 0, 2, 2, 1, sampleGI);
        worldMesh.addQuad([sx1, c.ceilY, sz1], [sx0, c.ceilY, sz1], [sx0, wellTop, sz1], [sx1, wellTop, sz1], [0, 0, -1], tileCol, 0, 2, 2, 1, sampleGI);
        worldMesh.addQuad([sx0, c.ceilY, sz1], [sx0, c.ceilY, sz0], [sx0, wellTop, sz0], [sx0, wellTop, sz1], [1, 0, 0], tileCol, 0, 2, 2, 1, sampleGI);
        worldMesh.addQuad([sx1, c.ceilY, sz0], [sx1, c.ceilY, sz1], [sx1, wellTop, sz1], [sx1, wellTop, sz0], [-1, 0, 0], tileCol, 0, 2, 2, 1, sampleGI);
        const skyCol = (c.skylight === 'oculus') ? [1.65, 1.72, 1.82] : [1.68, 1.62, 1.48];
        worldMesh.addQuad([sx0, wellTop, sz0], [sx1, wellTop, sz0], [sx1, wellTop, sz1], [sx0, wellTop, sz1], [0, -1, 0], skyCol, 3, 2, 1, 1, null);
      } else {
        worldMesh.addQuad(
          [x0, c.ceilY, z0], [x1, c.ceilY, z0], [x1, c.ceilY, z1], [x0, c.ceilY, z1],
          [0, -1, 0], tileCol, 0, c.circuit, 2, 2, sampleGI
        );
        if (c.skylight === 'fluorescent') {
          worldMesh.addBox(x0 + 0.25, c.ceilY - 0.10, z0 + 0.78, x1 - 0.25, c.ceilY - 0.01, z1 - 0.78, [1.25, 1.65, 1.58], 3, 2, null);
        } else if (c.skylight === 'amberLamp') {
          worldMesh.addBox(x0 + 0.65, c.ceilY - 0.16, z0 + 0.65, x1 - 0.65, c.ceilY - 0.01, z1 - 0.65, [1.85, 1.12, 0.42], 3, 2, null);
        }
      }

      // 3. CARDINAL WALLS, POOL LEDGES, & UPPER SOFFITS
      const sides = [
        { side: 'N', nx: 0, nz: 1, dcx: 0, dcz: -1, pA: [x0, z0], pB: [x1, z0] },
        { side: 'S', nx: 0, nz: -1, dcx: 0, dcz: 1, pA: [x1, z1], pB: [x0, z1] },
        { side: 'W', nx: 1, nz: 0, dcx: -1, dcz: 0, pA: [x0, z1], pB: [x0, z0] },
        { side: 'E', nx: -1, nz: 0, dcx: 1, dcz: 0, pA: [x1, z0], pB: [x1, z1] }
      ];

      const addWallSpan = (pA, pB, yBot, yTop, nx, nz) => {
        if (yTop - yBot <= 0.005) return;
        const subV = Math.max(1, Math.min(5, Math.ceil((yTop - yBot) / 1.3)));
        worldMesh.addQuad(
          [pA[0], yBot, pA[1]], [pB[0], yBot, pB[1]], [pB[0], yTop, pB[1]], [pA[0], yTop, pA[1]],
          [nx, 0, nz], tileCol, 0, c.circuit, 2, subV, sampleGI
        );
      };

      for (const s of sides) {
        const nb = getCell(cx + s.dcx, cz + s.dcz);
        const [myLo] = getEdgeFloorRange(c, s.side);

        if (!nb || !nb.open) {
          if (c.skylight === 'horizonWindow' && s.side === 'S') {
            const winBot = c.floorY + 0.85;
            const winTop = c.ceilY - 1.05;
            addWallSpan(s.pA, s.pB, myLo, winBot, s.nx, s.nz);
            addWallSpan(s.pA, s.pB, winTop, c.ceilY, s.nx, s.nz);
            worldMesh.addQuad(
              [s.pA[0], winBot, s.pA[1]], [s.pB[0], winBot, s.pB[1]],
              [s.pB[0], winTop, s.pB[1]], [s.pA[0], winTop, s.pA[1]],
              [s.nx, 0, s.nz], [1.55, 1.62, 1.66], 3, 2, 1, 1, null
            );
          } else {
            addWallSpan(s.pA, s.pB, myLo, c.ceilY, s.nx, s.nz);
          }
        } else {
          const oppSide = s.side === 'N' ? 'S' : s.side === 'S' ? 'N' : s.side === 'W' ? 'E' : 'W';
          const [, nbHi] = getEdgeFloorRange(nb, oppSide);
          if (nbHi > myLo + 0.005) {
            addWallSpan(s.pA, s.pB, myLo, Math.min(nbHi, c.ceilY), s.nx, s.nz);
          }
          if (c.ceilY > nb.ceilY + 0.005) {
            addWallSpan(s.pA, s.pB, Math.max(nb.ceilY, myLo), c.ceilY, s.nx, s.nz);
          }
        }
      }

      // 4. TRUE CURVED SEMICIRCULAR ROMAN ARCHWAYS (Full 3D Masonry Vault Blocks)
      if (c.arch) {
        const archR = 0.88; // 12cm solid tiled masonry pier on each side!
        const springY = c.ceilY - 1.25;
        const SEGS = 10;
        const mx = (x0 + x1) * 0.5;
        const mz = (z0 + z1) * 0.5;

        if (c.arch === 'NS') {
          // Lateral flank closure walls so adjacent open bays never see paper-thin spandrels
          worldMesh.addQuad([x0, springY, z0], [x0, springY, z1], [x0, c.ceilY, z1], [x0, c.ceilY, z0], [-1, 0, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
          worldMesh.addQuad([x1, springY, z1], [x1, springY, z0], [x1, c.ceilY, z0], [x1, c.ceilY, z1], [1, 0, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
        } else if (c.arch === 'EW') {
          worldMesh.addQuad([x1, springY, z0], [x0, springY, z0], [x0, c.ceilY, z0], [x1, c.ceilY, z0], [0, 0, -1], tileCol, 0, c.circuit, 1, 1, sampleGI);
          worldMesh.addQuad([x0, springY, z1], [x1, springY, z1], [x1, c.ceilY, z1], [x0, c.ceilY, z1], [0, 0, 1], tileCol, 0, c.circuit, 1, 1, sampleGI);
        }

        for (let i = 0; i < SEGS; i++) {
          const a0 = (i / SEGS) * Math.PI;
          const a1 = ((i + 1) / SEGS) * Math.PI;
          const ca0 = -Math.cos(a0), sa0 = Math.sin(a0);
          const ca1 = -Math.cos(a1), sa1 = Math.sin(a1);

          if (c.arch === 'NS') {
            const ax0 = mx + ca0 * archR, ay0 = springY + sa0 * archR;
            const ax1 = mx + ca1 * archR, ay1 = springY + sa1 * archR;
            const inNx = -(ca0 + ca1) * 0.5, inNy = -(sa0 + sa1) * 0.5;
            worldMesh.addQuad(
              [ax0, ay0, z0], [ax0, ay0, z1], [ax1, ay1, z1], [ax1, ay1, z0],
              [inNx, inNy, 0], tileCol, 1, c.circuit, 1, 1, sampleGI
            );
            worldMesh.addQuad([ax0, ay0, z1], [ax1, ay1, z1], [ax1, c.ceilY, z1], [ax0, c.ceilY, z1], [0, 0, 1], tileCol, 0, c.circuit, 1, 1, sampleGI);
            worldMesh.addQuad([ax1, ay1, z0], [ax0, ay0, z0], [ax0, c.ceilY, z0], [ax1, c.ceilY, z0], [0, 0, -1], tileCol, 0, c.circuit, 1, 1, sampleGI);
            if (i === 0 || i === SEGS - 1) {
              const pxA = (i === 0) ? x0 : mx + archR;
              const pxB = (i === 0) ? mx - archR : x1;
              worldMesh.addBox(pxA, c.floorY, z0, pxB, c.ceilY, z1, tileCol, 1, c.circuit, sampleGI);
            }
          } else if (c.arch === 'EW') {
            const az0 = mz + ca0 * archR, ay0 = springY + sa0 * archR;
            const az1 = mz + ca1 * archR, ay1 = springY + sa1 * archR;
            const inNz = -(ca0 + ca1) * 0.5, inNy = -(sa0 + sa1) * 0.5;
            worldMesh.addQuad(
              [x1, ay0, az0], [x0, ay0, az0], [x0, ay1, az1], [x1, ay1, az1],
              [0, inNy, inNz], tileCol, 1, c.circuit, 1, 1, sampleGI
            );
            worldMesh.addQuad([x1, ay0, az0], [x1, ay1, az1], [x1, c.ceilY, az1], [x1, c.ceilY, az0], [1, 0, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
            worldMesh.addQuad([x0, ay1, az1], [x0, ay0, az0], [x0, c.ceilY, az0], [x0, c.ceilY, az1], [-1, 0, 0], tileCol, 0, c.circuit, 1, 1, sampleGI);
            if (i === 0 || i === SEGS - 1) {
              const pzA = (i === 0) ? z0 : mz + archR;
              const pzB = (i === 0) ? mz - archR : z1;
              worldMesh.addBox(x0, c.floorY, pzA, x1, c.ceilY, pzB, tileCol, 1, c.circuit, sampleGI);
            }
          }
        }
      }
    }
  }

  // 5. ADD CYLINDRICAL TILED PILLARS WITH PLINTHS & CAPITALS
  for (const p of pillars) {
    const col = ZONES[p.zone].tile;
    worldMesh.addCylinder(p.x, p.y0, p.y1, p.z, p.radius, 16, col, 1, p.circuit, sampleGI, false);
    // Square mosaic plinth base & top capital
    const pr = p.radius * 1.18;
    worldMesh.addBox(p.x - pr, p.y0, p.z - pr, p.x + pr, p.y0 + 0.24, p.z + pr, col, 1, p.circuit, sampleGI);
    worldMesh.addBox(p.x - pr, p.y1 - 0.26, p.z - pr, p.x + pr, p.y1, p.z + pr, col, 1, p.circuit, sampleGI);
  }

  // 6. STATIC CHROME POOL LADDERS, ECHO BASIN PEDESTAL, VALVE PEDESTALS, & ANOMALY PROPS
  // Central Echo Basin Pedestal in Atrium (22.5*CELL, 22.5*CELL)
  const ax = 22.5 * CELL, az = 22.5 * CELL;
  worldMesh.addCylinder(ax, 0.14, 1.05, az, 0.42, 16, [0.92, 0.95, 0.96], 1, 0, sampleGI, true);
  worldMesh.addTorus(ax, 1.08, az, 0.45, 0.045, 20, 10, 'Y', [0.85, 0.88, 0.90], 2, 0);

  // Resonator Tiled Pedestals
  for (const res of resonators) {
    worldMesh.addCylinder(res.x, res.y, res.y + 0.96, res.z, 0.30, 14, [0.92, 0.95, 0.96], 1, 2, sampleGI, true);
    worldMesh.addTorus(res.x, res.y + 0.98, res.z, 0.32, 0.035, 16, 8, 'Y', [0.82, 0.86, 0.88], 2, 2);
  }

  // Hydraulic Valve Chrome Standpipes
  for (const v of valves) {
    worldMesh.addCylinder(v.x, v.y, v.y + 1.02, v.z, 0.08, 10, [0.78, 0.82, 0.85], 2, 2, sampleGI, true);
    worldMesh.addBox(v.x - 0.18, v.y, v.z - 0.18, v.x + 0.18, v.y + 0.12, v.z + 0.18, [0.72, 0.76, 0.78], 2, 2, sampleGI);
  }

  // Chrome Natatorium Pool Handrails / Ladders (Cistern & Atrium)
  const addPoolLadder = (lx, lz, yBot, yTop) => {
    const chrome = [0.86, 0.90, 0.92];
    worldMesh.addCylinder(lx - 0.24, yBot, yTop + 0.55, lz, 0.028, 8, chrome, 2, 0, sampleGI, true);
    worldMesh.addCylinder(lx + 0.24, yBot, yTop + 0.55, lz, 0.028, 8, chrome, 2, 0, sampleGI, true);
    for (let ry = yBot + 0.35; ry < yTop; ry += 0.32) {
      worldMesh.addBox(lx - 0.24, ry, lz - 0.025, lx + 0.24, ry + 0.04, lz + 0.025, chrome, 2, 0, sampleGI);
    }
  };
  addPoolLadder(6.12 * CELL, 20.5 * CELL, -1.55, 0.0);
  addPoolLadder(11.88 * CELL, 24.5 * CELL, -1.55, 0.0);
  addPoolLadder(31.95 * CELL, 8.5 * CELL, -3.40, -0.20);

  // Static Anomaly Props (Wall Intercom, Foggy Natatorium Clock, Brass Plaque, Sump Drain Grate)
  // Intercom (#1)
  worldMesh.addBox(13.02 * CELL, 1.15, 25.35 * CELL, 13.16 * CELL, 1.58, 25.65 * CELL, [0.78, 0.82, 0.84], 2, 2, sampleGI);
  worldMesh.addBox(13.15 * CELL, 1.28, 25.44 * CELL, 13.22 * CELL, 1.48, 25.56 * CELL, [0.20, 0.24, 0.26], 4, 2, sampleGI);
  // Clock without hands (#2)
  worldMesh.addTorus(15.5 * CELL, 2.25, 4.06 * CELL, 0.34, 0.04, 18, 8, 'Z', [0.75, 0.79, 0.82], 2, 2);
  worldMesh.addBox(15.26 * CELL, 2.01, 4.02 * CELL, 15.74 * CELL, 2.49, 4.07 * CELL, [0.94, 0.96, 0.96], 4, 2, sampleGI);
  // Brass Thermal Plaque (#3)
  worldMesh.addBox(37.25 * CELL, 1.15, 26.92 * CELL, 37.75 * CELL, 1.48, 26.99 * CELL, [0.85, 0.66, 0.32], 2, 2, sampleGI);
  // Rotunda Abyssal Drain Grate (#5)
  worldMesh.addCylinder(34.5 * CELL, -3.40, -3.36, 8.5 * CELL, 0.78, 16, [0.35, 0.42, 0.45], 2, 1, sampleGI, true);

  // Aqueduct Serene Reflecting Channel Static Water Glaze (circuit 2 at y = 1.74m -> rendered as translucent water or glossy cyan mosaic!)
  // Let's make a dedicated subtle cyan glass/water sheet or include Aqueduct trough in water mesh?
  // Wait: Planar reflection FBO mirrors around Circuit A/B water plane near the player; for the elevated Aqueduct (+1.62m), let's fill the trough with ultra-glossy turquoise glass-tile mosaic at y=1.62m + glowing cove trim so planar reflections stay 100% physically exact for Circuits A & B!
  for (let cx = 12; cx <= 32; cx++) {
    if (cx >= 21 && cx <= 23) continue;
    worldMesh.addBox(cx * CELL + 0.05, 1.62, 34 * CELL + 0.05, (cx + 1) * CELL - 0.05, 1.65, 36 * CELL - 0.05, [0.42, 0.82, 0.86], 1, 2, sampleGI);
  }

  // --------------------------------------------------------------------------
  // Build Subdivided Water Surface Mesh for Circuit A & Circuit B Cells
  // --------------------------------------------------------------------------
  const waterVerts = []; // stride 4 floats: x, y(0), z, circuitId
  const SUB_W = 4; // 0.5m water triangles for smooth wave & ripple vertex displacement
  for (let cz = 0; cz < GRID_H; cz++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const c = getCell(cx, cz);
      if (!c || !c.open || c.circuit > 1) continue;
      // Include cell in water mesh if its floor (or stair bottom) can go below high water (-0.04m)
      if (c.floorY > 0.02) continue;

      const x0 = cx * CELL, z0 = cz * CELL;
      const step = CELL / SUB_W;
      const cid = c.circuit;
      for (let ix = 0; ix < SUB_W; ix++) {
        for (let iz = 0; iz < SUB_W; iz++) {
          const xa = x0 + ix * step, xb = xa + step;
          const za = z0 + iz * step, zb = za + step;
          waterVerts.push(
            xa, 0, zb, cid,  xb, 0, zb, cid,  xb, 0, za, cid,
            xa, 0, zb, cid,  xb, 0, za, cid,  xa, 0, za, cid
          );
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Build Volumetric Skylight God-Ray Cones Mesh
  // --------------------------------------------------------------------------
  const shaftVerts = []; // stride 10 floats: pos(3), normal(3), col(3), vNorm(1)
  for (const sh of volumetricShafts) {
    const SEGS = 12;
    const tiltX = 0.55, tiltZ = 0.35; // Slight warm sun angle
    for (let i = 0; i < SEGS; i++) {
      const a0 = (i / SEGS) * Math.PI * 2;
      const a1 = ((i + 1) / SEGS) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      const top0 = [sh.x + c0 * sh.rx * 0.88, sh.yTop, sh.z + s0 * sh.rz * 0.88];
      const top1 = [sh.x + c1 * sh.rx * 0.88, sh.yTop, sh.z + s1 * sh.rz * 0.88];
      const bot0 = [sh.x + tiltX + c0 * sh.rx * 1.45, sh.yBot, sh.z + tiltZ + s0 * sh.rz * 1.45];
      const bot1 = [sh.x + tiltX + c1 * sh.rx * 1.45, sh.yBot, sh.z + tiltZ + s1 * sh.rz * 1.45];

      const pushSV = (p, nx, nz, a) => {
        shaftVerts.push(p[0], p[1], p[2], nx, 0.15, nz, sh.color[0], sh.color[1], sh.color[2], a);
      };
      pushSV(top0, c0, s0, 0.0);
      pushSV(bot0, c0, s0, 1.0);
      pushSV(bot1, c1, s1, 1.0);

      pushSV(top0, c0, s0, 0.0);
      pushSV(bot1, c1, s1, 1.0);
      pushSV(top1, c1, s1, 0.0);
    }
  }

  // --------------------------------------------------------------------------
  // Build Dynamic Prop Prototype Meshes (Valve Wheel, Resonator Crystal, Floatie, Gate, Portal)
  // --------------------------------------------------------------------------
  // 1. Valve Wheel Mesh (centered at origin, rotates around Z or Y)
  const valveWheelBuilder = new MeshBuilder();
  valveWheelBuilder.addTorus(0, 0, 0, 0.28, 0.036, 18, 8, 'Y', [0.88, 0.62, 0.24], 2, 2);
  valveWheelBuilder.addBox(-0.27, -0.02, -0.025, 0.27, 0.02, 0.025, [0.88, 0.62, 0.24], 2, 2);
  valveWheelBuilder.addBox(-0.025, -0.02, -0.27, 0.025, 0.02, 0.27, [0.88, 0.62, 0.24], 2, 2);

  // 2. Resonator Crystal Octahedron Mesh (unit octahedron centered at origin, emissive matId=3)
  const crystalBuilder = new MeshBuilder();
  const octR = 0.22, octH = 0.38;
  const octPts = [[octR, 0, 0], [0, 0, octR], [-octR, 0, 0], [0, 0, -octR]];
  for (let i = 0; i < 4; i++) {
    const pA = octPts[i], pB = octPts[(i + 1) % 4];
    const pushTri = (a, b, c, n) => {
      for (const v of [a, b, c]) {
        crystalBuilder.pushVertex(v[0], v[1], v[2], n[0], n[1], n[2], 1.0, 1.0, 1.0, 1, 1, 1, 1, 3, 2);
      }
    };
    pushTri([0, octH, 0], pB, pA, [0, 0.6, 0]);
    pushTri([0, -octH, 0], pA, pB, [0, -0.6, 0]);
  }

  // 3. Red & White Lifebuoy Pool Floatie Mesh (centered at origin)
  const floatieBuilder = new MeshBuilder();
  const segM = 20, segT = 10;
  for (let i = 0; i < segM; i++) {
    const isRed = (Math.floor((i / segM) * 8) % 2) === 0;
    const col = isRed ? [0.88, 0.20, 0.16] : [0.96, 0.96, 0.95];
    const u0 = (i / segM) * Math.PI * 2;
    const u1 = ((i + 1) / segM) * Math.PI * 2;
    for (let j = 0; j < segT; j++) {
      const v0 = (j / segT) * Math.PI * 2;
      const v1 = ((j + 1) / segT) * Math.PI * 2;
      const pt = (u, v) => {
        const r = 0.36 + 0.115 * Math.cos(v);
        return {
          p: [r * Math.cos(u), 0.115 * Math.sin(v), r * Math.sin(u)],
          n: [Math.cos(u) * Math.cos(v), Math.sin(v), Math.sin(u) * Math.cos(v)]
        };
      };
      const a = pt(u0, v0), b = pt(u1, v0), c = pt(u1, v1), d = pt(u0, v1);
      for (const vtx of [a, b, c, a, c, d]) {
        floatieBuilder.pushVertex(vtx.p[0], vtx.p[1], vtx.p[2], vtx.n[0], vtx.n[1], vtx.n[2], col[0], col[1], col[2], 0.9, 0.94, 0.95, 0.95, 4, 0);
      }
    }
  }

  // 4. Chrome Sluice Shortcut Gate Mesh (2m wide vertical bar grille centered at origin)
  const gateBuilder = new MeshBuilder();
  gateBuilder.addBox(-0.98, 2.35, -0.07, 0.98, 2.50, 0.07, [0.76, 0.80, 0.84], 2, 2);
  gateBuilder.addBox(-0.98, 0.02, -0.07, 0.98, 0.14, 0.07, [0.76, 0.80, 0.84], 2, 2);
  for (let bx = -0.84; bx <= 0.85; bx += 0.24) {
    gateBuilder.addCylinder(bx, 0.10, 2.40, 0, 0.032, 8, [0.84, 0.88, 0.90], 2, 2, null, false);
  }

  // 5. Glowing Exit Portal Ring Mesh (centered at origin)
  const portalBuilder = new MeshBuilder();
  portalBuilder.addTorus(0, 1.25, 0, 0.78, 0.065, 24, 10, 'Z', [1.35, 1.75, 1.85], 3, 2);
  portalBuilder.addCylinder(0, 0.05, 0.12, 0, 0.72, 20, [1.1, 1.55, 1.65], 3, 2, null, true);

  // --------------------------------------------------------------------------
  // Exact Floor Height & Ceiling Query Functions for Physics & Collisions
  // --------------------------------------------------------------------------
  const sampleFloorHeight = (wx, wz) => {
    const cx = Math.floor(wx / CELL);
    const cz = Math.floor(wz / CELL);
    const c = getCell(cx, cz);
    if (!c || !c.open) return 999.0;
    if (!c.stair) return c.floorY;

    const lx = (wx - cx * CELL) / CELL; // 0..1
    const lz = (wz - cz * CELL) / CELL; // 0..1
    const { dir, y0, y1 } = c.stair;
    let t = 0;
    if (dir === 'S') t = lz;
    else if (dir === 'N') t = 1.0 - lz;
    else if (dir === 'E') t = lx;
    else if (dir === 'W') t = 1.0 - lx;
    return lerp(y0, y1, clamp(t, 0, 1));
  };

  return {
    cells,
    getCell,
    sampleFloorHeight,
    pillars,
    resonators,
    valves,
    shortcutGate,
    anomalies,
    exits,
    dynamicLights,
    worldVerts: worldMesh.toFloat32Array(),
    waterVerts: new Float32Array(waterVerts),
    shaftVerts: new Float32Array(shaftVerts),
    propMeshes: {
      valveWheel: valveWheelBuilder.toFloat32Array(),
      crystal: crystalBuilder.toFloat32Array(),
      floatie: floatieBuilder.toFloat32Array(),
      gate: gateBuilder.toFloat32Array(),
      portal: portalBuilder.toFloat32Array()
    },
    spawn: {
      x: 22.5 * CELL,
      y: 0.0,
      z: 25.5 * CELL,
      yaw: 0.0, // looking toward -Z across the sunlit Atrium pool & Echo Basin!
      pitch: -0.03
    }
  };
}
