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
uniform sampler2D terrain, weather, relief;
uniform float drift, haze, ocean, belts;
uniform vec3 minerals, shallows, air, ringNormal;

vec2 skyUV(vec2 uv) { return uv+vec2(drift,0.); }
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
  // Wet basins, exposed ridges and latitude bands use the shared geological maps.
  if(ocean>=0.){
    float rockiness=texture2D(relief,tex).b;
    float warp=.067*sin(n.x*5.+n.z*3.)+.018*sin(n.z*12.+7.*n.y);
    float latitude=sin((n.y+warp)*49.+6.*rockiness+mask.r*4.);
    float strata=.5+.5*sin((n.y+warp)*91.+latitude+rockiness*8.);
    float height=dot(map,vec3(.24,.66,.1));
    vec3 stone=minerals*(.16+.65*rockiness+height*1.4);
    vec3 sea=shallows*(.12+.55*rockiness+.25*mask.r);
    map=mix(stone,sea,mask.b*ocean);
    map=mix(map,mix(minerals,shallows,strata)*(.3+.4*rockiness),belts);
    mask.b*=ocean;
  }
  // Local east/north frame for equirectangular relief. Avoid a singular pole.
  vec3 east=vec3(N.z,0.,-N.x);
  east*=inversesqrt(max(dot(east,east),.00001));
  vec3 north=cross(N,east);
  vec3 rock=texture2D(relief,tex).rgb;
  vec2 slope=rock.rg*2.-1.;
  vec3 land=normalize(N+(east*slope.x+north*slope.y)*(.52+.39*rock.b)*(1.-mask.b));
  // Project towards the sun at cloud altitude, sampling the same moving layer.
  vec2 offset=vec2(dot(sun,east),2.*dot(sun,north))*.00136/max(.24,mu);
  float shadow=texture2D(weather,skyUV(tex+offset)).r*haze;
  float incidence=dot(sun,ringNormal);
  if(abs(incidence)>.001){
    float reach=-dot(p,ringNormal)/incidence;
    float radius=length(p+sun*reach);
    if(reach>0.)shadow=max(shadow,.55*smoothstep(114.,122.,radius)*(1.-smoothstep(144.,156.,radius)));
  }
  float direct=max(dot(land,sun),0.)*smoothstep(-.065,.11,mu);
  vec3 diffuse=map*(.036+1.64*pow(direct,.69))*(1.-.67*shadow);
  float fresnel=pow(1.-clamp(dot(N,V),0.,1.),4.);
  float glint=max(dot(normalize(V+sun),N),0.);
  float spec=(.32*pow(glint,38.)+.61*pow(glint,214.))*mask.b*(1.-shadow);
  vec3 col=diffuse+vec3(.002,.005,.013)+vec3(.95,.82,.65)*spec*day;
  col+=air*.43*fresnel*(.055+day*1.17);
  // Cities remain fixed on the land while the clouds drift across them.
  float lights=pow(max(0.,mask.g-.022),1.18)*(1.-mask.b);
  col+=vec3(1.,.45,.115)*lights*activity*(1.-day)*(1.-.75*texture2D(weather,skyUV(tex)).r)*2.8;
  gl_FragColor=vec4(col,1.);
  #include <colorspace_fragment>
}`;
export const clouds =
  common +
  `
void main(){
  float day=smoothstep(-.14,.58,dot(normalize(n),sun));
  float depth=texture2D(weather,skyUV(tex)).r;
  vec3 col=mix(vec3(.012,.02,.045),vec3(.87,.86,.84),day);
  float edge=texture2D(weather,skyUV(tex)-vec2(.0007,.001)).r;
  col*=clamp(.96+.4*(depth-edge),.76,1.09);
  gl_FragColor=vec4(col,depth*.94*haze);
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
    sum+=stride*exp(-h*.63)*light*(air*phase+vec3(1.,.82,.64)*mie);
  }
  gl_FragColor=vec4(1.-exp(-sum*.029),1.);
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
diffuseColor.rgb*=mix(.91,.79+.26*tone-.32*seam-.24*bolt,detail);
#ifdef SOLAR
  vec2 cellUV=localHull.xy*vec2(16.,24.);
  vec2 line=abs(fract(cellUV)-.5);
  float lines=smoothstep(.435,.499,max(line.x,line.y));
  float resolved=1.-smoothstep(.3,1.,length(fwidth(cellUV)));
  diffuseColor.rgb+=vec3(.14,.18,.22)*lines*resolved;
#endif
`;

// Fine gaps in a dusty annulus. Test the sun ray against the planet.
export const dustRing = `
varying vec3 p;
uniform vec3 sun, tint;
void main() {
  float r=length(p);
  float a=smoothstep(114.,121.,r)*(1.-smoothstep(148.,156.,r));
  float lanes=.41+.12*cos(r*.52)+.065*sin(r*1.64)+.078*sin(6.*r)+.05*sin(22.*r);
  float shadow=smoothstep(96.,103.,length(p-sun*min(0.,dot(p,sun))));
  gl_FragColor=vec4(tint*(.06+.82*shadow),a*lanes*smoothstep(.6,1.3,abs(r-140.)));
  #include <colorspace_fragment>
}`;
