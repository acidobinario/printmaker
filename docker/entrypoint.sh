#!/bin/sh
set -e

TLS_DIR=/etc/nginx/tls
CERT="$TLS_DIR/cert.pem"
KEY="$TLS_DIR/key.pem"
mkdir -p "$TLS_DIR"

# SAN_LIST: comma-separated hostnames/IPs to bake into the cert (e.g. your PC's
# LAN IP), so the phone's browser gets a cert matching the address it actually
# used, not just localhost. Always include localhost/127.0.0.1 as a fallback.
SAN_LIST="${SAN_LIST:-}"
ALT_NAMES="DNS:localhost,IP:127.0.0.1"
if [ -n "$SAN_LIST" ]; then
  OLD_IFS=$IFS
  IFS=','
  for entry in $SAN_LIST; do
    case "$entry" in
      *[!0-9.]*) ALT_NAMES="$ALT_NAMES,DNS:$entry" ;; # not a plain dotted IPv4 -> treat as hostname
      *) ALT_NAMES="$ALT_NAMES,IP:$entry" ;;
    esac
  done
  IFS=$OLD_IFS
fi

if [ ! -f "$CERT" ] || [ ! -f "$KEY" ]; then
  echo "Generating self-signed TLS cert for: $ALT_NAMES"
  openssl req -x509 -nodes -newkey rsa:2048 -days 825 \
    -keyout "$KEY" -out "$CERT" \
    -subj "/CN=printmaker.local" \
    -addext "subjectAltName=$ALT_NAMES"
fi

exec nginx -g "daemon off;"
