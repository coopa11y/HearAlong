"""Replace the SoundFile wheel's ELF and verify exactly what Linux maps."""

import argparse
import shutil
from hashlib import file_digest
from importlib.util import find_spec
from pathlib import Path


def digest(path: Path) -> str:
    with path.open("rb") as handle:
        return file_digest(handle, "sha256").hexdigest()


def verify(built: str | None) -> None:
    spec = find_spec("_soundfile_data")
    if not spec or not spec.origin:
        raise RuntimeError("SoundFile's bundled native library directory is missing")
    directory = Path(spec.origin).parent
    libraries = list(directory.glob("libsndfile*.so*"))
    if len(libraries) != 1 or libraries[0].is_symlink():
        raise RuntimeError("Expected exactly one SoundFile native library")
    (wheel_library,) = libraries
    checksum = directory / "hearalong-native.sha256"
    if built:
        source = Path(built)
        checksum.write_text(digest(source) + "\n", encoding="ascii")
        shutil.copyfile(source, wheel_library)
    from io import BytesIO

    import soundfile

    mapped = {
        line.split(maxsplit=5)[-1] for line in Path("/proc/self/maps").read_text().splitlines() if "/libsndfile" in line
    }
    if mapped != {str(wheel_library)} or digest(wheel_library) != checksum.read_text(encoding="ascii").strip():
        raise RuntimeError("SoundFile loaded an unexpected native library")
    for container, subtype in (("WAV", "FLOAT"), ("FLAC", "PCM_16")):
        test = BytesIO()
        soundfile.write(test, [0.0, 0.25, -0.25], 16000, format=container, subtype=subtype)
        test.seek(0)
        values, rate = soundfile.read(test)
        assert rate == 16000 and list(values) == [0.0, 0.25, -0.25], container
    print("Patched SoundFile ELF verified; WAV and FLAC round trips passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install")
    verify(parser.parse_args().install)
