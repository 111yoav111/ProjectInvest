"""ProjectInvest backend: local portfolio API + data tools for the Claude Code advisor."""
__version__ = "0.1.0"

import sys as _sys

if _sys.platform == "win32":        # before any HTTPS client loads: trust Windows' own roots too (certs.py)
    from .certs import use_windows_roots as _use_windows_roots
    _use_windows_roots()
