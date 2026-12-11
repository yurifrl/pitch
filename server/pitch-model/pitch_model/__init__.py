"""RMVPE pitch estimation, behind a small HTTP service.

The model code in `rmvpe.py` is a port of Dream-High/RMVPE (Apache-2.0); its
licence sits beside this file. The checkpoint is downloaded at image build time
and never lives in this repository.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
