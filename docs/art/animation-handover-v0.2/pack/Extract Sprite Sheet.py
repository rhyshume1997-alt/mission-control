#!/usr/bin/env python3
"""Extract a 3x8 magenta source sheet to individually aligned transparent PNGs."""
from pathlib import Path
from PIL import Image
import numpy as np
from scipy.ndimage import label, binary_dilation
import argparse
SIZE=256
ANCHOR=(128,244)
def crop_key(cell):
 # Key a saturated magenta backing, never the dark purple/blue palette.
 rgb=np.array(cell.convert('RGB'),dtype=np.int16)
 r,g,b=rgb[:,:,0],rgb[:,:,1],rgb[:,:,2]
 # Generated backing is not exactly #ff00ff; detect its colour family.
 backing=(r>160)&(b>160)&(g<105)&(r-g>100)&(b-g>100)
 foreground=~backing
 lab,n=label(foreground)
 counts=np.bincount(lab.ravel());counts[0]=0
 if len(counts)<2 or counts.max()<1000: raise ValueError('No plausible character in cell')
 core=(lab==counts.argmax())
 # Preserve nearby edge coverage while excluding stray pixels and floor specks.
 support=binary_dilation(core,iterations=1)
 out=np.zeros((SIZE,SIZE,4),dtype=np.uint8)
 out[:,:,:3]=np.clip(rgb,0,255).astype('uint8')
 alpha=np.where(core,255,0).astype('uint8')
 # Remove saturated key spill around the antialiased boundary. Some edge pixels
 # are blended against the magenta; do not preserve opaque magenta pixels.
 edge=support & ~core
 # only include lightly contaminated pixels close to the silhouette
 excess=np.minimum(r-g,b-g)
 a=np.clip((178-excess)/78.0,0,1)
 a=np.where(edge & (excess<178),a,0)
 alpha=np.maximum(alpha,(a*255).astype('uint8'))
 mixed=(alpha>0)&(alpha<255)
 if mixed.any():
  af=(alpha[mixed].astype(float)/255)[:,None]
  bg=np.array([251.,3.,249.]); rgb2=(rgb[mixed]-(1-af)*bg)/np.maximum(af,0.1)
  out[:,:,:3][mixed]=np.clip(rgb2,0,255).astype('uint8')
 out[:,:,3]=alpha;out[alpha==0,:3]=0
 # Use the existing cell's horizontal position and a consistent ground line.
 # Do not rescale individual poses, and retain actual height variation.
 im=Image.fromarray(out,'RGBA'); bb=im.getbbox(); shift=ANCHOR[1]-bb[3]
 if bb[1]+shift<0 or bb[3]+shift>SIZE: raise ValueError('Alignment would clip a frame')
 dest=Image.new('RGBA',(SIZE,SIZE));dest.paste(im,(0,shift));return dest,bb,shift

if __name__ == '__main__':
 parser=argparse.ArgumentParser(description=__doc__)
 parser.add_argument('source',type=Path)
 parser.add_argument('output',type=Path)
 args=parser.parse_args()
 im=Image.open(args.source).convert('RGB')
 if im.size != (2048,768): raise SystemExit('Expected 2048 x 768 image: 8 x 3 cells')
 args.output.mkdir(parents=True,exist_ok=True)
 for row in range(3):
  for col in range(8):
   frame, bounds, shift=crop_key(im.crop((col*SIZE,row*SIZE,(col+1)*SIZE,(row+1)*SIZE)))
   frame.save(args.output/f'row{row+1}_frame{col+1:02d}.png')
 print('Extracted 24 frames. Visually check every frame before using.')
