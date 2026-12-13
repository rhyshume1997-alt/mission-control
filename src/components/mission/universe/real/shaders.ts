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
  col+=vec3(.032,.15,.42)*air*(.04+day*1.55);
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
  vec3 col=mix(vec3(.012,.02,.045),vec3(.87,.86,.84),day);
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
  gl_FragColor=vec4(1.-exp(-sum*.032),1.);
  #include <colorspace_fragment>
}`;

// Galactic dust sampled in direction space, continuous across the sphere seam.
export const sky = `
varying vec3 p;
float hash3(vec3 q) {
 q=fract(q*.1031);
 q+=dot(q,q.yzx+33.33);
 return fract((q.x+q.y)*q.z);
}
float noise3(vec3 v) {
 vec3 i=floor(v), f=fract(v);
 f=f*f*(3.-2.*f);
 vec3 e=vec3(0.,1.,0.);
 return mix(mix(mix(hash3(i),hash3(i+e.yxx),f.x),mix(hash3(i+e.xyx),hash3(i+e.yyx),f.x),f.y),
 mix(mix(hash3(i+e.xxy),hash3(i+e.yxy),f.x),mix(hash3(i+e.xyy),hash3(i+e.yyy),f.x),f.y),f.z);
}
float dust(vec3 p0){
 float s=0.,a=.54;
 for(int i=0;i<LAYERS;i++){
 s+=a*noise3(p0); a*=.51; p0=p0.zxy*2.12+11.;
 }
 return s;
}
void main(){
 vec3 dir=normalize(p-cameraPosition);
 float warp=dust(dir*6.)-.5;
 float lane=dot(dir,normalize(vec3(-.43,1.,-.045)))+.18*warp;
 float cloud=dust(dir*15.+warp);
 float core=exp(-abs(lane)*8.)*pow(cloud,3.);
 float extinction=smoothstep(.23,.72,dust(dir*35.+2.*cloud)+abs(lane)*2.);
 vec3 colour=mix(vec3(.046,.12,.24),vec3(.26,.115,.063),smoothstep(-.18,.18,warp));
 gl_FragColor=vec4(vec3(.001,.002,.005)+colour*core*extinction,1.);
 #include <colorspace_fragment>
}`;

// Local coordinates survive batching, so paint seams stay fixed through manoeuvres.
export const plating = `
#include <color_fragment>
vec3 axisWeight=abs(normalize(cross(dFdx(localHull),dFdy(localHull))));
vec2 panel=axisWeight.y>max(axisWeight.x,axisWeight.z)?localHull.xz:
 (axisWeight.x>axisWeight.z?localHull.zy:localHull.xy);
panel*=vec2(4.,7.);
panel.x*=.55+fract(floor(panel.y)*.391);
panel.x+=floor(panel.y)*.37;
vec2 cell=floor(panel);
float tone=fract(dot(fract(cell*vec2(.138,.571)),cell.yx+19.));
vec2 dist=abs(fract(panel)-.5);
float px=max(length(fwidth(localHull))*9.,.001);
float seam=smoothstep(.49-.5*px,.5,max(dist.x,dist.y));
float bolt=1.-smoothstep(.005,.021+px*.5,length(dist-.397));
float detail=1.-smoothstep(.08,.76,px);
diffuseColor.rgb*=mix(.89,.75+.29*tone-.23*seam-.22*bolt,detail);
`;
