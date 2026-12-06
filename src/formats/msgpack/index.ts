import type { FormatPlugin } from '../../core/types';
import { MsgpackLens } from './Lens';
import { detectMsgpack, parseMsgpack } from './parser';
import { msgpackSamples } from './sample';

export const format: FormatPlugin = {
  id: 'msgpack',
  name: 'MessagePack',
  extensions: ['msgpack', 'mp'],
  tagline: 'Explore type tags, map pairs, and packed payloads',
  detect: detectMsgpack,
  parse: parseMsgpack,
  Lens: MsgpackLens,
  samples: msgpackSamples,
};
