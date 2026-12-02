#!/bin/sh
# Build OpenTipsoi images for a MikroTik router and save them as .tar files to
# upload with Winbox/WebFig (Files) or scp.
#
#   scripts/router-image.sh arm64   # hAP ax2/ax3, RB5009, L009, CCR2004/2116, Chateau ax...
#   scripts/router-image.sh arm     # hAP ac2/ac3, RB4011, RB3011, Chateau ac...
#   scripts/router-image.sh x86     # CHR / x86 installs
#
# Output: router-images/opentipsoi-<arch>.tar and router-images/postgres-<arch>.tar
set -eu
case "${1:-}" in
  arm64) platform=linux/arm64 ;;
  arm) platform=linux/arm/v7 ;;
  x86) platform=linux/amd64 ;;
  *) echo "usage: $0 arm64|arm|x86   (see '/system/resource/print' on the router: architecture-name)"; exit 1 ;;
esac
cd "$(dirname "$0")/.."
mkdir -p router-images
echo "Building OpenTipsoi for $platform..."
docker buildx build --platform "$platform" -t "opentipsoi:$1" --load .
docker save --platform "$platform" "opentipsoi:$1" -o "router-images/opentipsoi-$1.tar"
echo "Fetching PostgreSQL for $platform..."
docker pull --platform "$platform" postgres:17-alpine
docker tag postgres:17-alpine "opentipsoi-postgres:$1"
docker save --platform "$platform" "opentipsoi-postgres:$1" -o "router-images/postgres-$1.tar"
ls -lh router-images/*-"$1".tar
echo "Upload both files to the router's disk, then follow docs/MIKROTIK.md."
