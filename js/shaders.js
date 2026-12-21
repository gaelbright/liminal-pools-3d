// ============================================================================
// shaders.js — WebGL2 (GLSL ES 3.00) Photorealistic Poolrooms Shader Suite
// Includes:
//  1. Ceramic Tile PBR + Bevel Normals + Baked Radiosity/AO + Chromatic Caustics
//  2. Planar Water Reflection + Depth Refraction + Beer-Lambert + Live Ripples
//  3. Soft Depth-Faded Volumetric Skylight God-Rays
//  4. HDR Bloom Extraction & Dual-Filter Blur + ACES Filmic Post-Processing
// ============================================================================

export const TILE_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec4 aGI;   // rgb = baked radiosity, a = ambient occlusion
layout(location = 4) in vec2 aMat;  // x = material ID, y = hydraulic circuit ID

uniform mat4 uViewProj;
uniform mat4 uModel;

out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vColor;
out vec4 vGI;
out vec2 vMat;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  vColor = aColor;
  vGI = aGI;
  vMat = aMat;
  gl_Position = uViewProj * wp;
}
`;

export const TILE_FS = `#version 300 es
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vColor;
in vec4 vGI;
in vec2 vMat;

uniform vec3 uCamPos;
uniform float uTime;
uniform vec2 uWaterLevels;   // x: Circuit A Y, y: Circuit B Y
uniform vec2 uWetHighMark;   // x: Circuit A wet trail Y, y: Circuit B wet trail Y
uniform float uClipSign;     // 1.0 when rendering planar reflection above uClipY
uniform float uClipY;
uniform vec3 uFogColor;
uniform float uFogDensity;

uniform int uLightCount;
uniform vec4 uLightPosRadius[16];
uniform vec3 uLightColor[16];

uniform float uFlashlightOn;
uniform vec3 uFlashPos;
uniform vec3 uFlashDir;
uniform float uLucidMode;
uniform float uHdrEncoding;  // 1.0 = float FBO linear, 0.0 = Reinhard packed RGBA8
uniform vec3 uTintColor;

out vec4 fragColor;

// Fast deterministic 2D hash for per-tile ceramic glaze & micro-tilt variation
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Dual-layer animated pool water caustic pattern
float causticLayer(vec2 p, float t) {
  vec2 uv = p * 1.45;
  float a = sin(uv.x * 3.1 + t * 1.35 + cos(uv.y * 2.7 - t * 1.1));
  float b = cos(uv.y * 3.4 - t * 1.25 + sin(uv.x * 2.9 + t * 1.45));
  float c = sin((uv.x + uv.y) * 2.6 - t * 0.95);
  float v = abs(a + b + c * 0.65) * 0.38;
  return pow(clamp(1.0 - v, 0.0, 1.0), 4.5);
}

vec3 evalChromaticCaustics(vec3 wp, float t) {
  vec2 p = wp.xz + wp.y * vec2(0.18, 0.12);
  // Subtle RGB chromatic dispersion at caustic focal ridges
  float r = causticLayer(p + vec2(0.014, 0.006), t) + 0.55 * causticLayer(p * 1.62 + 3.7, -t * 0.82);
  float g = causticLayer(p, t) + 0.55 * causticLayer(p * 1.62 + vec2(3.71, 3.69), -t * 0.82);
  float b = causticLayer(p - vec2(0.014, 0.008), t) + 0.55 * causticLayer(p * 1.62 + 3.72, -t * 0.82);
  return vec3(r, g, b) * vec3(0.92, 1.04, 1.08);
}

vec4 encodeHDR(vec3 c) {
  c = max(c, vec3(0.0));
  if (uHdrEncoding > 0.5) {
    return vec4(c, 1.0);
  }
  return vec4(c / (1.0 + c), 1.0);
}

