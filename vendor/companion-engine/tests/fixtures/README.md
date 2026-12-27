# Recorded speech for timing tests

`speech.ogg` is derived from [Kathleen's CMU Arctic recordings](https://github.com/rhasspy/dataset-voice-kathleen/tree/c51cb971036a127359b43c621f26ca5081eab13e) (CC0 1.0). No private recordings or movie excerpts are needed.

To recreate the audio, take the first 48 WAVs in filename order in that revision's `data/` directory, ending at `arctic_a0026_1592747954.wav`. Average the stereo channels, concatenate, resample from 48 to 16 kHz with SciPy `resample_poly(x, 1, 3)` and save the first 120 seconds using SoundFile's default Ogg Vorbis encoder. Container serial numbers may vary.

The tests construct known timing faults and narration overlays from different portions of this recording. These are repeatable controls, not evidence of accuracy on independently mastered films. Only the engine test target needs this file.
