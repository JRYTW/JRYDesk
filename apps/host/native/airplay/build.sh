#!/bin/sh
# Makes assets/airplay.wasm. Needs emscripten (emcc) and git; runs on Linux.
set -e
cd "$(dirname "$0")"
work=$(mktemp -d)
git clone -q --depth 1 --branch n8.0 https://github.com/FFmpeg/FFmpeg.git "$work/ffmpeg"
(cd "$work/ffmpeg" && emconfigure ./configure --cc=emcc --ar=emar --ranlib=emranlib --nm=emnm --target-os=none --arch=x86_32 --enable-cross-compile \
  --disable-everything --disable-programs --disable-doc --disable-asm --disable-inline-asm --disable-x86asm --disable-pthreads --disable-network --disable-autodetect --disable-debug --disable-stripping \
  --disable-avformat --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample --enable-decoder=aac,alac --extra-cflags="-Os" > /dev/null \
  && emmake make -j"$(nproc)" > /dev/null)
emcc -Os -w glue.c playfair/*.c -I"$work/ffmpeg" -L"$work/ffmpeg/libavcodec" -L"$work/ffmpeg/libavutil" -lavcodec -lavutil \
  -sSTANDALONE_WASM --no-entry -sALLOW_MEMORY_GROWTH -sFILESYSTEM=0 -sSTACK_SIZE=1048576 \
  -sEXPORTED_FUNCTIONS=_room,_session_key,_sound_open,_sound_decode,_sound_out -o ../../assets/airplay.wasm
rm -rf "$work"
