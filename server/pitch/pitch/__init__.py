"""RMVPE pitch estimation and a Pop2Piano piano cover, behind a small HTTP service.

The model code in `rmvpe.py` is a port of Dream-High/RMVPE (Apache-2.0); its
licence sits beside this file. `piano.py` drives Pop2Piano through transformers
and plays its notes on a soundfont. The checkpoints and the soundfont are
downloaded at image build time and never live in this repository.
"""

__all__ = ["__version__"]

__version__ = "0.1.3"
