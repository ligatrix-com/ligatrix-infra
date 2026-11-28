#!/bin/sh
# Runs nginx -t on the stack's configuration inside the official nginx image,
# with the same files mounted where compose.yaml mounts them and a throwaway
# certificate. nginx resolves upstream names while testing, so "app" is
# pointed at 127.0.0.1.
#
#   sh ci/nginx-test.sh

set -eu
cd "$(dirname "$0")/.." || exit 1

IMAGE=nginx:1.30.6-alpine3.24@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a

certs=$(mktemp -d)
trap 'rm -rf "$certs"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=localhost" \
  -keyout "$certs/privkey.pem" -out "$certs/fullchain.pem" 2>/dev/null
chmod 0644 "$certs/privkey.pem" "$certs/fullchain.pem"

docker run --rm \
  --add-host app:127.0.0.1 \
  --entrypoint nginx \
  --volume "$PWD/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" \
  --volume "$PWD/nginx/conf.d:/etc/nginx/conf.d:ro" \
  --volume "$PWD/nginx/snippets:/etc/nginx/snippets:ro" \
  --volume "$certs:/etc/nginx/certs:ro" \
  "$IMAGE" -t
