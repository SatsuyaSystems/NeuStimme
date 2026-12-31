"""Remove only known model files, never a user-supplied path or a directory tree."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def remove_files(paths):
    paths = list(paths)
    # Check the whole set before removing any file. In particular, never follow
    # a linked model folder or Windows junction into a different installation.
    for path in paths:
        relative = path.relative_to(ROOT)
        if '..' in relative.parts or relative.parts[0] not in ('models', 'runtime'):
            raise ValueError('Unexpected model path')
        current = ROOT
        for part in relative.parts:
            current /= part
            if current.is_symlink() or (hasattr(current, 'is_junction') and current.is_junction()):
                raise ValueError('Linked model path')
        if path.exists() and not path.is_file():
            raise ValueError('Unexpected model file')
    for path in paths:
        path.unlink(missing_ok=True)
