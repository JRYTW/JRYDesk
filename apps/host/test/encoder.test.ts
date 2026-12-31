import { expect, it, vi } from 'vitest';
import { nextCodec, rankCodec } from '../src/renderer/rtc/codecs.ts';
import { EncoderWatch, type EncoderLook } from '../src/renderer/rtc/encoder-watch.ts';

vi.mock('electron', () => ({ app: {} }));
const { encoderView } = await import('../src/main/encoder.ts');

const h264 = (profile: string, mode: number) => ({ mimeType: 'video/H264', sdpFmtpLine: `level-asymmetry-allowed=1;packetization-mode=${mode};profile-level-id=${profile}` });
const codecs = [{ mimeType: 'video/VP8' }, h264('42001f', 1), h264('42001f', 0), { mimeType: 'video/AV1' }, h264('640032', 1), { mimeType: 'video/H265' }];
const order = (software: boolean) => [...codecs].sort((a, b) => rankCodec(a, software) - rankCodec(b, software)).map((c) => codecs.indexOf(c));

it('offers what the graphics card does best, or what needs none', () => {
  expect(order(false)).toEqual([4, 1, 2, 0, 3, 5]);
  expect(order(true)[0]).toBe(2);
  expect([nextCodec(codecs, 0), nextCodec(codecs, 1), nextCodec(codecs, 2)]).toEqual([codecs[2], codecs[0], undefined]);
  expect(nextCodec([codecs[0]!], 0)).toBe(codecs[0]);
});

const look = (over: Partial<EncoderLook> = {}): EncoderLook => ({ captured: 60, encoded: 60, encodeMs: 6, allowed: 60, hardware: true, jammed: false, ...over });
const seconds = (w: EncoderWatch, s: EncoderLook, max = 60) => {
  for (let i = 1; i <= max; i++) if (w.add(s)) return i;
  return null;
};

it('notices an encoder that gives nothing or is far too slow, but not a bad line, a still screen, or a slow processor', () => {
  expect(seconds(new EncoderWatch(), look({ encoded: 0 }))).toBe(3);
  expect(seconds(new EncoderWatch(), look({ encoded: 0, hardware: false }))).toBe(6);
  expect(seconds(new EncoderWatch(), look({ encoded: 12, encodeMs: 80 }))).toBe(5);
  // It worked, and then leaves out what looks the same; only many pictures without an answer count.
  const still = new EncoderWatch();
  still.add(look({ captured: 5, encoded: 5 }));
  expect(seconds(still, look({ captured: 1, encoded: 0 }), 20)).toBeNull();
  still.add(look());
  expect(seconds(still, look({ encoded: 0 }))).toBe(3);
  for (const fine of [{}, { encoded: 0, jammed: true }, { captured: 0, encoded: 0 }, { captured: 2, encoded: 2 }, { encoded: 12, encodeMs: 80, hardware: false }, { encoded: 12, encodeMs: 10 }, { captured: 60, encoded: 14, allowed: 15, encodeMs: 80 }]) {
    expect(seconds(new EncoderWatch(), look(fine)), JSON.stringify(fine)).toBeNull();
  }
});

it('says what is in use the way people know it', () => {
  const cards = ['NVIDIA GeForce RTX 5060 Laptop GPU', 'AMD Radeon(TM) Graphics'];
  expect(encoderView({ hardware: true, codec: 'H264', encoder: 'MediaFoundationVideoEncodeAccelerator (NVIDIA H.264 Encoder MFT)' }, cards)).toEqual({ encoder: 'hardware', codec: 'H.264', device: cards[0] });
  expect(encoderView({ hardware: true, codec: 'H265', encoder: 'MediaFoundationVideoEncodeAccelerator (AMDh265Encoder)' }, [])).toEqual({ encoder: 'hardware', codec: 'HEVC' });
  expect(encoderView({ hardware: false, codec: 'H264', encoder: 'OpenH264' }, cards)).toEqual({ encoder: 'software', codec: 'H.264' });
});
