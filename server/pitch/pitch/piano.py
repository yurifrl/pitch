"""A piano cover of a song: Pop2Piano writes the notes, a soundfont plays them.

Pop2Piano (`sweetcocoa/pop2piano`, arXiv 2211.00895) reads the whole mix and writes a piano
arrangement as MIDI on the song's own clock: a note at t seconds belongs at t
seconds in the audio. The notes are then played by an upright piano soundfont
(UprightPianoKW, CC0) through tinysoundfont, a small C synth with wheels, so
the image needs no system synthesizer. Both the weights and the soundfont are
fetched when the image is built and read from local paths here; nothing is
downloaded at runtime.

The heavy imports (transformers, essentia through the processor, tinysoundfont)
happen in `Pianist.load`, not at module import: on a platform without them
(linux aarch64 has no essentia) the service still starts and serves /pitch.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from importlib.util import find_spec
from pathlib import Path
from typing import Any, Iterable

import numpy as np

SAMPLE_RATE = 44100
"""The rate the processor's beat tracker (essentia) expects, and the MP3's."""

MODEL_NAME = "pop2piano"

LAST_NOTE_MARGIN_SECONDS = 0.05
"""Notes starting this close to the end, or past it, are dropped: the model
extrapolates its last beat window beyond the song."""


GENERATE_BATCH = 16
"""Two-bar segments the model arranges at a time; bounds memory, not output."""


class PianoUnavailable(RuntimeError):
    """The piano model cannot run here; the message says why."""


class PianoError(RuntimeError):
    """This song could not be arranged (the processor found nothing to work with)."""


@dataclass(frozen=True)
class Note:
    start: float
    end: float
    pitch: int
    velocity: int


def fit_to(notes: Iterable[Any], seconds: float) -> list[Note]:
    """The notes that belong inside a song `seconds` long, cut at its end.

    Takes anything with `start`, `end`, `pitch` and `velocity`, as
    pretty_midi's notes have.
    """
    kept = [
        Note(float(note.start), min(float(note.end), seconds), int(note.pitch), int(note.velocity))
        for note in notes
        if note.start < seconds - LAST_NOTE_MARGIN_SECONDS
    ]
    return sorted(kept, key=lambda note: (note.start, note.pitch))


def untangle(notes: Iterable[Note]) -> list[Note]:
    """The notes with no key struck again while it is still held.

    A synth has one key per pitch: when the model holds a note and strikes the
    same pitch again before it ends, the first note's release would silence the
    second. The earlier note is ended where the later one begins instead, so
    every note sounds its whole length.
    """
    ordered = sorted(notes, key=lambda note: (note.start, note.pitch))
    held: dict[int, int] = {}
    out: list[Note] = []
    for note in ordered:
        previous = held.get(note.pitch)
        if previous is not None and out[previous].end > note.start:
            out[previous] = replace(out[previous], end=note.start)
        held[note.pitch] = len(out)
        out.append(note)
    return out


def render(notes: Iterable[Note], soundfont: bytes, frames: int) -> np.ndarray:
    """`frames` stereo float32 samples at SAMPLE_RATE of the notes on a piano.

    A synth per call, so no state lingers from one song to the next; loading
    the font from memory takes a fraction of a second next to the model.
    The output is not clipped; the loudness pass after this decides the level.
    """
    import tinysoundfont

    events: list[tuple[float, int, int, int]] = []
    for note in untangle(notes):
        events.append((note.start, 1, note.pitch, note.velocity))
        events.append((note.end, 0, note.pitch, 0))
    # At the same instant a note ends before the next one starts, so a repeated
    # key is struck again instead of being cut by its own release.
    events.sort(key=lambda event: (event[0], event[1]))

    synth = tinysoundfont.Synth(samplerate=SAMPLE_RATE, gain=0)
    font = synth.sfload(soundfont)
    synth.program_select(0, font, 0, 0)
    out = np.zeros((frames, 2), dtype=np.float32)
    position = 0

    def advance(to: int) -> None:
        nonlocal position
        to = min(to, frames)
        if to > position:
            block = np.frombuffer(synth.generate(to - position), dtype=np.float32)
            out[position:to] = block.reshape(-1, 2)
            position = to

    for at, on, pitch, velocity in events:
        advance(int(round(at * SAMPLE_RATE)))
        if on:
            synth.noteon(0, pitch, velocity)
        else:
            synth.noteoff(0, pitch)
    advance(frames)
    return out


class Pianist:
    """Pop2Piano and the soundfont, loaded once.

    One cover at a time: a song takes a couple of GB and tens of seconds, and
    the service runs them one by one (see `service.py`), so `cover` is not
    meant to be called from several threads at once.
    """

    def __init__(self, processor: Any, model: Any, soundfont: bytes, composer: str, device: Any) -> None:
        self.processor = processor
        self.model = model
        self.soundfont = soundfont
        self.composer = composer
        self.device = device

    @staticmethod
    def load(model_path: str, soundfont_path: str, composer: str, device: str) -> "Pianist":
        """The loaded model, or `PianoUnavailable` saying what is missing."""
        if not model_path or not soundfont_path:
            raise PianoUnavailable("the piano is switched off (no model or soundfont path is set)")
        # Looked up, not imported: cheap, and the clearest reason on linux
        # aarch64, where pyproject leaves these out because essentia has no build.
        missing = [name for name in ("essentia", "transformers", "tinysoundfont") if find_spec(name) is None]
        if missing:
            raise PianoUnavailable(f"the piano's libraries are not installed on this platform: {', '.join(missing)}")
        if not Path(model_path).is_dir():
            raise PianoUnavailable(f"no Pop2Piano model at {model_path}")
        if not Path(soundfont_path).is_file():
            raise PianoUnavailable(f"no soundfont at {soundfont_path}")
        try:
            import tinysoundfont
            import torch
            from transformers import Pop2PianoForConditionalGeneration, Pop2PianoProcessor
            # The processor only says it needs essentia when it is first called.
            import essentia.standard  # noqa: F401
        except ImportError as error:
            raise PianoUnavailable(f"the piano's libraries are not installed here: {error}") from error
        # Anything that goes wrong from here (a damaged or mismatched snapshot,
        # a transformers release that reads it differently, a bad font, a
        # device that is not there) is a missing piano, not a dead service:
        # /pitch must keep working, so the reason is reported instead.
        try:
            processor = Pop2PianoProcessor.from_pretrained(model_path, local_files_only=True)
            model = Pop2PianoForConditionalGeneration.from_pretrained(model_path, local_files_only=True)
            model = model.to(torch.device(device)).eval()
            composers = sorted(model.generation_config.composer_to_feature_token)
            soundfont = Path(soundfont_path).read_bytes()
            # Parsed once here so a bad font is found at startup, not on a song.
            tinysoundfont.Synth(samplerate=SAMPLE_RATE).sfload(soundfont)
        except Exception as error:
            raise PianoUnavailable(f"the piano model did not load: {type(error).__name__}: {error}") from error
        if composer not in composers:
            raise PianoUnavailable(f"unknown composer {composer!r}; the model knows {', '.join(composers)}")
        return Pianist(processor, model, soundfont, composer, device)

    def notes(self, pcm: np.ndarray) -> list[Note]:
        """The arrangement of mono SAMPLE_RATE audio, inside the song's length."""
        import torch

        try:
            inputs = self.processor(audio=pcm, sampling_rate=SAMPLE_RATE, return_tensors="pt")
        except Exception as error:  # the beat tracker and its interpolation, on odd audio
            raise PianoError(f"could not find the song's beats: {error}") from error
        features = inputs["input_features"].to(self.device)
        with torch.inference_mode():
            # In batches of bars rather than the whole song at once: the result
            # is the same token for token (greedy decoding, every bar the same
            # size), but a 10-minute song peaked at 4.1 GB in one batch and at
            # 1.9 GB in these, which is the difference between fitting the pod
            # and not.
            parts = [
                self.model.generate(input_features=features[at : at + GENERATE_BATCH], composer=self.composer)
                for at in range(0, features.shape[0], GENERATE_BATCH)
            ]
        width = max(part.shape[1] for part in parts)
        pad = self.model.generation_config.pad_token_id
        tokens = torch.cat([torch.nn.functional.pad(part, (0, width - part.shape[1]), value=pad) for part in parts])
        midi = self.processor.batch_decode(token_ids=tokens.cpu(), feature_extractor_output=inputs)
        played = (note for instrument in midi["pretty_midi_objects"][0].instruments for note in instrument.notes)
        return fit_to(played, len(pcm) / SAMPLE_RATE)

    def cover(self, pcm: np.ndarray) -> np.ndarray:
        """Mono SAMPLE_RATE audio in, the same number of stereo piano frames out."""
        return render(self.notes(pcm), self.soundfont, len(pcm))
