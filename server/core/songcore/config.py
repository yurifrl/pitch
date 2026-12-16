"""Reading a service's settings from the environment, refusing what it cannot use.

Each service keeps its own `Settings` and its own variable names (`PITCH_*`,
`PIANO_*`); these are the parsers they share, so a bad value is reported the
same way, with the variable's name, by both.
"""

from __future__ import annotations

from collections.abc import Mapping

Env = Mapping[str, str]


class ConfigError(RuntimeError):
    """A setting the service cannot run without is missing or unusable."""


def required(env: Env, name: str) -> str:
    """A setting with no safe default, such as the shared secret."""
    value = env.get(name, "")
    if value == "":
        raise ConfigError(f"{name} is not set; the service refuses to guess one")
    return value


def positive_int(env: Env, name: str, default: int) -> int:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a whole number, got {raw!r}") from error
    if value <= 0:
        raise ConfigError(f"{name} must be greater than zero, got {value}")
    return value


def port(env: Env, name: str, default: int = 8000) -> int:
    """The port to listen on.

    A Kubernetes Service called `pitch` (or `piano`) puts `PITCH_PORT` (or
    `PIANO_PORT`) = `tcp://<ip>:8000` into every pod of its namespace, which
    is not a port. It is refused with that explanation rather than guessed
    at: the deploy sets the variable explicitly.
    """
    raw = env.get(name, "")
    if raw.startswith("tcp://"):
        raise ConfigError(
            f"{name} is {raw!r}, a Kubernetes service link, not a port; set {name} explicitly"
        )
    return positive_int(env, name, default)


def fraction(env: Env, name: str, default: float) -> float:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from error
    if not 0.0 < value < 1.0:
        raise ConfigError(f"{name} must sit between 0 and 1, got {value}")
    return value


def flag(env: Env, name: str) -> bool:
    """On for any value but empty, `0` and `false`."""
    return env.get(name, "") not in ("", "0", "false")


def device(env: Env, name: str) -> str:
    """`cuda` when there is a card, `cpu` when there is not, unless told.

    torch is the service's dependency, not this package's: without it there is
    no card to use either, so the answer is `cpu`.
    """
    raw = env.get(name)
    if raw:
        return raw
    try:
        import torch
    except ImportError:
        return "cpu"
    return "cuda" if torch.cuda.is_available() else "cpu"