void main() {
  if (uClipSign > 0.5 && vWorldPos.y < uClipY - 0.015) {
    discard;
  }

  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorldPos);
  float dist = length(uCamPos - vWorldPos);

  int matId = int(vMat.x + 0.5);
  int circuitId = int(vMat.y + 0.5);

  // Emissive material (skylight glass, fluorescent tubes, resonator crystals, portal)
  if (matId == 3) {
    vec3 em = vColor * uTintColor * (1.35 + 0.18 * sin(uTime * 2.2 + vWorldPos.x * 1.5));
    if (uLucidMode > 0.5) {
      em = mix(em, em.bgr * vec3(0.65, 1.15, 1.35), 0.45);
    }
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist * 0.35);
    em = mix(em, uFogColor * 1.35, clamp(fogFactor, 0.0, 0.85));
    fragColor = encodeHDR(em);
    return;
  }

  float waterY = (circuitId == 1) ? uWaterLevels.y : ((circuitId == 0) ? uWaterLevels.x : -99.0);
  float wetMarkY = (circuitId == 1) ? uWetHighMark.y : ((circuitId == 0) ? uWetHighMark.x : -99.0);

  vec3 albedo = vColor * uTintColor;
  float roughness = 0.085;
  float metallic = 0.0;
  float groutAO = 1.0;

  // Triplanar tile projection for ceramic tiles (matId 0 = standard 12.5cm tile, 1 = 6.25cm mosaic)
  if (matId == 0 || matId == 1) {
    float scale = (matId == 1) ? 14.0 : 8.0; // 8 tiles/meter = 12.5 cm tiles
    vec3 an = abs(N);
    vec2 uv;
    vec3 tAxis;
    vec3 bAxis;

    if (an.y >= an.x && an.y >= an.z) {
      uv = vWorldPos.xz * scale;
      tAxis = vec3(1.0, 0.0, 0.0);
      bAxis = vec3(0.0, 0.0, 1.0);
    } else if (an.x >= an.z) {
      uv = vWorldPos.zy * scale;
      tAxis = vec3(0.0, 0.0, 1.0);
      bAxis = vec3(0.0, 1.0, 0.0);
    } else {
      uv = vWorldPos.xy * scale;
      tAxis = vec3(1.0, 0.0, 0.0);
      bAxis = vec3(0.0, 1.0, 0.0);
    }

    vec2 tileId = floor(uv);
    vec2 f = fract(uv);
    vec2 rnd = hash22(tileId);

    // Analytic derivative-filtered grout & bevel so distant tiles never shimmer/moire
    vec2 fw = max(fwidth(uv), vec2(0.001));
    float filterFade = clamp(1.0 - max(fw.x, fw.y) * 2.2, 0.0, 1.0);

    float groutHalf = (matId == 1) ? 0.055 : 0.036;
    vec2 edgeDist = min(f, 1.0 - f);
    float edgeMin = min(edgeDist.x, edgeDist.y);
    float aa = max(max(fw.x, fw.y) * 0.85, 0.006);

    // tileMask: 0 in cement grout groove, 1 on glazed ceramic plateau
    float tileMask = smoothstep(groutHalf - aa, groutHalf + aa + 0.028, edgeMin);
    tileMask = mix(0.91, tileMask, filterFade);

    // 3D rounded ceramic bevel normal near tile borders + slight per-tile hand-laid tilt
    float bevelZone = 0.13;
    vec2 slope = (smoothstep(groutHalf, groutHalf + bevelZone, f) -
                  smoothstep(groutHalf, groutHalf + bevelZone, 1.0 - f));
    // Note: near f=0, first smoothstep ramps 0->1 so slope would push inward; invert sign for outward cushion bevel:
    vec2 cushion = (1.0 - smoothstep(groutHalf, groutHalf + bevelZone, f)) -
                   (1.0 - smoothstep(groutHalf, groutHalf + bevelZone, 1.0 - f));
    vec2 microTilt = (rnd - 0.5) * 0.042;
    vec2 normalOffset = (-cushion * 0.24 + microTilt) * filterFade * tileMask;

    N = normalize(N + tAxis * normalOffset.x + bAxis * normalOffset.y);

    // Subtle per-tile ceramic glaze tint variation & grout coloration
    float glazeVar = 1.0 + (rnd.x - 0.5) * 0.048 + (rnd.y - 0.5) * 0.025;
    vec3 tileCol = albedo * glazeVar;
    vec3 groutCol = albedo * vec3(0.58, 0.62, 0.64) - vec3(0.035);

    albedo = mix(groutCol, tileCol, tileMask);
    roughness = mix(0.78, 0.068 + rnd.y * 0.035, tileMask);
    groutAO = mix(0.70, 1.0, tileMask);
  } else if (matId == 2) {
    // Brushed stainless chrome / brass valves & handrails
    roughness = 0.20;
    metallic = 0.88;
  } else {
    // Matte props (lifebuoy ring, rubber seals)
    roughness = 0.42;
    metallic = 0.0;
  }

  // Capillary wetness band & dynamic drained-water dampness
  float aboveWater = vWorldPos.y - waterY;
  float effectiveWetTop = max(waterY + 0.16, wetMarkY);
  float wetBand = (1.0 - smoothstep(effectiveWetTop - 0.14, effectiveWetTop + 0.06, vWorldPos.y)) *
                  step(-0.02, aboveWater);
  float isSubmerged = 1.0 - smoothstep(-0.02, 0.02, aboveWater);

  if (wetBand > 0.01) {
    albedo *= mix(1.0, 0.87, wetBand);
    roughness = mix(roughness, 0.022, wetBand * 0.88);
  }
  if (isSubmerged > 0.01) {
    roughness = mix(roughness, 0.045, isSubmerged);
  }

  // Base Global Illumination (16-ray baked sky + water turquoise bounce + ambient occlusion)
  float ao = clamp(vGI.a * groutAO, 0.06, 1.0);
  vec3 giIrradiance = vGI.rgb;
  if (uLucidMode > 0.5) {
    giIrradiance = giIrradiance * vec3(0.55, 0.88, 1.25) + vec3(0.03, 0.12, 0.18);
  }

  vec3 diffuseColor = albedo * (1.0 - metallic);
  vec3 F0 = mix(vec3(0.046), albedo, metallic);

  vec3 Lo = diffuseColor * giIrradiance * ao;

  // Underwater & upward-reflected pool water caustics
  if (circuitId < 2) {
    vec3 caust = evalChromaticCaustics(vWorldPos, uTime);
    float skyExposure = clamp(dot(vGI.rgb, vec3(0.333)), 0.08, 1.6);

    if (aboveWater < 0.02) {
      // Crisp chromatic caustics on submerged floors, steps, and lower walls
      float depthFade = exp(max(aboveWater, -4.5) * 0.34);
      float upFacing = clamp(N.y * 0.65 + 0.55, 0.15, 1.0);
      Lo += diffuseColor * caust * (0.68 * skyExposure * depthFade * upFacing);
    } else if (aboveWater < 3.4) {
      // Dreamy upward-bounced turquoise caustics dancing on walls, arches & ceilings
      float hFade = pow(1.0 - aboveWater / 3.4, 1.75);
      float bounceAlign = clamp(-N.y * 0.55 + 0.52, 0.0, 1.0);
      vec3 bounceCaust = caust * vec3(0.42, 0.92, 0.96);
      Lo += diffuseColor * bounceCaust * (0.24 * skyExposure * hFade * bounceAlign * ao);
    }
  }

  // Analytical ceramic glaze environment reflection (Fresnel + soft sky/pool horizon)
  float NdotV = max(dot(N, V), 0.001);
  vec3 R = reflect(-V, N);
  vec3 F = F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);

  vec3 envUp = vGI.rgb * 1.18 + vec3(0.06, 0.08, 0.09);
  vec3 envDown = mix(vGI.rgb * 0.55, vec3(0.09, 0.36, 0.40) * (0.35 + dot(vGI.rgb, vec3(0.33))), 0.65);
  vec3 envSample = mix(envDown, envUp, smoothstep(-0.35, 0.55, R.y));
  Lo += envSample * F * ao * (1.0 - roughness * 0.65);

  // Dynamic Point Lights (underwater cove lamps, amber sconces, glowing resonators)
  float alpha = max(roughness * roughness, 0.003);
  float alpha2 = alpha * alpha;

  for (int i = 0; i < 16; i++) {
    if (i >= uLightCount) break;
    vec3 lVec = uLightPosRadius[i].xyz - vWorldPos;
    float radius = uLightPosRadius[i].w;
    float d2 = dot(lVec, lVec);
    if (d2 > radius * radius) continue;

    float d = sqrt(d2);
    vec3 L = lVec / max(d, 0.001);
    float NdotL = max(dot(N, L), 0.0);
    if (NdotL <= 0.0) continue;

    float win = clamp(1.0 - (d2 / (radius * radius)), 0.0, 1.0);
    float atten = (win * win) / (1.0 + d2 * 0.42);

    vec3 H = normalize(V + L);
    float NdotH = max(dot(N, H), 0.0);
    float denom = (NdotH * NdotH * (alpha2 - 1.0) + 1.0);
    float D = min(alpha2 / (3.14159 * denom * denom + 1e-5), 45.0);

    vec3 radiance = uLightColor[i] * atten;
    Lo += (diffuseColor / 3.14159 + F * D * 0.25) * radiance * NdotL;
  }

  // Player Waterproof Flashlight (smooth dual-cone spotlight + wet tile glints)
  if (uFlashlightOn > 0.5) {
    vec3 flVec = uFlashPos - vWorldPos;
    float fd = length(flVec);
    if (fd < 24.0) {
      vec3 L = flVec / max(fd, 0.001);
      float spotCos = dot(-L, normalize(uFlashDir));
      float cone = smoothstep(0.74, 0.945, spotCos);
      // Add subtle wide spill halo of a real glass-lens flashlight
      float spill = smoothstep(0.48, 0.80, spotCos) * 0.14;
      float spot = cone + spill;
      float NdotL = max(dot(N, L), 0.0);
      if (spot > 0.001 && NdotL > 0.0) {
        float atten = (1.0 - smoothstep(14.0, 24.0, fd)) / (1.0 + fd * fd * 0.075);
        vec3 H = normalize(V + L);
        float NdotH = max(dot(N, H), 0.0);
        float denom = (NdotH * NdotH * (alpha2 - 1.0) + 1.0);
        float D = min(alpha2 / (3.14159 * denom * denom + 1e-5), 60.0);
        vec3 beamCol = vec3(1.05, 0.99, 0.90) * 3.1;
        Lo += (diffuseColor / 3.14159 + F * D * 0.28) * beamCol * (spot * atten * NdotL);
      }
    }
  }

  // If rendered underwater during planar/opaque pass, apply subtle depth pre-tint only during reflection
  // (Main underwater Beer-Lambert absorption is computed physically in WATER_FS using exact ray path!)
  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  Lo = mix(Lo, uFogColor, clamp(fogFactor, 0.0, 0.96));

  fragColor = encodeHDR(Lo);
}
`;

// ============================================================================
// 2. REALISTIC WATER SURFACE SHADER (Planar Reflection + Depth Refraction + Ripples)
// ============================================================================
export const WATER_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in float aCircuit; // 0.0 = Circuit A, 1.0 = Circuit B

uniform mat4 uViewProj;
uniform float uTime;
uniform vec2 uWaterLevels;
uniform vec4 uRipples[10]; // x, z, birthTime, amplitude

out vec3 vWorldPos;
out vec4 vClipPos;
out float vCircuit;

void main() {
  float baseLevel = (aCircuit > 0.5) ? uWaterLevels.y : uWaterLevels.x;
  vec3 wp = vec3(aPos.x, baseLevel, aPos.z);

  // Subtle physical vertical wave swell + ripple displacement
  float swell = sin(wp.x * 1.3 + uTime * 1.4) * cos(wp.z * 1.1 - uTime * 1.15) * 0.007;
  for (int i = 0; i < 10; i++) {
    float amp = uRipples[i].w;
    if (amp <= 0.0001) continue;
    float age = uTime - uRipples[i].z;
    if (age < 0.0 || age > 4.2) continue;
    float r = length(wp.xz - uRipples[i].xy);
    float front = age * 2.15;
    float env = exp(-abs(r - front) * 3.4) * exp(-age * 0.95) / (1.0 + r * 0.45);
    swell += sin((r - front) * 18.0) * amp * env * 0.025;
  }

  wp.y += swell;
  vWorldPos = wp;
  vCircuit = aCircuit;
  vClipPos = uViewProj * vec4(wp, 1.0);
  gl_Position = vClipPos;
}
`;

