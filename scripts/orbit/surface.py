"""Generate seamless fictional terrain and weather fields from a seed. No input imagery."""
from pathlib import Path
import numpy as np
from PIL import Image

out = Path("public/universe/orbit")
out.mkdir(exist_ok=True, parents=True)
W, H = 2048, 1024
rng = np.random.default_rng(53219)
clip = lambda x: np.clip(x, 0, 1)
y, x = np.mgrid[:H, :W].astype(np.float32) / H

def noise(a, b, freq):
    # Wrap east and west across the date line.
    field = rng.uniform(-1, 1, (2 * freq, 2 * freq)).astype(np.float32)
    u, v = (a * freq) % (2 * freq), (b * freq) % (2 * freq)
    i, j = u.astype(np.int32), v.astype(np.int32)
    u, v = u-i, v-j
    u, v = u*u*(3-2*u), v*v*(3-2*v)
    k, l = (i+1) % (2*freq), (j+1) % (2*freq)
    return ((1-v)*((1-u)*field[j,i]+u*field[j,k])+v*((1-u)*field[l,i]+u*field[l,k])).astype(np.float32)

def fbm(a,b,f,n,decay=.55):
    return sum(noise(a,b,f*2**i)*decay**i for i in range(n))

u = x + .045*fbm(x,y,5,7)
v = y + .045*fbm(y,x,5,7)
h = fbm(u,v,3,9,.61) - .18
ridged = 1-abs(fbm(u,v,11,7,.56))
mountains = clip(h*2)*clip(.5+noise(x,y,7))*ridged**4
dry = clip(.35+noise(x,y,6)*.7+.27*fbm(u,v,19,6))
ice = clip((abs(y-.5)+.035*h+.12*mountains-.39)*20)
height = np.maximum(h,0)*.16+mountains
shade = np.clip(.94+4*(height-np.roll(height,1,axis=1))+2*(height-np.roll(height,1,axis=0)),.36,1.65)
reef = clip(1+h*8)**2 * (.7+.3*noise(u,v,85))
def mix(a,b,f):
    return a+(np.array(b)-a)*f[:,:,None]
land = mix(np.array([37,73,55]),[191,148,100],dry)
land = mix(land,[219,213,202],clip(mountains*2))
# Fine scree and rock strata. Retain some broad baked relief at low resolution.
# Use an independent stream so adding fine rock detail never moves the cloud systems.
weather_rng, rng = rng, np.random.default_rng(176)
grit = noise(u,v,386) * .044 + noise(u,v,174) * .049
land *= ((.52+.48*shade)*(1+grit))[:,:,None]
relief = height + clip(h*10)*(.05*grit + .016*noise(u,v,169))
relief *= (1-ice)
# Encode east/north tangent slopes in RG. Blue carries a mask for craggy ridges.
dx = (np.roll(relief,1,axis=1)-np.roll(relief,-1,axis=1))*2.3
dy = (np.roll(relief,-1,axis=0)-np.roll(relief,1,axis=0))*2.3
normal = np.stack([clip(.5+dx),clip(.5+dy),clip(mountains*2)],axis=-1)*255
rng = weather_rng
sea = mix(np.array([6,32,65]),[16,168,176],reef)
rgb = mix(mix(sea,land,clip(h*140)),[223,236,241],ice)
# Domain-warped moisture bands and cyclonic vortices.
a,b=x.copy(),y.copy()
for cx,cy,r in [(1.28,.37,.13),(1.71,.65,.18),(.24,.71,.14),(.77,.24,.11)]:
    dx,dy=x-cx,y-cy
    t=5*clip(1-np.hypot(dx,dy)/r)**2
    a += dx*(np.cos(t)-1)-dy*np.sin(t)
    b += dy*(np.cos(t)-1)+dx*np.sin(t)
p = a+.064*fbm(a,b,7,6)
q = b+.031*fbm(b,a,9,6)
cloud = clip((fbm(p,q*2,10,7,.65)-.14)*.92)**1.45
lights = clip((fbm(u,v,38,5)-.4)*3)*clip(h*65)*clip(1-h*.8)*(1-ice)
lights *= clip((rng.random(x.shape)-.84)*9)
weather = np.stack([cloud,lights,clip(.5-h*80)*(1-ice)],axis=-1)*255
for name, data in [('terrain',rgb),('weather',weather),('relief',normal)]:
    image = Image.fromarray(np.clip(data,0,255).astype(np.uint8))
    for width in [2048,1024]:
        path = out / f'{name}-{width}.webp'
        image.resize((width,width//2), Image.Resampling.LANCZOS).save(path,quality=86 if name=="relief" else 91,method=6)
        print(path,path.stat().st_size)
        assert path.stat().st_size < 500000
