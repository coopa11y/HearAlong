FROM docker.io/library/python:3.15.3-alpine3.24@sha256:8dd93c7c85ffa0a934cdbc771f47a0ed90866abb0a0a06ecc3a158764db1d9f1
ARG VERSION=1.2.0-rc.1
LABEL org.opencontainers.image.version="${VERSION}"

COPY ops/preparation/policy-wheels-linux-amd64-cp315.lock /tmp/policy-requirements.lock
RUN apk upgrade --no-cache \
    && apk add --no-cache 'sqlite-libs>=3.54.1-r0' \
    && python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r /tmp/policy-requirements.lock \
    && python -m pip check \
    && rm /tmp/policy-requirements.lock \
    && python -m pip uninstall --yes pip \
    && install -d -o 1000 -g 1000 -m 0700 /state /secrets /arr-search /arr-settings /arr-active /search-requests \
    && install -d -m 0755 /opt/companion-engine
COPY ops/preparation/engine-revision.txt /opt/companion-engine/ENGINE_ORIGIN_COMMIT
COPY ops/preparation/arr_client.py ops/preparation/decoder_client.py ops/preparation/ending_policy.py ops/preparation/job_staging.py ops/preparation/monitor.py ops/preparation/path_safety.py ops/preparation/prepare.py ops/preparation/probe_contract.py ops/preparation/aligned_artifacts.py ops/preparation/alignment_validation.py ops/preparation/preparation_errors.py /opt/hearalong/
COPY LICENSE ATTRIBUTION.md /licenses/hearalong/
COPY ops/preparation/arr_topology.py ops/preparation/companion_search.py ops/preparation/search_journal.py ops/preparation/arr_preview.py ops/preparation/arr_catalog.py ops/preparation/arr_inventory.py /opt/hearalong/
COPY ops/preparation/inventory_sweep.py ops/preparation/controller_service.py /opt/hearalong/
COPY ops/preparation/library_links.py ops/preparation/library_link_plan.py /opt/hearalong/
COPY ops/preparation/arr_settings.py ops/preparation/arr_connection_test.py /opt/hearalong/
COPY ops/preparation/arr_sync.py ops/preparation/arr_sync_api.py ops/preparation/arr_sync_journal.py ops/preparation/arr_sync_plan.py /opt/hearalong/
COPY ops/preparation/arr_catalog_stream.py /opt/hearalong/
COPY ops/preparation/preparation_retry.py ops/preparation/preparation_track.py /opt/hearalong/
COPY packages/shared/src/language-aliases.json /opt/hearalong/
COPY ops/preparation/preparation_config.py /opt/hearalong/
COPY ops/preparation/preparation_mappings.py /opt/hearalong/
COPY ops/preparation/output_budget.py /opt/hearalong/
COPY ops/preparation/plugin_runtime.py /opt/hearalong/
COPY packages/shared/src/plugin-policy.schema.json /opt/hearalong/
COPY packages/shared/src/track-markers.json /opt/hearalong/
COPY packages/shared/src/preparation-engine-revisions.json /opt/hearalong/
COPY ops/preparation/ready_index.py /opt/hearalong/
COPY ops/preparation/preparation_plan.py /opt/hearalong/
COPY ops/preparation/ui_search_requests.py ops/preparation/imported_pairs.py /opt/hearalong/
COPY ops/preparation/schedule_*.py ops/preparation/search_schedule.py /opt/hearalong/
ENV HEARALONG_CONTROLLER_ONLY=1 \
    HEARALONG_MONITOR_STATE=/state/automation.json \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
USER 1000:1000
ENTRYPOINT ["python", "/opt/hearalong/monitor.py"]
