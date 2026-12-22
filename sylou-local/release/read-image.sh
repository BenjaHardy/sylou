#!/bin/sh
# Reads one image in the registry, for release.yml. The registry is asked
# again when a read fails, five times in all, and then the script fails and
# says which read it was: taken for an answer, a failed read looks like an
# image with nothing in it.
#
#   sh read-image.sh <image> [options of docker buildx imagetools inspect]

for attempt in 1 2 3 4 5; do
  if answer=$(docker buildx imagetools inspect "$@"); then
    printf '%s\n' "$answer"
    exit 0
  fi
  [ "$attempt" -eq 5 ] || sleep $((attempt * 5))
done
echo "::error title=Registry::five reads failed: $*" >&2
exit 1
