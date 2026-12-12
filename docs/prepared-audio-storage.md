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