export const WATER_FS = `#version 300 es
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec4 vClipPos;
in float vCircuit;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
uniform sampler2D uReflectColor;

uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec2 uResolution;
uniform float uTime;
uniform vec4 uRipples[10];
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uReflectionEnabled;
uniform float uFlashlightOn;
uniform vec3 uFlashPos;
uniform vec3 uFlashDir;
uniform float uLucidMode;
uniform float uHdrEncoding;

out vec4 fragColor;

vec3 decodeHDR(vec3 c) {
  if (uHdrEncoding > 0.5) return c;
  return c / max(vec3(1.0) - min(c, vec3(0.992)), vec3(0.008));
}

vec4 encodeHDR(vec3 c) {
  c = max(c, vec3(0.0));
  if (uHdrEncoding > 0.5) return vec4(c, 1.0);
  return vec4(c / (1.0 + c), 1.0);
}

// Reconstruct world-space position from screen UV & non-linear depth [0..1]
vec3 reconstructWorldPos(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 wp = uInvViewProj * ndc;
  return wp.xyz / max(wp.w, 1e-6);
}

// Multi-octave pool surface capillary wave normal + dynamic expanding footstep/sonar ripples
vec3 computeWaterNormal(vec2 p, float t) {
  vec2 grad = vec2(0.0);

  // 4 crossed pool capillary wave octaves
  float p1 = dot(p, vec2(1.7, 1.1)) + t * 1.45;
  grad += vec2(1.7, 1.1) * cos(p1) * 0.014;

  float p2 = dot(p, vec2(-1.3, 2.1)) - t * 1.28;
  grad += vec2(-1.3, 2.1) * cos(p2) * 0.011;

  float p3 = dot(p, vec2(3.4, -2.6)) + t * 2.15;
  grad += vec2(3.4, -2.6) * cos(p3) * 0.0055;

  float p4 = dot(p, vec2(-4.7, -3.3)) - t * 2.65;
  grad += vec2(-4.7, -3.3) * cos(p4) * 0.0032;

  // Interactive physical ring ripples (footsteps, water drips, sonar echo pulse)
  for (int i = 0; i < 10; i++) {
    float amp = uRipples[i].w;
    if (amp <= 0.0001) continue;
    float age = t - uRipples[i].z;
    if (age < 0.0 || age > 4.5) continue;
    vec2 diff = p - uRipples[i].xy;
    float r = length(diff);
    if (r < 0.001) continue;
    float front = age * 2.15;
    float distToFront = r - front;
    if (abs(distToFront) > 1.35) continue;

    float env = exp(-abs(distToFront) * 3.1) * exp(-age * 0.85) / (1.0 + r * 0.35);
    float dWave = cos(distToFront * 18.0) * 18.0 * amp * env * 0.011;
    grad += (diff / r) * dWave;
  }

  return normalize(vec3(-grad.x, 1.0, -grad.y));
}

void main() {
  vec2 screenUV = gl_FragCoord.xy / uResolution;
  float rawDepth = texture(uSceneDepth, screenUV).r;
  vec3 underPos = reconstructWorldPos(screenUV, rawDepth);

  vec3 viewVec = uCamPos - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = viewVec / max(camDist, 0.001);

  bool camAbove = uCamPos.y >= vWorldPos.y;
  vec3 N = computeWaterNormal(vWorldPos.xz, uTime);
  if (!camAbove) {
    N = -N;
  }

  // Optical ray path through water & vertical water column depth
  float rayWaterLen = length(underPos - vWorldPos);
  float vertDepth = camAbove ? max(0.0, vWorldPos.y - underPos.y) : camDist;
  float opticalPath = camAbove ? min(rayWaterLen, 9.0) : min(camDist + rayWaterLen, 10.0);

  // Artifact-free screen-space refraction (rejects samples that hit dry pillars above water)
  float refractScale = clamp(opticalPath * 0.065, 0.004, 0.055);
  vec2 refractOffset = N.xz * refractScale;
  vec2 refractUV = clamp(screenUV + refractOffset, vec2(0.002), vec2(0.998));

  float refrDepthSample = texture(uSceneDepth, refractUV).r;
  vec3 refrWorldPos = reconstructWorldPos(refractUV, refrDepthSample);
  if (camAbove && refrWorldPos.y > vWorldPos.y + 0.03) {
    refractUV = screenUV;
  } else {
    opticalPath = camAbove ? min(length(refrWorldPos - vWorldPos), 9.0) : opticalPath;
    vertDepth = camAbove ? max(0.0, vWorldPos.y - refrWorldPos.y) : vertDepth;
  }

  vec3 sceneSample = decodeHDR(texture(uSceneColor, refractUV).rgb);

  // Beer-Lambert physical spectral absorption of chlorinated clear pool water
  // Red absorbs quickly (~0.68 m^-1), green & cyan transmit deeply (~0.11 m^-1)
  vec3 sigma = (uLucidMode > 0.5)
    ? vec3(0.76, 0.15, 0.068)
    : vec3(0.68, 0.122, 0.088);
  vec3 transmittance = exp(-sigma * opticalPath);

  // Subtle turquoise multiple-scattering luminescence in deep water
  vec3 scatterBase = (uLucidMode > 0.5)
    ? vec3(0.05, 0.34, 0.52)
    : vec3(0.05, 0.38, 0.43);
  float localLum = clamp(dot(sceneSample, vec3(0.333)), 0.10, 1.4);
  vec3 inScatter = scatterBase * (1.0 - transmittance) * (0.38 + 0.45 * localLum);

  vec3 refractedColor = sceneSample * transmittance + inScatter;

  // Planar Reflection sampling (mirrored camera FBO: ndc_refl.y == -ndc_main.y on water plane)
  vec3 reflectedColor;
  if (uReflectionEnabled > 0.5 && camAbove) {
    vec2 ndc = vClipPos.xy / max(vClipPos.w, 1e-5);
    vec2 reflUV = vec2(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5) + N.xz * 0.042;
    reflUV = clamp(reflUV, vec2(0.003), vec2(0.997));
    reflectedColor = decodeHDR(texture(uReflectColor, reflUV).rgb);
  } else {
    // Graceful analytical sky/ceiling fallback when looking from below or low preset
    reflectedColor = mix(vec3(0.10, 0.34, 0.38), vec3(0.75, 0.86, 0.88), clamp(N.y, 0.0, 1.0));
  }

  // Physical Water Schlick Fresnel (F0 = 0.021 for air-water IOR 1.333)
  float NdotV = max(dot(N, V), 0.0);
  float fresnel = 0.021 + 0.979 * pow(1.0 - NdotV, 5.0);
  if (!camAbove) {
    // Snell's window total internal reflection when viewing water surface from underneath
    fresnel = clamp(0.08 + 1.25 * pow(1.0 - NdotV, 3.2), 0.0, 0.96);
  }

  vec3 waterCol = mix(refractedColor, reflectedColor, clamp(fresnel, 0.0, 0.96));

  // Crisp overhead skylight & flashlight specular glints on capillary ripples
  vec3 skyDir = normalize(vec3(0.18, 0.96, 0.14));
  vec3 Hsky = normalize(V + skyDir);
  float specSky = pow(max(dot(N, Hsky), 0.0), 260.0) * 1.35;
  waterCol += vec3(1.0, 0.98, 0.93) * specSky * localLum;

  if (uFlashlightOn > 0.5) {
    vec3 flVec = uFlashPos - vWorldPos;
    float fd = length(flVec);
    if (fd < 24.0) {
      vec3 L = flVec / max(fd, 0.001);
      float cone = smoothstep(0.72, 0.94, dot(-L, normalize(uFlashDir)));
      vec3 H = normalize(V + L);
      float specFl = pow(max(dot(N, H), 0.0), 190.0) * cone / (1.0 + fd * fd * 0.06);
      waterCol += vec3(1.1, 1.04, 0.94) * specFl * 3.4;
    }
  }

  // Subtle surface tension meniscus line right where water meets tiled ledges/pillars
  float meniscus = (1.0 - smoothstep(0.0, 0.032, vertDepth)) * 0.16;
  waterCol += vec3(0.78, 0.94, 0.96) * meniscus * localLum;

  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
  waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 0.96));

  fragColor = encodeHDR(waterCol);
}
`;

