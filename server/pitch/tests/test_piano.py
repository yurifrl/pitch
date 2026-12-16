"""The piano cover: which notes are kept, how they are played, and the real model.

The note bookkeeping runs everywhere. Playing needs tinysoundfont and the
soundfont, and the arrangement needs the Pop2Piano snapshot; neither file is
committed, so those tests run where they are (the image bakes both in) and are
skipped elsewhere. Locally, point `PITCH_PIANO_SOUNDFONT_PATH` and
`PITCH_PIANO_MODEL_PATH` at copies to run them too.
"""

from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from pitch.piano import SAMPLE_RATE, Note, Pianist, PianoUnavailable, fit_to, render, untangle


def soundfont() -> Path | None:
    candidate = Path(os.environ.get("PITCH_PIANO_SOUNDFONT_PATH") or "/models/piano.sf2")
    return candidate if candidate.is_file() else None


def snapshot() -> Path | None:
    candidate = Path(os.environ.get("PITCH_PIANO_MODEL_PATH") or "/models/pop2piano")
    return candidate if (candidate / "config.json").is_file() else None


def has(module: str) -> bool:
    try:
        __import__(module)
    except ImportError:
        return False
    return True


needs_soundfont = pytest.mark.skipif(
    soundfont() is None or not has("tinysoundfont"), reason="the piano soundfont is not on this machine"
)
needs_model = pytest.mark.skipif(
    snapshot() is None or soundfont() is None or not has("transformers"),
    reason="the Pop2Piano snapshot is not on this machine",
)


def midi_note(start: float, end: float, pitch: int = 60, velocity: int = 77) -> SimpleNamespace:
    """What pretty_midi hands back, without needing pretty_midi."""
    return SimpleNamespace(start=start, end=end, pitch=pitch, velocity=velocity)


def test_notes_past_the_end_are_dropped_and_the_last_ones_cut_at_it() -> None:
    notes = fit_to(
        [
            midi_note(9.0, 9.5, pitch=64),
            midi_note(1.0, 2.0, pitch=60),
            midi_note(9.8, 11.0, pitch=67),  # rings past the end: cut
            midi_note(9.97, 10.5, pitch=72),  # starts in the last 50 ms: dropped
            midi_note(10.5, 11.0, pitch=72),  # the model's extrapolated window: dropped
        ],
        seconds=10.0,
    )
    assert notes == [
        Note(1.0, 2.0, 60, 77),
        Note(9.0, 9.5, 64, 77),
        Note(9.8, 10.0, 67, 77),
    ]


def test_a_key_struck_again_while_held_ends_the_first_note_there() -> None:
    notes = untangle(
        [
            Note(0.5, 1.0, 60, 90),  # struck again while the first still rings
            Note(0.1, 0.6, 60, 80),
            Note(0.2, 2.0, 64, 70),  # another key: untouched
            Note(1.5, 1.8, 60, 70),  # after the others have ended: untouched
        ]
    )
    assert notes == [
        Note(0.1, 0.5, 60, 80),
        Note(0.2, 2.0, 64, 70),
        Note(0.5, 1.0, 60, 90),
        Note(1.5, 1.8, 60, 70),
    ]


def test_switched_off_says_so_without_loading_anything() -> None:
    with pytest.raises(PianoUnavailable, match="switched off"):
        Pianist.load("", "/models/piano.sf2", "composer7", "cpu")


@pytest.mark.skipif(not has("essentia"), reason="the piano's libraries are not installed here")
def test_missing_files_say_which_without_loading_anything(tmp_path: Path) -> None:
    with pytest.raises(PianoUnavailable, match="no Pop2Piano model at /nowhere"):
        Pianist.load("/nowhere", "/models/piano.sf2", "composer7", "cpu")
    with pytest.raises(PianoUnavailable, match="no soundfont at /nowhere.sf2"):
        Pianist.load(str(tmp_path), "/nowhere.sf2", "composer7", "cpu")


@needs_soundfont
def test_a_note_sounds_while_it_is_held_and_the_length_is_exact() -> None:
    path = soundfont()
    assert path is not None
    frames = int(2.0 * SAMPLE_RATE) + 17
    out = render([Note(0.5, 1.0, 60, 100)], path.read_bytes(), frames)
    assert out.shape == (frames, 2)
    assert out.dtype == np.float32
    before = out[: int(0.45 * SAMPLE_RATE)]
    held = out[int(0.55 * SAMPLE_RATE) : int(0.95 * SAMPLE_RATE)]
    assert float(np.max(np.abs(before))) == 0.0
    assert float(np.sqrt(np.mean(held**2))) > 0.005


@needs_soundfont
def test_a_note_struck_again_sounds_its_whole_length_and_no_longer() -> None:
    """Every note sounds from its start to its end, also when a key is struck twice.

    tinysoundfont releases a key's oldest voice on a note-off, so without
    untangling two voices ring on one key and, when a short repeat sits inside
    a long note, the repeat's voice rings on to the long note's end.
    """
    path = soundfont()
    assert path is not None
    font = path.read_bytes()
    frames = int(1.2 * SAMPLE_RATE)
    late = slice(int(0.7 * SAMPLE_RATE), int(0.95 * SAMPLE_RATE))

    def level(notes: list[Note]) -> float:
        return float(np.sqrt(np.mean(render(notes, font, frames)[late] ** 2)))

    alone = level([Note(0.5, 1.0, 60, 100)])
    assert level([Note(0.1, 0.6, 60, 100), Note(0.5, 1.0, 60, 100)]) > 0.5 * alone
    # The repeat ends at 0.5 s; nothing of that key is held after it.
    assert level([Note(0.1, 1.0, 60, 100), Note(0.3, 0.5, 60, 100)]) < 0.1 * alone


@needs_soundfont
def test_no_notes_is_silence_of_the_asked_length() -> None:
    path = soundfont()
    assert path is not None
    out = render([], path.read_bytes(), 1234)
    assert out.shape == (1234, 2)
    assert not out.any()


@needs_model
def test_the_real_model_arranges_a_beat_into_notes_inside_the_song() -> None:
    model, font = snapshot(), soundfont()
    assert model is not None and font is not None
    pianist = Pianist.load(str(model), str(font), "composer7", "cpu")
    # Twelve seconds of a C major chord struck on every beat at 120 bpm.
    seconds = 12.0
    times = np.arange(int(seconds * SAMPLE_RATE), dtype=np.float32) / SAMPLE_RATE
    envelope = np.exp(-8.0 * (times % 0.5))
    chord = sum(np.sin(2 * np.pi * hz * times) for hz in (261.63, 329.63, 392.0))
    pcm = (0.2 * envelope * chord).astype(np.float32)

    notes = pianist.notes(pcm)
    assert notes, "a steady chord on the beat should give the model something to play"
    assert all(0.0 <= note.start < note.end <= seconds for note in notes)

    out = pianist.cover(pcm)
    assert out.shape == (len(pcm), 2)
    assert float(np.sqrt(np.mean(out**2))) > 0.001


@needs_model
def test_an_unknown_composer_is_refused_with_the_known_ones() -> None:
    model, font = snapshot(), soundfont()
    assert model is not None and font is not None
    with pytest.raises(PianoUnavailable, match="composer7"):
        Pianist.load(str(model), str(font), "composer99", "cpu")
