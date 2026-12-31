/* What JRYDesk needs from C to take AirPlay: the key of a session (playfair, from UxPlay) and sound (FFmpeg). Built by build.sh. */
#include <libavcodec/avcodec.h>
#include <stdlib.h>
#include <string.h>
#include "playfair/playfair.h"

#define MOST 8192
static AVCodecContext *ctx;
static AVPacket *packet;
static AVFrame *frame;
static int16_t pcm[MOST * 2];
static uint8_t *box;

static int16_t whole(float v) {
  v *= 32767.f;
  return v > 32767.f ? 32767 : v < -32768.f ? -32768 : (int16_t)v;
}

/* A place for `n` bytes from outside; the next call may use it again. */
uint8_t *room(int n) {
  return box = realloc(box, n + AV_INPUT_BUFFER_PADDING_SIZE);
}

/* `room` holds: message (164), key (72). The result (16) is at its start afterwards. */
uint8_t *session_key(void) {
  uint8_t out[16];
  playfair_decrypt(box, box + 164, out);
  memcpy(box, out, 16);
  return box;
}

/* `room` holds the description of the stream. */
int sound_open(int alac, int extra, int rate, int channels) {
  const AVCodec *codec = avcodec_find_decoder(alac ? AV_CODEC_ID_ALAC : AV_CODEC_ID_AAC);
  avcodec_free_context(&ctx);
  if (!codec || !(ctx = avcodec_alloc_context3(codec))) return -1;
  ctx->extradata = av_mallocz(extra + AV_INPUT_BUFFER_PADDING_SIZE);
  memcpy(ctx->extradata, box, extra);
  ctx->extradata_size = extra;
  ctx->sample_rate = rate;
  av_channel_layout_default(&ctx->ch_layout, channels);
  if (!packet) packet = av_packet_alloc();
  if (!frame) frame = av_frame_alloc();
  return avcodec_open2(ctx, codec, NULL);
}

/* `room` holds one packet. Returns the number of frames in sound_out, 16 bit, stereo. */
int sound_decode(int size) {
  int got = 0;
  if (!ctx) return -1;
  memset(box + size, 0, AV_INPUT_BUFFER_PADDING_SIZE);
  packet->data = box;
  packet->size = size;
  if (avcodec_send_packet(ctx, packet) < 0) return -1;
  while (avcodec_receive_frame(ctx, frame) == 0) {
    int right = frame->ch_layout.nb_channels > 1;
    for (int i = 0; i < frame->nb_samples && got < MOST; i++, got++) {
      for (int c = 0; c < 2; c++) {
        const uint8_t *from = frame->data[c && right];
        pcm[got * 2 + c] = frame->format == AV_SAMPLE_FMT_FLTP ? whole(((const float *)from)[i])
          : frame->format == AV_SAMPLE_FMT_S16P ? ((const int16_t *)from)[i] : 0;
      }
    }
    av_frame_unref(frame);
  }
  return got;
}

int16_t *sound_out(void) {
  return pcm;
}
