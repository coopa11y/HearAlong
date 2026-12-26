#!/bin/sh
set -eu
version=9.1
export TMPDIR=/tmp
work=$(mktemp -d /tmp/hearalong-ffmpeg.XXXXXXXX)
export GNUPGHOME="$work/gnupg"
install -d -m 0700 "$GNUPGHOME"
cd "$work"
source="ffmpeg-$version.tar.xz"
fetch() {
  curl -fsSL --proto '=https' --http1.1 --retry 4 --retry-all-errors --connect-timeout 20 --max-time 150 \
    -o "$1" "$2"
}
for file in "$source" "$source.asc"; do
  fetch "$file" "https://ffmpeg.org/releases/$file"
done
fetch signing-key.asc https://ffmpeg.org/ffmpeg-devel.asc
gpg --batch --import signing-key.asc
gpg --batch --status-fd 1 --verify "$source.asc" "$source" \
  | awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && $3 == "FCF986EA15E6E293A5644F10B4322F04D67658D8" {ok=1} END {exit !ok}'
tar -xf "$source"
cd "ffmpeg-$version"
./configure --prefix=/opt/ffmpeg --disable-autodetect --disable-network --disable-doc \
  --disable-debug --disable-ffplay --disable-indevs --enable-indev=lavfi --disable-outdevs \
  --disable-protocols --enable-protocol=file,pipe \
  --disable-demuxers --enable-demuxer=matroska,mov,avi,mpegts,mpegps,mp3,flac,wav,ogg,aac,ac3,eac3,asf,aiff,ape,pcm_f32le \
  --disable-decoders --enable-decoder=aac,aac_latm,ac3,eac3,dca,truehd,mlp,flac,alac,mp3,mp2,opus,vorbis,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_f64le,pcm_s16be,pcm_s24be,pcm_s32be,wavpack,wmav1,wmav2,wmapro,ape,mpeg4,rawvideo,h264,hevc,vp9,av1,wrapped_avframe \
  --disable-encoders --enable-encoder=flac,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,aac,ac3,eac3,mpeg4,wrapped_avframe \
  --disable-filter=deband,sendcmd,asendcmd,zmq,azmq --disable-parser=vvc
make -j "${FFMPEG_BUILD_JOBS:-4}" ffmpeg ffprobe
install -D -m 0755 ffmpeg /opt/ffmpeg/bin/ffmpeg
install -D -m 0755 ffprobe /opt/ffmpeg/bin/ffprobe
install -D -m 0644 COPYING.LGPLv2.1 /opt/ffmpeg/COPYING.LGPLv2.1
sha256sum "$work/$source" | cut -d ' ' -f 1 >/opt/ffmpeg/SOURCE_SHA256
