"""Operator commands, run by whoever operates the deployment.

    python -m seatlock.cli make-admin <email>
    python -m seatlock.cli revoke-admin <email>

Roles change only here (and in the seed script): no API route can change one,
so no request, however crafted, can promote an account.
"""

import argparse
import asyncio
import sys

from seatlock.config import get_settings
from seatlock.container import build_container
from seatlock.core.errors import NotFoundError
from seatlock.models import Role


async def _set_role(email: str, role: Role) -> int:
    container = build_container(get_settings())
    try:
        user = await container.auth.set_role(email, role)
    except NotFoundError as exc:
        print(exc.detail, file=sys.stderr)
        return 1
    finally:
        await container.close()
    print(f"{user.email} is now {user.role.value}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m seatlock.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, help_text in (
        ("make-admin", "grant the admin role"),
        ("revoke-admin", "demote to a plain user"),
    ):
        command = commands.add_parser(name, help=help_text)
        command.add_argument("email")
    args = parser.parse_args(argv)
    role = Role.ADMIN if args.command == "make-admin" else Role.USER
    return asyncio.run(_set_role(args.email, role))


if __name__ == "__main__":
    sys.exit(main())
