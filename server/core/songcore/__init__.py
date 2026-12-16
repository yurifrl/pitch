"""The layer under the song's Python services (the note service and the piano).

Only what both of them need, and nothing that knows either one: reading
settings from the environment, the guard that refuses an upload before it is
parsed, reading an upload under its caps, decoding it with ffmpeg, and the
`{"detail": ...}` shape every refusal takes. The services depend on this
package; it depends on neither of them, and they never import each other.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
