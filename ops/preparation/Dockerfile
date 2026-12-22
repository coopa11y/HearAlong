ARG ENGINE_VERSION=0.1.0+hearalong.5

FROM cgr.dev/chainguard/wolfi-base:latest@sha256:08fde33c72c0d405d41a7176291e445d12572ce9adc8fe494aa0be6e92f826a5 AS wolfi-base

FROM wolfi-base AS python-runtime
RUN apk upgrade --no-cache \
    && apk add --no-cache 'glibc-2.44>=2.44-r34' python-3.15=3.15.3_git20261218-r0 libgomp libstdc++ libflac libogg libvorbis opus \
    && install -d /usr/local/bin \
    && ln -sf /usr/bin/python3.15 /usr/local/bin/python \
    && python -c 'import ssl; v = tuple(map(int, ssl.OPENSSL_VERSION.split()[1].split("."))); assert v >= (4, 0, 4) and v != (4, 1, 0), ssl.OPENSSL_VERSION'

FROM wolfi-base AS ffmpeg-build
RUN apk upgrade --no-cache \
    && apk add --no-cache 'glibc-2.44>=2.44-r34' build-base nasm pkgconf curl ca-certificates gpg gpg-agent xz gawk
COPY ops/preparation/build-ffmpeg.sh /build-ffmpeg.sh
RUN sh /build-ffmpeg.sh

FROM python-runtime AS dependencies

RUN apk add --no-cache py3.15-pip=26.3-r0 build-base cmake-3 flac-dev libogg-dev libvorbis-dev opus-dev git
COPY ops/preparation/build-libsndfile.sh /build-libsndfile.sh
RUN sh /build-libsndfile.sh
COPY ops/preparation/wheels-linux-amd64-cp315.lock /opt/hearalong/requirements.lock
COPY ops/preparation/policy-wheels-linux-amd64-cp315.lock /opt/hearalong/policy-requirements.lock
COPY ops/preparation/build-wheels-linux-amd64-cp315.lock /opt/hearalong/build-requirements.lock

RUN --mount=type=cache,target=/root/.cache/pip \
    test "$(uname -m)" = "x86_64" && python -m venv --without-pip /opt/venv \
    && python -m venv --without-pip /opt/engine-build \
    && python -m pip --python /opt/venv install --only-binary=:all: --require-hashes -r /opt/hearalong/requirements.lock -r /opt/hearalong/policy-requirements.lock \
    && python -m pip --python /opt/engine-build install --only-binary=:all: --require-hashes -r /opt/hearalong/build-requirements.lock

