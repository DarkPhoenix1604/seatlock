#!/bin/sh
# Fails if a credential-shaped string is tracked by git. Test fixtures use
# short, obviously fake values that these patterns deliberately do not match.
set -e
cd "$(dirname "$0")/.."
pattern='sk_(test|live)_[0-9A-Za-z]{20,}|whsec_[0-9A-Za-z]{20,}|rediss://[^/[:space:]:@]*:[^@[:space:]]+@'
if git ls-files -z | xargs -0 grep -EIn "$pattern" -- 2>/dev/null; then
    echo "Credential-like value committed (see above). Move it to .env." >&2
    exit 1
fi
echo "No credential patterns found."
