#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .fatherbridge

exec podman run --detach --name fatherbridge \
  --userns=keep-id:uid=1000,gid=1000 --user node \
  --read-only --cap-drop=all --security-opt=no-new-privileges --umask=0077 \
  --volume "$(pwd -P)/.fatherbridge:/data:Z" \
  --publish "127.0.0.1:${FATHERBRIDGE_PORT:-8787}:8787" \
  --health-cmd='node src/healthcheck.js' --health-timeout=5s \
  --restart=unless-stopped \
  localhost/fatherbridge:latest