COPY vendor/companion-engine/pyproject.toml vendor/companion-engine/README.md vendor/companion-engine/LICENSE /opt/companion-engine/
COPY vendor/companion-engine/src /opt/companion-engine/src
COPY ops/preparation/engine-revision.txt /opt/companion-engine/ENGINE_ORIGIN_COMMIT
ARG ENGINE_VERSION
RUN cd /opt/companion-engine \
    && /opt/engine-build/bin/python -m hatchling build -t wheel \
    && python -m pip --python /opt/venv install --no-cache-dir --no-deps --no-index dist/*.whl \
    && python -m pip --python /opt/venv check \
    && /opt/venv/bin/python -c 'import hearalong_companion_engine as engine, sys; from importlib.metadata import version; assert engine.__version__ == version("hearalong-companion-engine") == sys.argv[1]' "${ENGINE_VERSION}"

COPY ops/preparation/verify-native-sndfile.py /verify-native-sndfile.py
RUN /opt/venv/bin/python /verify-native-sndfile.py --install /out/sndfile/libsndfile.so

FROM dependencies AS test-dependencies
COPY ops/preparation/test-wheels-linux-amd64-cp315.lock /opt/hearalong/test-requirements.lock
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes \
    --target /opt/engine-test-python -r /opt/hearalong/test-requirements.lock

FROM python-runtime AS runtime
ARG ENGINE_VERSION
ARG VERSION=1.2.0-rc.1

COPY --from=dependencies /opt/venv /opt/venv
COPY --from=dependencies /opt/companion-engine/ENGINE_ORIGIN_COMMIT /opt/companion-engine/
COPY --from=dependencies /out/sndfile/COPYING /out/sndfile/REVISION /licenses/libsndfile/
COPY vendor/companion-engine/LICENSE /licenses/Companion-Engine-LICENSE
COPY --from=ffmpeg-build /opt/ffmpeg /opt/ffmpeg
ENV PATH=/opt/venv/bin:/opt/ffmpeg/bin:$PATH
RUN install -d -o 1000 -g 1000 /work /state /output /control \
    && install -d -o 1000 -g 1000 -m 0700 /arr-search \
    && ffmpeg -version >/dev/null \
    && hearalong-companion --help >/dev/null

COPY ops/preparation/prepare.py /opt/hearalong/prepare.py
COPY ops/preparation/aligned_artifacts.py ops/preparation/alignment_validation.py ops/preparation/preparation_errors.py ops/preparation/preparation_retry.py /opt/hearalong/
COPY ops/preparation/imported_pairs.py /opt/hearalong/imported_pairs.py
COPY ops/preparation/probe_contract.py /opt/hearalong/probe_contract.py
COPY ops/preparation/path_safety.py /opt/hearalong/path_safety.py
COPY ops/preparation/decoder_client.py /opt/hearalong/decoder_client.py
COPY ops/preparation/job_staging.py /opt/hearalong/job_staging.py
COPY ops/preparation/ending_policy.py /opt/hearalong/ending_policy.py
COPY ops/preparation/ending_titles.py /opt/hearalong/
COPY ops/preparation/preparation_track.py /opt/hearalong/
COPY packages/shared/src/language-aliases.json /opt/hearalong/
COPY ops/preparation/preparation_config.py /opt/hearalong/
COPY ops/preparation/preparation_mappings.py /opt/hearalong/
COPY ops/preparation/output_budget.py /opt/hearalong/
COPY ops/preparation/plugin_runtime.py /opt/hearalong/
COPY packages/shared/src/plugin-policy.schema.json /opt/hearalong/
COPY packages/shared/src/track-markers.json /opt/hearalong/
COPY packages/shared/src/preparation-engine-revisions.json /opt/hearalong/
COPY ops/preparation/monitor.py /opt/hearalong/monitor.py
COPY ops/preparation/ready_index.py /opt/hearalong/
COPY ops/preparation/preparation_plan.py /opt/hearalong/
COPY LICENSE ATTRIBUTION.md /licenses/hearalong/

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TMPDIR=/work/tmp \
    NUMBA_CACHE_DIR=/state/numba \
    XDG_CACHE_HOME=/state/cache \
    MPLCONFIGDIR=/state/matplotlib

WORKDIR /work
USER 1000:1000
HEALTHCHECK NONE
ENTRYPOINT ["python", "/opt/hearalong/preparation_config.py"]
CMD ["devices"]

LABEL org.opencontainers.image.title="HearAlong companion preparation worker" \
      org.opencontainers.image.source="https://github.com/coopa11y/HearAlong" \
      org.opencontainers.image.licenses="GPL-3.0-only AND MIT AND LGPL-2.1-or-later" \
      org.opencontainers.image.version="${VERSION}" \
      io.hearalong.companion-engine.version="${ENGINE_VERSION}"

FROM runtime AS engine-test
# Standalone engine fixtures exercise codecs and mux operations that the
# production audio-only worker deliberately doesn't ship.
USER 0:0
RUN apk add --no-cache ffmpeg-9.1=9.1-r1
USER 1000:1000
COPY --from=test-dependencies /opt/engine-test-python /opt/engine-test-python
# Keep the pytest root above tests/ so its required-test policy is loaded.
COPY vendor/companion-engine/pyproject.toml vendor/companion-engine/conftest.py /engine-checks/
COPY vendor/companion-engine/tests /engine-checks/tests
COPY vendor/companion-engine/tools /engine-checks/tools
ENV PYTHONPATH=/opt/engine-test-python OPENBLAS_NUM_THREADS=2 PATH=/opt/venv/bin:/usr/bin:$PATH
ENTRYPOINT ["python", "-m", "pytest"]
CMD ["-q", "-rs", "-p", "no:cacheprovider", "/engine-checks/tests"]

FROM runtime AS release
