"""A piano cover of a song, behind a small HTTP service.

`pianist.py` drives Pop2Piano through transformers and plays its notes on a
soundfont; `encode.py` turns the result into an MP3 as long as the song. The
weights and the soundfont are downloaded at image build time and never live in
this repository. A service of its own, apart from the note service, because
its beat tracker (essentia) has no linux/arm64 build and its libraries double
an image's size: here they cost only this feature.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
