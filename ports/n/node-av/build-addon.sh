#!/usr/bin/env bash
set -euo pipefail

source_dir="$1"
port_dir="$2"
node_addon_api_dir="$3"
ffmpeg_dir="$4"
ffmpeg_prefix="$5"
output_file="$6"
object_dir="$7"

node_headers="$(node -p "require('path').resolve(require('path').dirname(process.execPath), '..', 'include', 'node')")"
test -f "$node_headers/node_api.h"

rm -rf "$object_dir"
mkdir -p "$object_dir" "$(dirname "$output_file")"

export OBJECT_DIR="$object_dir"
export CXXFLAGS="-std=c++17 -O2 -fPIC -fexceptions -fvisibility=hidden -fvisibility-inlines-hidden -DNAPI_DISABLE_CPP_EXCEPTIONS -DNODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS -I$node_headers -I$node_addon_api_dir -I$source_dir/src/bindings -I$ffmpeg_prefix/include -I$ffmpeg_dir -I$ffmpeg_dir/libavcodec"
export CFLAGS="-O2 -fPIC -I$ffmpeg_dir -I$ffmpeg_prefix/include"

sources=()
while IFS= read -r file; do
  case "$(basename "$file")" in
    device_linux.cc|device_win32.cc|gpu_texture_win.cc)
      continue
      ;;
  esac
  sources+=("$file")
done < <(find "$source_dir/src/bindings" -maxdepth 1 -name '*.cc' | sort)
sources+=("$port_dir/device_openharmony.cc")

printf '%s\0' "${sources[@]}" | xargs -0 -n1 -P "$(nproc)" bash -c '
  src="$1"
  obj="$OBJECT_DIR/$(basename "${src%.*}").o"
  clang++ $CXXFLAGS -c "$src" -o "$obj"
' _
clang $CFLAGS -c "$ffmpeg_dir/fftools/sync_queue.c" -o "$object_dir/sync_queue_c.o"

clang++ -shared -o "$output_file" \
  -Wl,-Bsymbolic \
  -Wl,-rpath,'$ORIGIN' \
  -Wl,--allow-multiple-definition \
  -Wl,--exclude-libs,ALL \
  "$object_dir"/*.o \
  -L"$ffmpeg_prefix/lib" \
  -Wl,--whole-archive \
  -Wl,--start-group \
  "$ffmpeg_prefix/lib/libavdevice.a" \
  "$ffmpeg_prefix/lib/libavfilter.a" \
  "$ffmpeg_prefix/lib/libavformat.a" \
  "$ffmpeg_prefix/lib/libavcodec.a" \
  "$ffmpeg_prefix/lib/libswscale.a" \
  "$ffmpeg_prefix/lib/libswresample.a" \
  "$ffmpeg_prefix/lib/libavutil.a" \
  -Wl,--end-group \
  -Wl,--no-whole-archive \
  -static-libstdc++ \
  -lm -lpthread -ldl
