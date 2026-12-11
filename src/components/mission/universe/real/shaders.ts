/**
 * GLSL for the realistic view. Kept small and bounded: no loops with data-dependent counts, at most one noise function, and the
 * expensive parts (cloud shadow, nebula octaves, rim haze) are switched by uniforms or defines from the rendering profile.
 * Every ShaderMaterial includes three's tone-mapping and colour-space chunks, so ACES and sRGB output are applied when it
 * draws straight to the screen, and are left to the output pass when a post-processing chain is used.
 */

const NOISE = /* glsl */ `
float hash31(vec3 p){ p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;

export const PLANET_VERT = /* glsl */ `
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vPosW = w.xyz;
  vNW = normalize(mat3(modelMatrix) * normal);
  vec3 upW = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
  vec3 e = cross(upW, vNW);
  vE = length(e) < 1e-4 ? vec3(1.0, 0.0, 0.0) : normalize(e);
  vN = cross(vNW, vE);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

/** Shared by the planet surface (cloud shadows) and the cloud shell: one density field, so shadows sit under the clouds. */
const CLOUD_FIELD = /* glsl */ `
${NOISE}
float fbm3(vec3 p, int oct){ float a = 0.5, s = 0.0; for (int i = 0; i < 7; i++) { if (i >= oct) break; s += a * vnoise(p); p = p * 2.07 + vec3(5.3, 1.7, 9.1); a *= 0.5; } return s; }
float ridged3(vec3 p, int oct){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { if (i >= oct) break; float n = 1.0 - abs(vnoise(p) * 2.0 - 1.0); s += a * n * n; p = p * 2.13 + vec3(2.9, 7.7, 4.3); a *= 0.5; } return s; }
// Weather: domain-warped large formations (fronts and storm decks), a latitude-banded flow, fine broken edges and thin wisps.
float cloudDensity(vec3 d, float angle, int oct){
  float c = cos(angle), s = sin(angle);
  vec3 p = vec3(c * d.x - s * d.z, d.y, s * d.x + c * d.z);
  vec3 q = p * 2.6;
  vec3 w = vec3(vnoise(q * 0.9 + 1.7), vnoise(q * 0.9 + 8.3), vnoise(q * 0.9 + 4.1)) - 0.5;
  q += w * 1.25;
  float band = 0.5 + 0.5 * sin((p.y + w.x * 0.3) * 9.0 + w.z * 2.5);
  float base = fbm3(q * vec3(1.0, 1.5, 1.0), oct) * 0.82 + band * 0.18;
  float body = smoothstep(CLOUD_LO, CLOUD_HI, base);
  float broken = fbm3(q * 6.5 + 11.0, oct - 2);
  float edge = smoothstep(0.34, 0.60, broken + body * 0.5);
  float wisp = ridged3(q * vec3(3.0, 8.0, 3.0) + 4.0, 2) * smoothstep(0.36, 0.60, base) * (1.0 - body);
  return clamp(body * edge + wisp * 0.35, 0.0, 1.0);
}
`;

