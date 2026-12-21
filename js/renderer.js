// ============================================================================
// renderer.js — 4-Pass WebGL2 Realistic Poolrooms Rendering Engine
// Pass 1: Planar Mirror Reflection FBO
// Pass 2: Main Opaque PBR + GI + Caustics Scene FBO (Color + Depth24)
// Pass 3: Blit + Physical Beer-Lambert Water Surface + Soft Volumetric Shafts
// Pass 4: Quarter-Res Kawase HDR Bloom + ACES Filmic Tone Mapping Composite
// ============================================================================

import {
  mat4Create, mat4Identity, mat4Perspective, mat4LookAt,
  mat4Multiply, mat4Invert, clamp, lerp
} from './math.js';
import {
  TILE_VS, TILE_FS, WATER_VS, WATER_FS,
  SHAFT_VS, SHAFT_FS, POST_VS,
  BLOOM_EXTRACT_FS, BLOOM_BLUR_FS, COMPOSITE_FS
} from './shaders.js';
import { CELL, GRID_W, GRID_H, ZONES } from './world.js';

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('GLSL Compile Error: ' + info);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error('GLSL Link Error: ' + info);
  }
  return prog;
}

export class PoolroomsRenderer {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.world = world;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      throw new Error('WebGL2 no está disponible en este dispositivo/navegador.');
    }
    this.gl = gl;

    // Detect HDR RGBA16F color-renderable support with automatic RGBA8 fallback
    this.useFloatFBO = this._detectHalfFloatRenderable();

    // Quality settings
    this.quality = 'high';
    this.settings = {
      renderScale: 0.92,
      maxDpr: 1.65,
      planarReflections: true,
      reflScale: 0.55,
      volumetrics: true,
      bloom: true,
      exposure: 0.90
    };

    // Compile shader programs
    this.progTile = createProgram(gl, TILE_VS, TILE_FS);
    this.progWater = createProgram(gl, WATER_VS, WATER_FS);
    this.progShaft = createProgram(gl, SHAFT_VS, SHAFT_FS);
    this.progBloomExtract = createProgram(gl, POST_VS, BLOOM_EXTRACT_FS);
    this.progBloomBlur = createProgram(gl, POST_VS, BLOOM_BLUR_FS);
    this.progComposite = createProgram(gl, POST_VS, COMPOSITE_FS);

    this.uTile = this._cacheUniforms(this.progTile, [
      'uViewProj', 'uModel', 'uCamPos', 'uTime', 'uWaterLevels', 'uWetHighMark',
      'uClipSign', 'uClipY', 'uFogColor', 'uFogDensity', 'uLightCount',
      'uLightPosRadius[0]', 'uLightColor[0]', 'uFlashlightOn', 'uFlashPos',
      'uFlashDir', 'uLucidMode', 'uHdrEncoding', 'uTintColor'
    ]);
    this.uWater = this._cacheUniforms(this.progWater, [
      'uViewProj', 'uTime', 'uWaterLevels', 'uRipples[0]',
      'uSceneColor', 'uSceneDepth', 'uReflectColor', 'uInvViewProj',
      'uCamPos', 'uResolution', 'uFogColor', 'uFogDensity',
      'uReflectionEnabled', 'uFlashlightOn', 'uFlashPos', 'uFlashDir',
      'uLucidMode', 'uHdrEncoding'
    ]);
    this.uShaft = this._cacheUniforms(this.progShaft, [
      'uViewProj', 'uSceneDepth', 'uInvViewProj', 'uCamPos',
      'uResolution', 'uTime', 'uLucidMode'
    ]);
    this.uBloomExtract = this._cacheUniforms(this.progBloomExtract, ['uTex', 'uHdrEncoding']);
    this.uBloomBlur = this._cacheUniforms(this.progBloomBlur, ['uTex', 'uTexelOffset']);
    this.uComposite = this._cacheUniforms(this.progComposite, [
      'uSceneTex', 'uBloomTex', 'uBloomStrength', 'uExposure',
      'uUnderwaterAmt', 'uTime', 'uHdrEncoding'
    ]);

    // Upload static & dynamic geometry VAOs
    this.worldMesh = this._createTileMesh(world.worldVerts);
    this.valveMesh = this._createTileMesh(world.propMeshes.valveWheel);
    this.crystalMesh = this._createTileMesh(world.propMeshes.crystal);
    this.floatieMesh = this._createTileMesh(world.propMeshes.floatie);
    this.gateMesh = this._createTileMesh(world.propMeshes.gate);
    this.portalMesh = this._createTileMesh(world.propMeshes.portal);

    this.waterMesh = this._createWaterMesh(world.waterVerts);
    this.shaftMesh = this._createShaftMesh(world.shaftVerts);
    this.emptyVAO = gl.createVertexArray();

    // Pre-allocated matrices & uniform arrays (zero per-frame GC churn!)
    this.matProj = mat4Create();
    this.matView = mat4Create();
    this.matViewProj = mat4Create();
    this.matInvViewProj = mat4Create();
    this.matReflView = mat4Create();
    this.matReflViewProj = mat4Create();
    this.matIdentity = mat4Create();
    this.matModel = mat4Create();

    this.lightPosRadiusArr = new Float32Array(16 * 4);
    this.lightColorArr = new Float32Array(16 * 3);

    // Interactive water ripples ring buffer (10 ripples * vec4)
    this.ripples = new Float32Array(10 * 4);
    this.rippleCursor = 0;

    // Smooth atmospheric fog transitions between zones
    this.currFogColor = [...ZONES[0].fog];
    this.currFogDensity = ZONES[0].fogDensity;

    // Offscreen framebuffers
    this.fbos = null;
    this.width = 0;
    this.height = 0;
    this.resize();
  }

  _detectHalfFloatRenderable() {
    const gl = this.gl;
    const ext = gl.getExtension('EXT_color_buffer_float');
    if (!ext) return false;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 8, 8, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    return ok;
  }

  _cacheUniforms(prog, names) {
    const gl = this.gl;
    const map = {};
    for (const n of names) {
      const cleanKey = n.replace('[0]', '');
      map[cleanKey] = gl.getUniformLocation(prog, n);
    }
    return map;
  }

  _createTileMesh(floatData) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, floatData, gl.STATIC_DRAW);

    const STRIDE = 15 * 4;
    // 0: aPos (3)
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    // 1: aNormal (3)
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRIDE, 12);
    // 2: aColor (3)
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE, 24);
    // 3: aGI (4)
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, STRIDE, 36);
    // 4: aMat (2)
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, STRIDE, 52);

    gl.bindVertexArray(null);
    return { vao, vbo, count: floatData.length / 15 };
  }

  _createWaterMesh(floatData) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, floatData, gl.STATIC_DRAW);

    const STRIDE = 4 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, STRIDE, 12);

    gl.bindVertexArray(null);
    return { vao, vbo, count: floatData.length / 4 };
  }

  _createShaftMesh(floatData) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, floatData, gl.STATIC_DRAW);

    const STRIDE = 10 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRIDE, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, STRIDE, 24);

    gl.bindVertexArray(null);
    return { vao, vbo, count: floatData.length / 10 };
  }

  setQualityPreset(preset) {
    this.quality = preset;
    if (preset === 'ultra') {
      this.settings.renderScale = 1.0;
      this.settings.maxDpr = 1.85;
      this.settings.planarReflections = true;
      this.settings.reflScale = 0.62;
      this.settings.volumetrics = true;
      this.settings.bloom = true;
    } else if (preset === 'high') {
      this.settings.renderScale = 0.90;
      this.settings.maxDpr = 1.55;
      this.settings.planarReflections = true;
      this.settings.reflScale = 0.50;
      this.settings.volumetrics = true;
      this.settings.bloom = true;
    } else {
      this.settings.renderScale = 0.74;
      this.settings.maxDpr = 1.25;
      this.settings.planarReflections = false;
      this.settings.reflScale = 0.40;
      this.settings.volumetrics = false;
      this.settings.bloom = true;
    }
    this.resize(true);
  }

  addRipple(x, z, time, amplitude = 1.0) {
    const base = this.rippleCursor * 4;
    this.ripples[base] = x;
    this.ripples[base + 1] = z;
    this.ripples[base + 2] = time;
    this.ripples[base + 3] = amplitude;
    this.rippleCursor = (this.rippleCursor + 1) % 10;
  }

  resize(force = false) {
    const dpr = Math.min(window.devicePixelRatio || 1, this.settings.maxDpr);
    const cssW = Math.max(2, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(2, this.canvas.clientHeight || window.innerHeight);
    const targetW = Math.max(64, Math.floor(cssW * dpr * this.settings.renderScale));
    const targetH = Math.max(64, Math.floor(cssH * dpr * this.settings.renderScale));

    if (!force && targetW === this.width && targetH === this.height && this.fbos) {
      return;
    }

    this.width = targetW;
    this.height = targetH;
    this.canvas.width = targetW;
    this.canvas.height = targetH;
    this._rebuildFramebuffers();
  }

  _createColorTex(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.useFloatFBO) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _rebuildFramebuffers() {
    const gl = this.gl;
    if (this.fbos) {
      const f = this.fbos;
      [f.fboReflect, f.fboScene, f.fboLit, f.fboBloomA, f.fboBloomB].forEach(x => gl.deleteFramebuffer(x));
      [f.reflectColorTex, f.sceneColorTex, f.sceneDepthTex, f.litColorTex, f.bloomTexA, f.bloomTexB].forEach(x => gl.deleteTexture(x));
      [f.reflectDepthRBO, f.litDepthRBO].forEach(x => gl.deleteRenderbuffer(x));
    }

    const w = this.width;
    const h = this.height;
    const rw = Math.max(32, Math.floor(w * this.settings.reflScale));
    const rh = Math.max(32, Math.floor(h * this.settings.reflScale));
    const bw = Math.max(16, Math.floor(w * 0.25));
    const bh = Math.max(16, Math.floor(h * 0.25));

    // 1. Planar Reflection FBO
    const reflectColorTex = this._createColorTex(rw, rh);
    const reflectDepthRBO = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, reflectDepthRBO);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, rw, rh);
    const fboReflect = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboReflect);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, reflectColorTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, reflectDepthRBO);

    // 2. Main Scene Opaque FBO (Color + Sampleable Depth24 Texture with NEAREST filter)
    const sceneColorTex = this._createColorTex(w, h);
    const sceneDepthTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, sceneDepthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fboScene = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneColorTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, sceneDepthTex, 0);

    // 3. Lit Composite FBO (receives blitted opaque scene + water + volumetric sunbeams)
    const litColorTex = this._createColorTex(w, h);
    const litDepthRBO = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, litDepthRBO);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    const fboLit = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboLit);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, litColorTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, litDepthRBO);

    // 4. Quarter-Res HDR Bloom Ping-Pong FBOs
    const bloomTexA = this._createColorTex(bw, bh);
    const fboBloomA = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomA);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bloomTexA, 0);

    const bloomTexB = this._createColorTex(bw, bh);
    const fboBloomB = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboBloomB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bloomTexB, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.fbos = {
      w, h, rw, rh, bw, bh,
      fboReflect, reflectColorTex, reflectDepthRBO,
      fboScene, sceneColorTex, sceneDepthTex,
      fboLit, litColorTex, litDepthRBO,
      fboBloomA, bloomTexA,
      fboBloomB, bloomTexB
    };
  }

  _buildModelTRS(tx, ty, tz, rotY = 0, rotX = 0, scale = 1.0) {
    const m = this.matModel;
    const cy = Math.cos(rotY), sy = Math.sin(rotY);
    const cx = Math.cos(rotX), sx = Math.sin(rotX);

    m[0] = cy * scale;
    m[1] = sx * sy * scale;
    m[2] = -cx * sy * scale;
    m[3] = 0;

    m[4] = 0;
    m[5] = cx * scale;
    m[6] = sx * scale;
    m[7] = 0;

    m[8] = sy * scale;
    m[9] = -sx * cy * scale;
    m[10] = cx * cy * scale;
    m[11] = 0;

    m[12] = tx;
    m[13] = ty;
    m[14] = tz;
    m[15] = 1;
    return m;
  }

  _gatherLights(camX, camY, camZ, state) {
    const candidates = [];
    for (const l of this.world.dynamicLights) {
      const dx = l.x - camX, dy = l.y - camY, dz = l.z - camZ;
      candidates.push({ x: l.x, y: l.y, z: l.z, r: l.radius, c: l.color, d2: dx * dx + dy * dy + dz * dz });
    }
    for (const res of this.world.resonators) {
      const mult = res.activated ? 1.85 : 0.65;
      const rad = res.activated ? 9.5 : 5.5;
      const ly = res.y + 1.45;
      const dx = res.x - camX, dy = ly - camY, dz = res.z - camZ;
      candidates.push({
        x: res.x, y: ly, z: res.z, r: rad,
        c: [res.color[0] * mult, res.color[1] * mult, res.color[2] * mult],
        d2: dx * dx + dy * dy + dz * dz
      });
    }
    if (state.solarPortalUnlocked) {
      const ex = this.world.exits[0];
      const dx = ex.x - camX, dy = ex.y + 1.3 - camY, dz = ex.z - camZ;
      candidates.push({ x: ex.x, y: ex.y + 1.3, z: ex.z, r: 11.0, c: [1.5, 1.42, 0.95], d2: dx * dx + dy * dy + dz * dz });
    }
    if (state.deepPortalUnlocked) {
      const ex = this.world.exits[1];
      const dx = ex.x - camX, dy = ex.y + 1.3 - camY, dz = ex.z - camZ;
      candidates.push({ x: ex.x, y: ex.y + 1.3, z: ex.z, r: 10.5, c: [0.35, 1.35, 1.65], d2: dx * dx + dy * dy + dz * dz });
    }

    candidates.sort((a, b) => a.d2 - b.d2);
    const count = Math.min(16, candidates.length);
    for (let i = 0; i < count; i++) {
      const L = candidates[i];
      this.lightPosRadiusArr[i * 4] = L.x;
      this.lightPosRadiusArr[i * 4 + 1] = L.y;
      this.lightPosRadiusArr[i * 4 + 2] = L.z;
      this.lightPosRadiusArr[i * 4 + 3] = L.r;

      this.lightColorArr[i * 3] = L.c[0];
      this.lightColorArr[i * 3 + 1] = L.c[1];
      this.lightColorArr[i * 3 + 2] = L.c[2];
    }
    return count;
  }

  _drawOpaqueScene(viewProj, eyeX, eyeY, eyeZ, clipSign, clipY, state, lightCount, flashDirX, flashDirY, flashDirZ) {
    const gl = this.gl;
    const u = this.uTile;
    gl.useProgram(this.progTile);

    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniformMatrix4fv(u.uModel, false, mat4Identity(this.matIdentity));
    gl.uniform3f(u.uCamPos, eyeX, eyeY, eyeZ);
    gl.uniform1f(u.uTime, state.time);
    gl.uniform2f(u.uWaterLevels, state.waterA, state.waterB);
    gl.uniform2f(u.uWetHighMark, state.wetMarkA, state.wetMarkB);
    gl.uniform1f(u.uClipSign, clipSign);
    gl.uniform1f(u.uClipY, clipY);
    gl.uniform3f(u.uFogColor, this.currFogColor[0], this.currFogColor[1], this.currFogColor[2]);
    gl.uniform1f(u.uFogDensity, this.currFogDensity);
    gl.uniform1i(u.uLightCount, lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(u.uLightPosRadius, this.lightPosRadiusArr);
      gl.uniform3fv(u.uLightColor, this.lightColorArr);
    }
    gl.uniform1f(u.uFlashlightOn, state.flashlight ? 1.0 : 0.0);
    gl.uniform3f(u.uFlashPos, state.camX, state.camY - 0.12, state.camZ);
    gl.uniform3f(u.uFlashDir, flashDirX, flashDirY, flashDirZ);
    gl.uniform1f(u.uLucidMode, state.lucidMode ? 1.0 : 0.0);
    gl.uniform1f(u.uHdrEncoding, this.useFloatFBO ? 1.0 : 0.0);
    gl.uniform3f(u.uTintColor, 1.0, 1.0, 1.0);

    // 1. Static tiled architecture
    gl.bindVertexArray(this.worldMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.worldMesh.count);

    // 2. Dynamic Brass Hydraulic Valve Wheels
    gl.bindVertexArray(this.valveMesh.vao);
    for (const v of this.world.valves) {
      const m = this._buildModelTRS(v.x, v.y + 1.04, v.z, v.angle, 0, 1.0);
      gl.uniformMatrix4fv(u.uModel, false, m);
      gl.drawArrays(gl.TRIANGLES, 0, this.valveMesh.count);
    }

    // 3. Dynamic Shortcut Chrome Grille Gate (slides upward smoothly when unlocked)
    const gate = this.world.shortcutGate;
    if (gate.openProgress < 0.99) {
      gl.bindVertexArray(this.gateMesh.vao);
      const gy = gate.y + gate.openProgress * 2.38;
      const m = this._buildModelTRS(gate.x, gy, gate.z, gate.rotY || 0, 0, 1.0);
      gl.uniformMatrix4fv(u.uModel, false, m);
      gl.drawArrays(gl.TRIANGLES, 0, this.gateMesh.count);
    }

    // 4. Bobbing Red-and-White Lifebuoy Pool Floatie (rides live Circuit A water!)
    const fl = this.world.anomalies[0];
    const floatY = Math.max(-0.34 + 0.11, state.waterA + 0.04 + Math.sin(state.time * 1.6) * 0.018);
    gl.bindVertexArray(this.floatieMesh.vao);
    const fm = this._buildModelTRS(
      fl.x + Math.sin(state.time * 0.45) * 0.08,
      floatY,
      fl.z + Math.cos(state.time * 0.38) * 0.08,
      state.time * 0.18,
      Math.sin(state.time * 1.3) * 0.05,
      1.0
    );
    gl.uniformMatrix4fv(u.uModel, false, fm);
    gl.drawArrays(gl.TRIANGLES, 0, this.floatieMesh.count);

    // 5. Floating & Rotating Resonator Crystals + Central Echo Basin Ring Crystals
    gl.bindVertexArray(this.crystalMesh.vao);
    for (const res of this.world.resonators) {
      const spin = state.time * (res.activated ? 1.85 : 0.55) + res.id;
      const bob = Math.sin(state.time * 2.1 + res.id) * 0.06;
      const glow = res.activated ? 2.15 : 0.72;
      gl.uniform3f(u.uTintColor, res.color[0] * glow, res.color[1] * glow, res.color[2] * glow);
      const cm = this._buildModelTRS(res.x, res.y + 1.48 + bob, res.z, spin, 0.18, res.activated ? 1.12 : 0.92);
      gl.uniformMatrix4fv(u.uModel, false, cm);
      gl.drawArrays(gl.TRIANGLES, 0, this.crystalMesh.count);
    }

    // Mini orbiting resonance indicator gems above the Central Atrium Echo Pedestal!
    const pedX = 22.5 * CELL, pedZ = 22.5 * CELL;
    for (let i = 0; i < 5; i++) {
      const res = this.world.resonators[i];
      const ang = (i / 5) * Math.PI * 2 + state.time * 0.45;
      const rx = pedX + Math.cos(ang) * 0.34;
      const rz = pedZ + Math.sin(ang) * 0.34;
      const ry = 1.34 + Math.sin(state.time * 2.0 + i) * 0.03;
      const glow = res.activated ? 2.2 : 0.22;
      gl.uniform3f(u.uTintColor, res.color[0] * glow, res.color[1] * glow, res.color[2] * glow);
      const mm = this._buildModelTRS(rx, ry, rz, -ang, 0, 0.26);
      gl.uniformMatrix4fv(u.uModel, false, mm);
      gl.drawArrays(gl.TRIANGLES, 0, this.crystalMesh.count);
    }

    // 6. Non-Linear Exit Portals (appear shimmering when unlocked!)
    gl.bindVertexArray(this.portalMesh.vao);
    if (state.solarPortalUnlocked) {
      const ex = this.world.exits[0];
      gl.uniform3f(u.uTintColor, 1.35, 1.25, 0.88);
      const pm = this._buildModelTRS(ex.x, ex.y + 0.95, ex.z, state.time * 0.4, 0, 0.82);
      gl.uniformMatrix4fv(u.uModel, false, pm);
      gl.drawArrays(gl.TRIANGLES, 0, this.portalMesh.count);
    }
    if (state.deepPortalUnlocked) {
      const ex = this.world.exits[1];
      gl.uniform3f(u.uTintColor, 0.55, 1.25, 1.45);
      const pm = this._buildModelTRS(ex.x, ex.y + 0.02, ex.z, Math.PI * 0.5, 0, 1.0);
      gl.uniformMatrix4fv(u.uModel, false, pm);
      gl.drawArrays(gl.TRIANGLES, 0, this.portalMesh.count);
    }
  }

  render(state, dt) {
    this.resize(false);
    const gl = this.gl;
    const f = this.fbos;

    // Smoothly interpolate zone atmospheric mist
    const targetZone = ZONES[state.currentZone] || ZONES[0];
    const fogRate = clamp(dt * 2.2, 0, 1);
    let tfR = targetZone.fog[0], tfG = targetZone.fog[1], tfB = targetZone.fog[2];
    if (state.lucidMode) {
      tfR *= 0.45; tfG *= 0.78; tfB *= 1.15;
    }
    this.currFogColor[0] = lerp(this.currFogColor[0], tfR, fogRate);
    this.currFogColor[1] = lerp(this.currFogColor[1], tfG, fogRate);
    this.currFogColor[2] = lerp(this.currFogColor[2], tfB, fogRate);
    this.currFogDensity = lerp(this.currFogDensity, targetZone.fogDensity, fogRate);

    // Camera basis & projection
    const aspect = f.w / Math.max(1, f.h);
    const fovY = (aspect < 0.85) ? (76 * Math.PI / 180) : (68 * Math.PI / 180); // Wider vertical FOV in mobile portrait!
    mat4Perspective(this.matProj, fovY, aspect, 0.08, 78.0);

    const cosP = Math.cos(state.pitch);
    const sinP = Math.sin(state.pitch);
    const fx = -Math.sin(state.yaw) * cosP;
    const fy = sinP;
    const fz = -Math.cos(state.yaw) * cosP;

    mat4LookAt(
      this.matView,
      state.camX, state.camY, state.camZ,
      state.camX + fx, state.camY + fy, state.camZ + fz,
      0, 1, 0
    );
    mat4Multiply(this.matViewProj, this.matProj, this.matView);
    mat4Invert(this.matInvViewProj, this.matViewProj);

    const lightCount = this._gatherLights(state.camX, state.camY, state.camZ, state);

    // Determine dominant water circuit in view for exact Planar Reflection plane
    const probeX = state.camX + fx * 3.0;
    const probeZ = state.camZ + fz * 3.0;
    const pCell = this.world.getCell(Math.floor(probeX / CELL), Math.floor(probeZ / CELL));
    const hereCell = this.world.getCell(Math.floor(state.camX / CELL), Math.floor(state.camZ / CELL));
    const reflCircuit = (pCell && pCell.open && pCell.circuit === 1) || (hereCell && hereCell.circuit === 1) ? 1 : 0;
    const reflPlaneY = (reflCircuit === 1) ? state.waterB : state.waterA;

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // ------------------------------------------------------------------------
    // PASS 1: Planar Reflection Pass (half-res mirrored camera above waterY)
    // ------------------------------------------------------------------------
    const canReflect = this.settings.planarReflections && (state.camY > reflPlaneY + 0.04);
    if (canReflect) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboReflect);
      gl.viewport(0, 0, f.rw, f.rh);
      gl.clearColor(this.currFogColor[0], this.currFogColor[1], this.currFogColor[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const reflEyeY = 2.0 * reflPlaneY - state.camY;
      mat4LookAt(
        this.matReflView,
        state.camX, reflEyeY, state.camZ,
        state.camX + fx, reflEyeY - fy, state.camZ + fz,
        0, 1, 0
      );
      mat4Multiply(this.matReflViewProj, this.matProj, this.matReflView);

      this._drawOpaqueScene(
        this.matReflViewProj,
        state.camX, reflEyeY, state.camZ,
        1.0, reflPlaneY,
        state, lightCount, fx, fy, fz
      );
    }

    // ------------------------------------------------------------------------
    // PASS 2: Main Opaque PBR + GI + Caustics Scene Pass
    // ------------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboScene);
    gl.viewport(0, 0, f.w, f.h);
    gl.clearColor(this.currFogColor[0], this.currFogColor[1], this.currFogColor[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    this._drawOpaqueScene(
      this.matViewProj,
      state.camX, state.camY, state.camZ,
      0.0, reflPlaneY,
      state, lightCount, fx, fy, fz
    );

    // ------------------------------------------------------------------------
    // PASS 3: Blit Scene -> fboLit, then Render Realistic Water + Volumetric Beams
    // (Prevents any WebGL2 depth/color texture feedback loop!)
    // ------------------------------------------------------------------------
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f.fboScene);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, f.fboLit);
    gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, f.w, f.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, f.w, f.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);

    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboLit);
    gl.viewport(0, 0, f.w, f.h);

    // 3A. Realistic Beer-Lambert Water Surface + Planar Reflection + Footstep Ripples
    gl.useProgram(this.progWater);
    const uw = this.uWater;
    gl.uniformMatrix4fv(uw.uViewProj, false, this.matViewProj);
    gl.uniformMatrix4fv(uw.uInvViewProj, false, this.matInvViewProj);
    gl.uniform1f(uw.uTime, state.time);
    gl.uniform2f(uw.uWaterLevels, state.waterA, state.waterB);
    gl.uniform4fv(uw.uRipples, this.ripples);
    gl.uniform3f(uw.uCamPos, state.camX, state.camY, state.camZ);
    gl.uniform2f(uw.uResolution, f.w, f.h);
    gl.uniform3f(uw.uFogColor, this.currFogColor[0], this.currFogColor[1], this.currFogColor[2]);
    gl.uniform1f(uw.uFogDensity, this.currFogDensity);
    gl.uniform1f(uw.uReflectionEnabled, canReflect ? 1.0 : 0.0);
    gl.uniform1f(uw.uFlashlightOn, state.flashlight ? 1.0 : 0.0);
    gl.uniform3f(uw.uFlashPos, state.camX, state.camY - 0.12, state.camZ);
    gl.uniform3f(uw.uFlashDir, fx, fy, fz);
    gl.uniform1f(uw.uLucidMode, state.lucidMode ? 1.0 : 0.0);
    gl.uniform1f(uw.uHdrEncoding, this.useFloatFBO ? 1.0 : 0.0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, f.sceneColorTex);
    gl.uniform1i(uw.uSceneColor, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, f.sceneDepthTex);
    gl.uniform1i(uw.uSceneDepth, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, f.reflectColorTex);
    gl.uniform1i(uw.uReflectColor, 2);

    gl.bindVertexArray(this.waterMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.waterMesh.count);

    // 3B. Soft Depth-Faded Volumetric Skylight God-Rays (Additive Blending)
    if (this.settings.volumetrics && this.shaftMesh.count > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST); // Depth fade is computed smoothly against uSceneDepth in SHAFT_FS!

      gl.useProgram(this.progShaft);
      const us = this.uShaft;
      gl.uniformMatrix4fv(us.uViewProj, false, this.matViewProj);
      gl.uniformMatrix4fv(us.uInvViewProj, false, this.matInvViewProj);
      gl.uniform3f(us.uCamPos, state.camX, state.camY, state.camZ);
      gl.uniform2f(us.uResolution, f.w, f.h);
      gl.uniform1f(us.uTime, state.time);
      gl.uniform1f(us.uLucidMode, state.lucidMode ? 1.0 : 0.0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, f.sceneDepthTex);
      gl.uniform1i(us.uSceneDepth, 0);

      gl.bindVertexArray(this.shaftMesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.shaftMesh.count);

      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }

    // ------------------------------------------------------------------------
    // PASS 4: Quarter-Res Kawase Bloom + ACES Filmic Post-Process to Screen
    // ------------------------------------------------------------------------
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.emptyVAO);

    if (this.settings.bloom) {
      // Extract bright highlights
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboBloomA);
      gl.viewport(0, 0, f.bw, f.bh);
      gl.useProgram(this.progBloomExtract);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, f.litColorTex);
      gl.uniform1i(this.uBloomExtract.uTex, 0);
      gl.uniform1f(this.uBloomExtract.uHdrEncoding, this.useFloatFBO ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // 2-Iteration Ping-Pong Kawase Blur
      gl.useProgram(this.progBloomBlur);
      gl.uniform1i(this.uBloomBlur.uTex, 0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboBloomB);
      gl.bindTexture(gl.TEXTURE_2D, f.bloomTexA);
      gl.uniform2f(this.uBloomBlur.uTexelOffset, 1.5 / f.bw, 1.5 / f.bh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fboBloomA);
      gl.bindTexture(gl.TEXTURE_2D, f.bloomTexB);
      gl.uniform2f(this.uBloomBlur.uTexelOffset, 2.8 / f.bw, 2.8 / f.bh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Final ACES Filmic Tone Mapping Composite to Default Framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, f.w, f.h);
    gl.useProgram(this.progComposite);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, f.litColorTex);
    gl.uniform1i(this.uComposite.uSceneTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, f.bloomTexA);
    gl.uniform1i(this.uComposite.uBloomTex, 1);

    gl.uniform1f(this.uComposite.uBloomStrength, this.settings.bloom ? 0.36 : 0.0);
    gl.uniform1f(this.uComposite.uExposure, this.settings.exposure);
    gl.uniform1f(this.uComposite.uUnderwaterAmt, state.underwaterAmt || 0.0);
    gl.uniform1f(this.uComposite.uTime, state.time);
    gl.uniform1f(this.uComposite.uHdrEncoding, this.useFloatFBO ? 1.0 : 0.0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}
