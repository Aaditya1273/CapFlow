#!/usr/bin/env sh
# Build the dashboard for Cloudflare Workers with OpenNext.
# OpenNext takes the nearest lockfile as the repository root, but the SDK is
# linked from ../off-chain, so the root has to be the repository itself: park
# the lockfile one level up for the duration of the build.
set -e
cd "$(dirname "$0")/.."
mv package-lock.json ../package-lock.json
trap 'mv ../package-lock.json package-lock.json' EXIT
INDEXER_URL= npx opennextjs-cloudflare build