export const PLANET_FRAG = /* glsl */ `
${CLOUD_FIELD}
uniform sampler2D uAlbedo; uniform sampler2D uNormal; uniform sampler2D uOrm; uniform sampler2D uLights;
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uAtmo; uniform vec3 uAtmoTerm; uniform vec3 uCenter; uniform vec3 uBetaR;
uniform float uCityGlow; uniform float uCloudAngle; uniform float uCloudShadow; uniform float uCloudOn; uniform float uHaze; uniform float uEmissiveOnly; uniform float uNormalStrength; uniform float uDetail; uniform float uOcean;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  vec3 Ng = normalize(vNW);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(cameraPosition - vPosW);
  float dGeo = dot(Ng, L);
  vec3 dir = normalize(vPosW - uCenter);
  // City lights: night side only, and hidden under cloud.
  float night = smoothstep(0.02, -0.14, dGeo);
  float cover = (uCloudOn > 0.5 && night > 0.01) ? cloudDensity(dir, uCloudAngle, 3) : 0.0;
  vec3 lights = texture2D(uLights, vUv).rgb * night * uCityGlow * (1.0 - 0.85 * cover) * 2.6;
  if (uEmissiveOnly > 0.5) { gl_FragColor = vec4(lights, 1.0); return; }
  vec3 base = texture2D(uAlbedo, vUv).rgb;
  vec3 nts = texture2D(uNormal, vUv).xyz * 2.0 - 1.0;
  nts.xy *= uNormalStrength;
  vec3 Nm = normalize(vE * nts.x + vN * nts.y + Ng * nts.z);
  float rough = texture2D(uOrm, vUv).g;
  float water = uOcean * (1.0 - smoothstep(0.18, 0.32, rough));
  // Multi-scale terrain: procedural noise on top of the baked maps (albedo breakup and a small normal perturbation), only when close.
  #ifdef TERRAIN_DETAIL
  if (water < 0.5) {
    vec3 pd = dir * 90.0;
    float n1 = vnoise(pd), n2 = vnoise(pd * 3.7 + 5.0), n3 = vnoise(pd * 11.0 + 9.0);
    base *= 1.0 + ((n1 - 0.5) * 0.30 + (n2 - 0.5) * 0.22 + (n3 - 0.5) * 0.14) * uDetail;
    vec3 g = vec3(vnoise(pd * 3.7 + 5.0 + vec3(0.08, 0, 0)) - n2, vnoise(pd * 3.7 + 5.0 + vec3(0, 0.08, 0)) - n2, vnoise(pd * 3.7 + 5.0 + vec3(0, 0, 0.08)) - n2);
    Nm = normalize(Nm - (g - Ng * dot(g, Ng)) * 0.9 * uDetail);
  }
  #endif
  // A physically informed terminator: the sun is reddened by the length of atmosphere it crosses, and the edge of the day is soft.
  float mu = max(dGeo, 0.0);
  vec3 trans = exp(-uBetaR * 0.9 / (mu + 0.10));
  vec3 sunC = uSunColor * mix(vec3(1.0), trans * 1.6, 0.85);
  float term = smoothstep(-0.07, 0.10, dGeo);
  float diff = max(dot(Nm, L), 0.0) * term;
  float cs = 0.0;
  if (uCloudShadow > 0.5 && dGeo > -0.1) {
    // Project the surface point towards the sun onto the cloud deck, and sample the same density field there.
    vec3 pc = normalize(dir + L * 0.045 / max(dGeo, 0.25));
    cs = uCloudOn * cloudDensity(pc, uCloudAngle, 4) * 0.7;
  }
  vec3 ambient = vec3(0.006, 0.008, 0.016) + uAtmo * 0.012 * smoothstep(-0.3, 0.4, dGeo);
  vec3 col = base * (sunC * diff * (1.0 - cs) + ambient);
  vec3 H = normalize(L + V);
  float nv = clamp(dot(Ng, V), 0.0, 1.0);
  if (water > 0.01) {
    // Ocean: Fresnel reflection of the sky and a tight sun glint, darker deep colour underneath.
    float F = 0.02 + 0.98 * pow(1.0 - clamp(dot(Nm, V), 0.0, 1.0), 5.0);
    vec3 sky = uAtmo * 0.55 * smoothstep(-0.2, 0.6, dGeo);
    float glint = pow(max(dot(Nm, H), 0.0), 420.0) * 7.0 + pow(max(dot(Nm, H), 0.0), 60.0) * 0.35;
    col = mix(col, base * 0.35 * (sunC * diff + ambient) + sky * F, water) + sunC * glint * term * (1.0 - cs) * water * (0.3 + F);
  } else {
    float shin = mix(10.0, 200.0, 1.0 - rough);
    col += sunC * pow(max(dot(Nm, H), 0.0), shin) * (1.0 - rough) * (1.0 - rough) * 0.5 * term * (1.0 - cs);
  }
  // Thin limb haze on the surface itself; the real atmosphere is the separate shell.
  float rim = pow(1.0 - nv, 4.0);
  col += mix(uAtmoTerm, uAtmo, smoothstep(0.0, 0.5, dGeo)) * rim * smoothstep(-0.1, 0.4, dGeo) * uHaze * 0.35;
  col += lights;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const CLOUD_FRAG = /* glsl */ `
