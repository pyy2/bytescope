import type { BloatSlice, ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface Mp4Atom { type: string; start: number; end: number; size: number; depth: number }
export interface Mp4Data { atoms: Mp4Atom[] }
const CONTAINERS = new Set(['moov','trak','mdia','minf','stbl','edts','dinf','udta','mvex']);
export function detectMp4(b: Uint8Array, name?: string): boolean { return b.length >= 8 && String.fromCharCode(...b.subarray(4,8)) === 'ftyp' || !!name && /\.(mp4|m4a|mov)$/i.test(name); }
export function parseMp4(bytes: Uint8Array): ParsedFile {
 const regions: ByteRegion[]=[]; const diagnostics: FormatDiagnostic[]=[]; const atoms: Mp4Atom[]=[]; const bloat:BloatSlice[]=[];
 const walk=(lo:number,hi:number,depth:number)=>{ let p=lo; while(p+8<=hi && atoms.length<5000){const start=p; const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength); let size=dv.getUint32(p); const type=String.fromCharCode(bytes[p+4],bytes[p+5],bytes[p+6],bytes[p+7]); let head=8; if(size===1){if(p+16>hi){diagnostics.push({severity:'error',code:'TRUNCATED_ATOM',message:`${type} extended size is truncated.`,start:p,end:hi-1});break;} size=Number(dv.getBigUint64(p+8)); head=16;} else if(size===0) size=hi-p;
 if(size<head || !Number.isSafeInteger(size)){diagnostics.push({severity:'error',code:'INVALID_ATOM_SIZE',message:`${type} has invalid size ${size}.`,start,end:p+7});break;}
 const end=Math.min(hi-1,p+size-1); atoms.push({type,start,end,size: end-start+1,depth});
 regions.push({id:`atom-${atoms.length-1}`,name:type,start,end,colorIndex:depth?3:1,category:type==='mdat'?'payload':'metadata',summary:`${type} atom (${end-start+1} bytes) @ ${hexOffset(start,2)}.`,fields:[{key:'Type',value:type,offset:start+4,length:4},{key:'Size',value:String(size),offset:start,length:4}]});
 if(size>hi-p) diagnostics.push({severity:'error',code:'TRUNCATED_ATOM',message:`${type} declares ${size} bytes beyond available input.`,start,end:hi-1});
 if(CONTAINERS.has(type) && start+head<end) walk(start+head,end+1,depth+1);
 p=start+size; if(p<=start)break; }
 if(p<hi && p>=lo && hi>lo) diagnostics.push({severity:'warning',code:'TRAILING_BYTES',message:'Trailing bytes do not form a complete atom header.',start:p,end:hi-1}); };
 if(bytes.length) walk(0,bytes.length,0);
 const moov=atoms.find(a=>a.type==='moov'), mdat=atoms.find(a=>a.type==='mdat'); if(moov&&mdat&&moov.start>mdat.start) diagnostics.push({severity:'warning',code:'MOOV_AFTER_MDAT',message:'moov follows mdat; progressive streaming fast-start may be unavailable.',start:moov.start,end:moov.end});
 regions.forEach(r=>bloat.push({label:r.name,bytes:r.end-r.start+1,colorIndex:r.colorIndex,regionId:r.id}));
 return {formatId:'mp4',formatName:'MP4 / ISO BMFF',summary:`ISO BMFF: ${atoms.length} atoms${moov&&mdat?`; moov ${moov.start<mdat.start?'precedes':'follows'} mdat`:''}.`,regions,diagnostics,bloat,data:{atoms} satisfies Mp4Data};
}
