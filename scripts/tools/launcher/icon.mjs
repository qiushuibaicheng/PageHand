// Draw the shell's rounded P monogram as a multi-size Windows icon (32-bit BGRA DIBs).
import fs from "node:fs";
const sizes=[16,20,24,32,40,48,64,128,256];
const index=Buffer.alloc(6+16*sizes.length), parts=[index];
index.writeUInt16LE(1,2);
index.writeUInt16LE(sizes.length,4);
let offset=index.length;
for(const [i,n] of sizes.entries()){
  const stride=Math.ceil(n/32)*4, dib=Buffer.alloc(40+n*(4*n+stride));
  const pos=6+i*16;
  index[pos]=index[pos+1]=n%256;
  index.writeUInt16LE(1,pos+4);index.writeUInt16LE(32,pos+6);
  index.writeUInt32LE(dib.length,pos+8);index.writeUInt32LE(offset,pos+12);
  offset+=dib.length;
  dib.writeUInt32LE(40,0);dib.writeUInt32LE(n,4);dib.writeUInt32LE(2*n,8);
  dib.writeUInt16LE(1,12);dib.writeUInt16LE(32,14);dib.writeUInt32LE(4*n*n,20);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    let m=0,ink=0;
    for(let sy=0;sy<4;sy++)for(let sx=0;sx<4;sx++){
      const u=(x+(sx+.5)/4)*24/n,v=(y+(sy+.5)/4)*24/n;
      if(Math.hypot(Math.max(0,Math.abs(u-12)-6.4),Math.max(0,Math.abs(v-12)-6.4))>5.2)continue;
      m++;
      const a=Math.hypot(u-12.65,v-9.95);
      if (Math.hypot(u-6.65,Math.max(0,4.9-v,v-19))<=1.31 ||
          Math.hypot(Math.max(0,6.65-u,u-12.65),v-4.9)<=1.31 ||
          (u>=12.65 && Math.abs(a-5.05)<=1.31) ||
          Math.hypot(Math.max(0,11.05-u,u-12.65),v-15)<=1.31 || a<=1.35) ink++;
    }
    const p=40+((n-1-y)*n+x)*4;
    if(!m){dib[40+4*n*n+(n-1-y)*stride+(x>>3)] |= 128>>(x%8);continue;}
    const t=(x+2*y)/(3*n);
    for(const [c,bg] of [156-28*t,164-65*t,16-12*t].entries())
      dib[p+c]=Math.round(bg+(255-bg)*ink/m);
    dib[p+3]=Math.round(255*m/16);
  }
  parts.push(dib);
}
fs.writeFileSync(new URL("../../../assets/pagehand.ico",import.meta.url),Buffer.concat(parts));