// ============================================================================
// 3. SOFT DEPTH-FADED VOLUMETRIC SKYLIGHT GOD-RAYS SHADER
// ============================================================================
export const SHAFT_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColorAlpha; // rgb = beam tint, a = normalized vertical 0(top)..1(bottom)

uniform mat4 uViewProj;

out vec3 vWorldPos;
out vec3 vNormal;
out vec4 vColorAlpha;

void main() {
  vWorldPos = aPos;
  vNormal = aNormal;
  vColorAlpha = aColorAlpha;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

export const SHAFT_FS = `#version 300 es
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vNormal;
in vec4 vColorAlpha;

uniform sampler2D uSceneDepth;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec2 uResolution;
uniform float uTime;
uniform float uLucidMode;

out vec4 fragColor;

vec3 reconstructWorldPos(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 wp = uInvViewProj * ndc;
  return wp.xyz / max(wp.w, 1e-6);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  float sceneD = texture(uSceneDepth, uv).r;
  vec3 opaquePos = reconstructWorldPos(uv, sceneD);

  float dOpaque = length(opaquePos - uCamPos);
  float dBeam = length(vWorldPos - uCamPos);

  // Soft depth intersection fade against walls, pillars, and floor
  float depthFade = smoothstep(0.0, 1.15, dOpaque - dBeam);
  if (depthFade <= 0.001) discard;

  // Soft camera proximity fade so walking through a sunbeam never shows polygon planes
  float camProxFade = smoothstep(0.45, 2.1, dBeam);

  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 N = normalize(vNormal);
  float edgeFade = pow(abs(dot(N, V)), 1.65);

  // Vertical attenuation + subtle drifting humid steam motes
  float vFade = (1.0 - vColorAlpha.a) * smoothstep(0.0, 0.14, vColorAlpha.a);
  float steam = 0.86 + 0.14 * sin(vWorldPos.y * 2.2 - uTime * 0.55 + sin(vWorldPos.x * 1.4 + uTime * 0.35));

  vec3 col = vColorAlpha.rgb;
  if (uLucidMode > 0.5) {
    col = mix(col, vec3(0.38, 0.86, 1.0), 0.55);
  }

  float intensity = edgeFade * vFade * depthFade * camProxFade * steam * 0.135;
  fragColor = vec4(col * intensity, 1.0);
}
`;

// ============================================================================
// 4. FULLSCREEN QUAD + HDR BLOOM + ACES FILMIC POST-PROCESSING
// ============================================================================
export const POST_VS = `#version 300 es
precision highp float;
precision highp int;

out vec2 vUV;

void main() {
  // Fullscreen triangle (zero VBO required)
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUV = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const BLOOM_EXTRACT_FS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUV;
uniform sampler2D uTex;
uniform float uHdrEncoding;

out vec4 fragColor;

vec3 decodeHDR(vec3 c) {
  if (uHdrEncoding > 0.5) return c;
  return c / max(vec3(1.0) - min(c, vec3(0.992)), vec3(0.008));
}

void main() {
  vec3 c = decodeHDR(texture(uTex, vUV).rgb);
  float lum = max(c.r, max(c.g, c.b));
  float knee = smoothstep(0.78, 1.65, lum);
  vec3 bright = c * knee * 0.65;
  fragColor = vec4(min(bright, vec3(6.0)), 1.0);
}
`;

export const BLOOM_BLUR_FS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUV;
uniform sampler2D uTex;
uniform vec2 uTexelOffset;

out vec4 fragColor;

void main() {
  // 5-tap Kawase / tent blur filter (very fast on mobile tile GPUs)
  vec3 sum = texture(uTex, vUV).rgb * 0.28;
  sum += texture(uTex, vUV + vec2( uTexelOffset.x,  uTexelOffset.y)).rgb * 0.18;
  sum += texture(uTex, vUV + vec2(-uTexelOffset.x,  uTexelOffset.y)).rgb * 0.18;
  sum += texture(uTex, vUV + vec2( uTexelOffset.x, -uTexelOffset.y)).rgb * 0.18;
  sum += texture(uTex, vUV + vec2(-uTexelOffset.x, -uTexelOffset.y)).rgb * 0.18;
  fragColor = vec4(sum, 1.0);
}
`;

export const COMPOSITE_FS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUV;
uniform sampler2D uSceneTex;
uniform sampler2D uBloomTex;
uniform float uBloomStrength;
uniform float uExposure;
uniform float uUnderwaterAmt;
uniform float uTime;
uniform float uHdrEncoding;

out vec4 fragColor;

vec3 decodeHDR(vec3 c) {
  if (uHdrEncoding > 0.5) return c;
  return c / max(vec3(1.0) - min(c, vec3(0.992)), vec3(0.008));
}

// Narkowicz ACES Filmic Tone Mapping Curve
vec3 acesFilmic(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 uv = vUV;

  // Gentle underwater refractive wave distortion if camera dips beneath water line
  if (uUnderwaterAmt > 0.01) {
    uv.x += sin(uv.y * 14.0 + uTime * 2.4) * 0.0045 * uUnderwaterAmt;
    uv.y += cos(uv.x * 12.0 - uTime * 2.0) * 0.0045 * uUnderwaterAmt;
    uv = clamp(uv, vec2(0.002), vec2(0.998));
  }

  vec3 hdr = decodeHDR(texture(uSceneTex, uv).rgb);
  vec3 bloom = texture(uBloomTex, uv).rgb;

  hdr += bloom * uBloomStrength;

  if (uUnderwaterAmt > 0.01) {
    hdr *= mix(vec3(1.0), vec3(0.52, 0.92, 0.98), uUnderwaterAmt * 0.75);
  }

  vec3 mapped = acesFilmic(hdr * uExposure);

  // Subtle natural optical vignette
  vec2 centered = vUV - 0.5;
  float vig = 1.0 - dot(centered, centered) * 0.34;
  mapped *= clamp(vig, 0.72, 1.0);

  // sRGB gamma encode + sub-LSB dither to prevent gradient banding on mobile OLED screens
  vec3 srgb = pow(mapped, vec3(1.0 / 2.2));
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;

  fragColor = vec4(clamp(srgb + dither, 0.0, 1.0), 1.0);
}
`;