${CLOUD_FIELD}
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uAtmoTerm; uniform vec3 uCenter; uniform vec3 uBetaR; uniform float uCloudAngle; uniform float uOpacity; uniform float uEmissiveOnly;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  if (uEmissiveOnly > 0.5) discard;
  vec3 dir = normalize(vPosW - uCenter);
  vec3 L = normalize(uSunDir);
  float dens = cloudDensity(dir, uCloudAngle, CLOUD_OCT);
  if (dens < 0.012) discard;
  // Self-shadowing: density a little way towards the sun darkens the cloud, so formations have a lit side and a shaded side.
  float toSun = cloudDensity(normalize(dir + L * 0.03), uCloudAngle, CLOUD_OCT - 2);
  float d = dot(dir, L);
  float lit = smoothstep(-0.10, 0.30, d);
  vec3 sunC = uSunColor * mix(vec3(1.0), exp(-uBetaR * 0.9 / (max(d, 0.0) + 0.10)) * 1.6, 0.85);
  float shade = exp(-toSun * 2.2) * 0.8 + 0.2;
  vec3 col = sunC * lit * shade * vec3(0.98, 0.97, 0.95);
  col += uAtmoTerm * exp(-pow(d * 5.0, 2.0)) * 0.25 * dens;
  col += vec3(0.004, 0.006, 0.012);
  gl_FragColor = vec4(col, clamp(dens * uOpacity, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The atmosphere: a separate shell. Single scattering along the view ray, with Rayleigh and Mie phase functions and optical depth. */
export const ATMO_FRAG = /* glsl */ `
uniform vec3 uSunDir; uniform vec3 uCenter; uniform vec3 uBetaR; uniform vec3 uBetaM; uniform vec3 uSunColor;
uniform float uRadius; uniform float uAtmoHeight; uniform float uIntensity; uniform float uEmissiveOnly;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
vec2 sph(vec3 ro, vec3 rd, float r){ float b = dot(ro, rd); float c = dot(ro, ro) - r * r; float h = b * b - c; if (h < 0.0) return vec2(-1.0); h = sqrt(h); return vec2(-b - h, -b + h); }
void main(){
  if (uEmissiveOnly > 0.5) discard;
  vec3 ro = (cameraPosition - uCenter) / uRadius;
  vec3 rd = normalize(vPosW - cameraPosition);
  float Ra = 1.0 + uAtmoHeight;
  vec2 ta = sph(ro, rd, Ra);
  if (ta.y < 0.0) discard;
  float t0 = max(ta.x, 0.0), t1 = ta.y;
  vec2 tp = sph(ro, rd, 1.0);
  if (tp.x > 0.0) t1 = min(t1, tp.x);
  if (t1 <= t0) discard;
  vec3 L = normalize(uSunDir);
  float cosT = dot(rd, L);
  float phR = 0.0596831 * (1.0 + cosT * cosT);
  float g = 0.76; float phM = 0.0795775 * (1.0 - g * g) * (1.0 + cosT * cosT) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * cosT, 1.5));
  float H = uAtmoHeight * 0.35; // scale height
  const int N = 8;
  float dt = (t1 - t0) / float(N);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0); float odR = 0.0, odM = 0.0;
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (t0 + dt * (float(i) + 0.5));
    float h = max(length(p) - 1.0, 0.0);
    float dR = exp(-h / H) * dt, dM = exp(-h / (H * 0.35)) * dt;
    odR += dR; odM += dM;
    // Optical depth towards the sun from this sample: a short march-free estimate, thicker the lower the sun is at p.
    float mu = dot(normalize(p), L);
    vec2 ts = sph(p, L, Ra);
    float shadow = sph(p, L, 1.0).x > 0.0 ? 0.0 : 1.0;
    float lenS = max(ts.y, 0.0);
    vec3 tau = (uBetaR * exp(-h / H) + uBetaM * exp(-h / (H * 0.35))) * lenS * 0.5;
    vec3 att = exp(-(uBetaR * odR + vec3(uBetaM.x) * odM) - tau);
    sumR += dR * att * shadow; sumM += dM * att * shadow;
  }
  vec3 col = uSunColor * (sumR * uBetaR * phR + sumM * uBetaM.x * phM) * uIntensity;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const NEBULA_VERT = /* glsl */ `
varying vec3 vDir;
void main(){ vDir = normalize(position); gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position.z = gl_Position.w; }`;

export const NEBULA_FRAG = /* glsl */ `
${NOISE}
uniform vec3 uColA; uniform vec3 uColB; uniform float uEmissiveOnly;
varying vec3 vDir;
float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < NEB_OCT; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(7.1, 3.3, 1.7); a *= 0.5; } return s; }
void main(){
  if (uEmissiveOnly > 0.5) discard;
  vec3 d = normalize(vDir);
  float band = exp(-pow(dot(d, normalize(vec3(0.25, 0.9, 0.35))) * 3.2, 2.0));
  float n = fbm(d * 2.4 + 3.0);
  float m = smoothstep(0.38, 0.8, n) * (0.25 + 0.75 * band);
  float n2 = fbm(d * 4.1 - 5.0);
  vec3 col = mix(uColA, uColB, n2) * m * 0.16 + uColB * 0.004;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const EXHAUST_VERT = /* glsl */ `varying float vT; varying vec3 vP; void main(){ vT = clamp(-position.z, 0.0, 1.0); vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
export const EXHAUST_FRAG = /* glsl */ `
uniform float uThrust; uniform float uTime; varying float vT; varying vec3 vP;
void main(){
  float fade = pow(1.0 - vT, 2.2);
  float flick = 0.88 + 0.12 * sin(uTime * 53.0 + vP.z * 9.0);
  vec3 core = mix(vec3(0.55, 0.75, 1.0), vec3(1.0, 0.97, 0.9), fade);
  gl_FragColor = vec4(core * fade * flick * uThrust * 2.2, 1.0);
}`;

export const BLOOM_MIX_FRAG = /* glsl */ `
uniform sampler2D baseTexture; uniform sampler2D bloomTexture; varying vec2 vUv;
void main(){ gl_FragColor = texture2D(baseTexture, vUv) + vec4(texture2D(bloomTexture, vUv).rgb, 0.0); }`;
export const BLOOM_MIX_VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
