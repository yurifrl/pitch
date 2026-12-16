"""The shared setting parsers: defaults, and refusals that name the variable."""

from __future__ import annotations

import pytest

from songcore.config import ConfigError, device, flag, fraction, port, positive_int, required


def test_a_required_setting_must_be_set_and_not_empty() -> None:
    assert required({"X_SECRET": "s3cret"}, "X_SECRET") == "s3cret"
    for env in ({}, {"X_SECRET": ""}):
        with pytest.raises(ConfigError, match="X_SECRET is not set"):
            required(env, "X_SECRET")


def test_a_whole_number_falls_back_when_unset_or_empty() -> None:
    assert positive_int({}, "X_N", 7) == 7
    assert positive_int({"X_N": ""}, "X_N", 7) == 7
    assert positive_int({"X_N": "12"}, "X_N", 7) == 12


@pytest.mark.parametrize("raw", ["zero", "-1", "0", "1.5"])
def test_a_whole_number_that_is_not_positive_is_refused_by_name(raw: str) -> None:
    with pytest.raises(ConfigError, match="X_N"):
        positive_int({"X_N": raw}, "X_N", 7)


@pytest.mark.parametrize("raw", ["0", "1", "1.5", "-0.2", "half"])
def test_a_fraction_outside_zero_and_one_is_refused_by_name(raw: str) -> None:
    with pytest.raises(ConfigError, match="X_F"):
        fraction({"X_F": raw}, "X_F", 0.5)


def test_a_fraction_inside_is_kept() -> None:
    assert fraction({"X_F": "0.25"}, "X_F", 0.5) == 0.25
    assert fraction({}, "X_F", 0.5) == 0.5


def test_a_port_defaults_to_8000() -> None:
    assert port({}, "X_PORT") == 8000
    assert port({"X_PORT": "9000"}, "X_PORT") == 9000


def test_a_kubernetes_service_link_is_refused_as_a_port_and_says_so() -> None:
    """A Service named like the prefix injects `<NAME>_PORT=tcp://ip:port` into pods."""
    with pytest.raises(ConfigError, match="Kubernetes service link") as raised:
        port({"PIANO_PORT": "tcp://10.43.0.12:8000"}, "PIANO_PORT")
    assert "set PIANO_PORT explicitly" in str(raised.value)


@pytest.mark.parametrize(("raw", "on"), [(None, False), ("", False), ("0", False), ("false", False), ("1", True), ("yes", True)])
def test_a_flag_is_on_for_anything_but_empty_zero_and_false(raw: str | None, on: bool) -> None:
    assert flag({} if raw is None else {"X_FLAG": raw}, "X_FLAG") is on


def test_a_device_that_is_named_is_used_as_given() -> None:
    assert device({"X_DEVICE": "cuda:1"}, "X_DEVICE") == "cuda:1"


def test_an_unnamed_device_is_a_real_one() -> None:
    assert device({}, "X_DEVICE") in ("cpu", "cuda")
