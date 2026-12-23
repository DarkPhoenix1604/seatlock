"""Keeps the load test on this machine.

The deployed demo runs on free tiers (Render, Neon, Upstash) whose monthly
quotas a few minutes of 600 simulated users would burn through, so both the
Locust run and the verification query refuse any host but this one unless
the operator passes the flag named below.
"""

from urllib.parse import urlsplit

OVERRIDE_FLAG = "--i-know-this-burns-free-tier-quotas"

# Exact names only: "localhost.example.com" or "127.0.0.1.nip.io" resolve
# wherever their owner points them, so a prefix or suffix check is no check.
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def is_local(url: str) -> bool:
    """Whether a URL (http://, ws://, postgresql://...) names this machine."""
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return False
    return host in _LOCAL_HOSTS


def refusal(url: str, what: str) -> str | None:
    """The message to stop with, or None when the target is local."""
    if is_local(url):
        return None
    # The host alone: a database URL carries its password.
    try:
        host = urlsplit(url).hostname or "a URL with no host"
    except ValueError:
        host = "an unparseable URL"
    return (
        f"Refusing to load-test {what} {host}: it is not this machine. The load test is "
        f"meant for the local Docker Compose stack; pass {OVERRIDE_FLAG} to run it anyway."
    )
