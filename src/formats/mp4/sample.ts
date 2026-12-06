import type { SampleFixture } from '../../core/types';
function atom(type:string,payload:number[]=[]){const n=payload.length+8;return [n>>>24,(n>>>16)&255,(n>>>8)&255,n&255,...[...type].map(c=>c.charCodeAt(0)),...payload];}
const ftyp=atom('ftyp',[105,115,111,109,0,0,2,0,105,115,111,109]);
export const mp4Samples:SampleFixture[]=[
 {id:'canonical',name:'Fast-start MP4',fileName:'sample.mp4',description:'Compact ISO BMFF with ftyp, moov metadata and media payload.',build:()=>new Uint8Array([...ftyp,...atom('moov',atom('mvhd',[0,0,0,0])),...atom('mdat',[1,2,3,4])])},
 {id:'slow-start',name:'Slow-start with damaged atom',fileName:'forensic.mov',description:'Media precedes movie metadata and the final atom is truncated.',build:()=>new Uint8Array([...ftyp,...atom('mdat',[1,2,3,4]),...atom('moov',atom('trak')),0,0,0,20,102,114,101,101])},
];
