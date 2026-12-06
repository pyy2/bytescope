import type { FormatPlugin } from '../../core/types';
import { detectPng, parsePng } from './parser';
import { PngLens } from './Lens';
import { pngSamples } from './sample';
export const format:FormatPlugin={id:'png',name:'PNG Image',extensions:['png'],tagline:'Chunk timeline, CRC32 integrity & image channel X-ray',detect:detectPng,parse:parsePng,Lens:PngLens,samples:pngSamples};
