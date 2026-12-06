import type { SampleFixture } from '../../core/types';
const sig=[137,80,78,71,13,10,26,10];
function crc(a:number[]):number{let c=0xffffffff;for(const b of a){c^=b;for(let i=0;i<8;i++)c=(c&1)?(c>>>1)^0xedb88320:c>>>1;}return(c^0xffffffff)>>>0;}
function chunk(type:string,data:number[]):number[]{const t=[...type].map(x=>x.charCodeAt(0)), n=data.length, head=[n>>>24,(n>>>16)&255,(n>>>8)&255,n&255,...t], c=crc([...t,...data]);return [...head,...data,c>>>24,(c>>>16)&255,(c>>>8)&255,c&255];}
export function buildPngSample():Uint8Array{return new Uint8Array([...sig,...chunk('IHDR',[0,0,0,1,0,0,0,1,8,6,0,0,0]),...chunk('IDAT',[120,156,99,248,15,0,1,1,1,0]),...chunk('IEND',[])]);}
export function buildPngForensicSample():Uint8Array{const clean=[...buildPngSample()]; clean[clean.length-9]^=1; return new Uint8Array([...clean,0x4d,0x5a,0x90,0]);}
export const pngSamples:SampleFixture[]=[{id:'png-clean',name:'1×1 RGBA PNG',fileName:'pixel.png',description:'Canonical one pixel RGBA PNG with valid chunk CRCs.',build:buildPngSample},{id:'png-forensic',name:'PNG with CRC fault and polyglot tail',fileName:'evidence.png',description:'Corrupted image data followed by executable-like trailing bytes.',build:buildPngForensicSample}];
