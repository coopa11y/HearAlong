# Prepared audio storage

With the default Compose setup, Docker stores prepared tracks and their receipts in the `aligned-audio` volume. There’s nothing to configure in HearAlong. Original videos are not changed.

## Use a different disk or share

1. Choose a directory on the host that the preparation worker can write to and HearAlong and its decoder can read.
2. When moving existing storage, stop the containers that use it and copy the prepared tracks and their receipts to the new location. Preserve the directory structure and permissions. Keep the old copy until you verify playback.
3. Set `ALIGNED_AUDIO_PATH` in the Compose project’s `.env` file to the host directory. For example:

   ```dotenv
   ALIGNED_AUDIO_PATH=/srv/hearalong/prepared-audio
   ```

4. Recreate the affected containers through Compose. Leave the paths inside the containers unchanged.

In HearAlong, **Save audio sources** only changes which sources are used for playback. It does not change storage or start preparation.

## Capacity and recovery

**Admin settings → Diagnostics** shows prepared-audio usage and the worker's limit. By default, the worker counts all regular `.mka` and `.json` files under its output volume toward a 32 GiB limit and leaves 512 MiB free on the filesystem. Keep unrelated files elsewhere. The analysis cache and browser cache are separate.

If the worker pauses, follow the reported reason:

- **Byte limit:** increase `HEARALONG_ALIGNED_AUDIO_MAX_BYTES` in Compose's `.env` (for example, `68719476736` for 64 GiB) and recreate the preparation worker. Leave room for the new track and the currently playing generation.
- **Free space:** free disk space outside the prepared library or move the volume using the steps above. Increasing the byte limit does not create more disk space.
- **Recent generations:** wait for the six-hour playback grace period. The worker rechecks older generations during later attempts.

Preparation resumes on an eligible scan. A storage hold does not reject a release or remove the last verified track. Do not delete individual audio files, reports or receipts. New receipts are named `v2-<source digest>.hearalong.json` using the complete canonical filename, including its extension. Existing receipts keep their names when the recorded source matches. Preserve the directory layout, output group and canonical root when moving storage.
