import type { FormatPlugin } from '../../core/types';
import { ProtobufLens } from './Lens';
import { detectProtobuf, parseProtobuf } from './parser';
import { protobufSamples } from './sample';

export const format: FormatPlugin = {
  id: 'protobuf',
  name: 'Protobuf Wire',
  extensions: ['pb', 'binpb'],
  tagline: 'Inspect field tags, wire boundaries and possible scalar interpretations',
  detect: detectProtobuf,
  parse: parseProtobuf,
  Lens: ProtobufLens,
  samples: protobufSamples,
};
