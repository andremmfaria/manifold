#!/usr/bin/env bash
# Generates a real dev/test age keypair for the age-keyfile KeyProvider
# (system-design.md §8) into secrets/manifold.age (gitignored).
#
# Docker/production note: in a real deployment this file is mounted as a
# Docker secret (docker-compose.yml `secrets: age_keyfile`, Milestone 9) —
# never as an environment variable, never committed. CI generates its own
# ephemeral key per run using the same node one-liner below.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_PATH="${1:-$REPO_ROOT/secrets/manifold.age}"

mkdir -p "$(dirname "$OUT_PATH")"

node --input-type=module -e '
import * as age from "age-encryption";
const identity = await age.generateIdentity();
const recipient = await age.identityToRecipient(identity);
process.stdout.write(
  `# created: ${new Date().toISOString()}\n` +
  `# public key: ${recipient}\n` +
  `${identity}\n`
);
' > "$OUT_PATH"

chmod 600 "$OUT_PATH"
echo "Generated dev age keyfile at $OUT_PATH"
echo "Public recipient: $(sed -n 's/^# public key: //p' "$OUT_PATH")"
