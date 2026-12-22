"""Resolve output directories component-by-component without following links."""

import os
import uuid
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def open_parent(target: Path, create: bool = False, *, directory_mode: int = 0o750):
    target = target.absolute()
    if ".." in target.parts or not target.name:
        raise ValueError("Invalid worker output path.")
    if os.name != "posix":
        for folder in reversed(target.parents):
            if folder.is_symlink():
                raise ValueError("Worker output parent is a symbolic link.")
            if create:
                folder.mkdir(mode=directory_mode, exist_ok=True)
        yield None
        return
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    descriptor = os.open(target.anchor, flags)
    try:
        for component in target.parts[1:-1]:
            if create:
                try:
                    os.mkdir(component, directory_mode, dir_fd=descriptor)
                except FileExistsError:
                    pass
            child = os.open(component, flags, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        yield descriptor
    finally:
        os.close(descriptor)


def atomic_write(target: Path, mode: str, write, permissions: int = 0o640) -> None:
    with open_parent(target, create=True) as directory:
        temp = f".{target.name}.{uuid.uuid4().hex}.partial"
        source = temp if directory is not None else str(target.with_name(temp))
        dest = target.name if directory is not None else str(target)
        descriptor = os.open(
            source, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), permissions, dir_fd=directory
        )
        try:
            with os.fdopen(descriptor, mode, **({"encoding": "utf-8"} if mode == "w" else {})) as handle:
                write(handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(source, dest, src_dir_fd=directory, dst_dir_fd=directory)
            if directory is not None:
                os.fsync(directory)
        finally:
            try:
                os.unlink(source, dir_fd=directory)
            except FileNotFoundError:
                pass


def safe_unlink(target: Path) -> None:
    try:
        with open_parent(target) as directory:
            name = target.name if directory is not None else str(target)
            os.unlink(name, dir_fd=directory)
    except FileNotFoundError:
        pass
