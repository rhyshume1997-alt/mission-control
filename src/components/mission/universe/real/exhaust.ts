import * as T from "three";

// Integrate light through each nozzle's local volume. No billboards, trail history
// or independent clock. The transparent boxes never participate in picking.
const vertexShader = `
varying vec3 entry, eye;
void main() {
  entry = position;
  eye = (inverse(modelMatrix) * vec4(cameraPosition, 1.)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}`;
const fragmentShader = `
varying vec3 entry, eye;
uniform float seconds, offset;
void main() {
  // Looking up the nozzle, integrate from the far side of the box so
  // the near wall cannot disappear inside the engine rim.
  bool rear = eye.z < -2.5;
  if (gl_FrontFacing == rear) discard;
  vec3 ray = normalize(entry-eye)*(rear ? -1. : 1.);
  vec3 exitDist = (vec3(1.2,1.2,2.5)-sign(ray)*entry) / max(abs(ray),vec3(.000001));
  float stride = min(exitDist.x,min(exitDist.y,exitDist.z))/float(SAMPLES);
  vec3 colour = vec3(0.);
  float t = seconds + offset;
  for(int i=0;i<SAMPLES;i++){
    vec3 p = entry + ray*((float(i)+.5)*stride);
    float z = 2.5-p.z;
    float flow = z*6.-t*17.;
    vec2 centre = .016*z*vec2(sin(flow*.61),cos(flow*.49));
    float r = length(p.xy-centre);
    float width = .183+.067*z+.018*sin(flow);
    float density = exp(-r*r/(width*width));
    float fade = exp(-.63*z)*(1.-smoothstep(2.6,4.95,z));
    float ripples = 1.+.12*sin(flow+4.*r)+.07*cos(1.63*flow-7.*p.y);
    vec3 core = vec3(.82,1.45,1.85)*density*density*exp(-1.35*z);
    vec3 gas = mix(vec3(.035,.42,1.),vec3(.36,.13,.9),smoothstep(.3,3.8,z));
    vec3 halo = vec3(.05,.22,.9)*exp(-r*r/(.22+.06*z))*.076;
    colour += (core+gas*density*.66+halo)*ripples*fade*stride;
  }
  gl_FragColor = vec4(1.-exp(-colour*3.),1.);
  #include <colorspace_fragment>
}`;

export function twinDrives(courier: T.Group, detailed: boolean) {
  const seconds = { value: 0 };
  const lights: T.PointLight[] = [];
  const jets = new T.Group();
  for (const side of [-1, 1]) {
    const nozzle = side * 1.87;
    const volume = new T.Mesh(
      new T.BoxGeometry(2.4, 2.4, 5),
      new T.ShaderMaterial({
        uniforms: { seconds, offset: { value: side * 0.47 } },
        defines: { SAMPLES: detailed ? 36 : 18 },
        vertexShader,
        fragmentShader,
        transparent: true,
        side: T.DoubleSide,
        depthWrite: false,
        blending: T.AdditiveBlending,
      }),
    );
    volume.material.forceSinglePass = true;
    volume.position.set(nozzle, -0.09, -5.49);
    volume.renderOrder = 120;
    volume.raycast = () => {};
    jets.add(volume);
    const spill = new T.PointLight(0x73cfff, 0, 6, 2);
    spill.position.set(nozzle, -0.09, -3.22);
    courier.add(spill);
    lights.push(spill);
  }
  courier.add(jets);
  return (burning: boolean, dt: number) => {
    jets.visible = burning;
    seconds.value = burning ? seconds.value + dt : 0;
    for (const light of lights)
      light.intensity = burning ? 2.2 + 0.16 * Math.sin(seconds.value * 17) : 0;
  };
}
