#!/bin/sh
# The small versions for the site, with a poster. sh web.sh <repository>
set -e
out="$1/web/assets/video"
one() {   # <film file> <name on the site> <width> <second of the poster>
  ffmpeg -y -loglevel error -i "$1.mp4" -vf "scale=$3:-2:flags=lanczos" -c:v libx264 -preset slow -crf 25 -c:a aac -b:a 96k -movflags +faststart -map_metadata -1 "$out/$2.mp4"
  ffmpeg -y -loglevel error -ss "$4" -i "$1.mp4" -frames:v 1 -vf "scale=$3:-2" -q:v 4 "$out/$2.jpg"
}
for l in nl en; do
  [ -f "zontijd-film-$l-wide.mp4" ] && one "zontijd-film-$l-wide" "demo-$l-wide" 1280 4.3
  [ -f "zontijd-film-$l-tall.mp4" ] && one "zontijd-film-$l-tall" "demo-$l-tall" 864 4.3
done
one zontijd-makelaars-nl-wide makelaars-nl-wide 1280 9.8
one zontijd-makelaars-nl-tall makelaars-nl-tall 864 9.8
