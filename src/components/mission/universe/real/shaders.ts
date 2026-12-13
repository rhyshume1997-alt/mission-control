// World-space sphere lighting. Weather channels are cloud optical depth, settlement mask and water.
export const vertexShader = `
varying vec3 n, p;
varying vec2 tex;
void main(){
  tex=uv;
  n=normalize(mat3(modelMatrix)*normal);
  vec4 world=modelMatrix*vec4(position,1.);
  p=world.xyz;
  gl_Position=projectionMatrix*viewMatrix*world;
}`;

const common = `
varying vec3 n, p;
varying vec2 tex;
uniform vec3 sun;
uniform sampler2D terrain, weather;
uniform float activity;
`;
export const surface =
  common +
  `
void main(){
  vec3 N=normalize(n), V=normalize(cameraPosition-p);
  float mu=dot(N,sun);
  float day=smoothstep(-.11,.22,mu);
  vec3 map=texture2D(terrain,tex).rgb;
  vec3 mask=texture2D(weather,tex).rgb;
  float shadow=texture2D(weather,tex+vec2(-.002,.002)).r;
  vec3 diffuse=map*(.038+1.68*pow(max(mu,0.),.68))*(1.-.62*shadow);
  float spec=pow(max(dot(normalize(V+sun),N),0.),90.)*mask.b;
  float air=pow(1.-max(0.,dot(N,V)),3.);
  vec3 col=diffuse+vec3(.002,.005,.013)+vec3(.95,.82,.65)*spec*.65*day;
  col+=vec3(.055,.3,.78)*air*(.04+day*1.55);
  col+=vec3(1.,.42,.085)*mask.g*activity*(1.-day)*2.;
  gl_FragColor=vec4(col,1.);
  #include <colorspace_fragment>
}`;
export const clouds =
  common +
  `
void main(){
  float day=smoothstep(-.14,.58,dot(normalize(n),sun));
  float depth=texture2D(weather,tex).r;
  vec3 col=mix(vec3(.012,.02,.045),vec3(1.,.985,.95),day);
  gl_FragColor=vec4(col,depth*.96);
  #include <colorspace_fragment>
}`;
// Integrate an exponential density profile along the view ray through the outer shell.
// Stop at the ground. The night side is in the planet's shadow.
export const atmosphere =
  common +
  `
void main(){
  vec3 ray=normalize(p-cameraPosition);
  float b=dot(cameraPosition,ray);
  float d2=dot(cameraPosition,cameraPosition)-b*b;
  float entry=max(0.,-b-sqrt(max(0.,11449.-d2)));
  float end=length(p-cameraPosition);
  if(d2<10000.)end=min(end,-b-sqrt(10000.-d2));
  float stride=max(0.,end-entry)/float(STEPS);
  float cosine=dot(ray,sun);
  float phase=.75*(1.+cosine*cosine);
  float mie=.018/pow(max(.02,1.64-1.6*cosine),1.5);
  vec3 sum=vec3(0.);
  for(int i=0;i<STEPS;i++){
    vec3 point=cameraPosition+ray*(entry+(float(i)+.5)*stride);
    float h=max(length(point)-100.,0.);
    float light=smoothstep(-.19,.23,dot(normalize(point),sun));
    sum+=stride*exp(-h*.72)*light*(vec3(.16,.48,1.)*phase+vec3(1.,.82,.64)*mie);
  }
  gl_FragColor=vec4(1.-exp(-sum*.075),1.);
  #include <colorspace_fragment>
}`;
