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

export const PLANET_FRAG = /* glsl */ `
uniform sampler2D uAlbedo; uniform sampler2D uNormal; uniform sampler2D uOrm; uniform sampler2D uLights; uniform sampler2D uClouds;
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uAtmo; uniform vec3 uAtmoTerm;
uniform float uCityGlow; uniform float uCloudShift; uniform float uCloudShadow; uniform float uCloudOn; uniform float uHaze; uniform float uEmissiveOnly; uniform float uNormalStrength;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  vec3 Ng = normalize(vNW);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(cameraPosition - vPosW);
  float dGeo = dot(Ng, L);
  float night = smoothstep(0.08, -0.18, dGeo);
  float cover = uCloudOn * texture2D(uClouds, vUv + vec2(uCloudShift, 0.0)).a;
  vec3 lights = texture2D(uLights, vUv).rgb * night * uCityGlow * (1.0 - 0.7 * cover) * 2.6;
  if (uEmissiveOnly > 0.5) { gl_FragColor = vec4(lights, 1.0); return; }
  vec3 base = texture2D(uAlbedo, vUv).rgb;
  vec3 nts = texture2D(uNormal, vUv).xyz * 2.0 - 1.0;
  nts.xy *= uNormalStrength;
  vec3 Nm = normalize(vE * nts.x + vN * nts.y + Ng * nts.z);
  float rough = texture2D(uOrm, vUv).g;
  float term = smoothstep(-0.06, 0.14, dGeo);
  float diff = max(dot(Nm, L), 0.0) * term;
  // Cheap cloud shadow: the cloud layer sampled again, shifted along the sun direction as if the clouds sit above the ground.
  float cs = 0.0;
  if (uCloudShadow > 0.5) {
    vec2 sh = vec2(dot(L, vE) * 0.010, -dot(L, vN) * 0.020);
    cs = uCloudOn * texture2D(uClouds, vUv + vec2(uCloudShift, 0.0) - sh).a * 0.55;
  }
  vec3 col = base * (uSunColor * diff * (1.0 - cs) + vec3(0.012, 0.015, 0.025));
  vec3 H = normalize(L + V);
  float shin = mix(10.0, 260.0, 1.0 - rough);
  col += uSunColor * pow(max(dot(Nm, H), 0.0), shin) * (1.0 - rough) * (1.0 - rough) * 1.1 * term * (1.0 - cs);
  // Rim haze: the planet's own limb brightens towards the sun, blue-white by day and warm at the terminator.
  float nv = clamp(dot(Ng, V), 0.0, 1.0);
  float rim = pow(1.0 - nv, 3.0);
  vec3 atm = mix(uAtmoTerm, uAtmo, smoothstep(0.0, 0.5, dGeo));
  col += atm * rim * smoothstep(-0.2, 0.5, dGeo) * uHaze * 0.8;
  col += lights;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const CLOUD_FRAG = /* glsl */ `
uniform sampler2D uClouds; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uAtmoTerm; uniform float uCloudShift; uniform float uOpacity; uniform float uEmissiveOnly;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  if (uEmissiveOnly > 0.5) discard;
  float a = texture2D(uClouds, vUv + vec2(uCloudShift, 0.0)).a * uOpacity;
  float d = dot(normalize(vNW), normalize(uSunDir));
  float lit = smoothstep(-0.12, 0.35, d);
  vec3 col = uSunColor * (0.02 + 0.98 * lit) * vec3(0.96, 0.96, 0.97);
  col += uAtmoTerm * exp(-pow(d * 5.0, 2.0)) * 0.35;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const ATMO_FRAG = /* glsl */ `
uniform vec3 uSunDir; uniform vec3 uAtmo; uniform vec3 uAtmoTerm; uniform float uIntensity; uniform float uEmissiveOnly;
varying vec2 vUv; varying vec3 vNW; varying vec3 vPosW; varying vec3 vE; varying vec3 vN;
void main(){
  if (uEmissiveOnly > 0.5) discard;
  vec3 N = normalize(vNW); vec3 V = normalize(cameraPosition - vPosW); vec3 L = normalize(uSunDir);
  float nv = abs(dot(N, V));
  float rim = pow(1.0 - nv, 3.2);
  float d = dot(N, L);
  float lit = smoothstep(-0.35, 0.55, d);
  vec3 col = mix(uAtmoTerm, uAtmo, smoothstep(0.0, 0.6, d));
  float a = rim * lit * uIntensity;
  gl_FragColor = vec4(col * a, 1.0);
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
