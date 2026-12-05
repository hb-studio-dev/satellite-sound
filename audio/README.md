# Satellite audio assets
- long/ and short/: user supplied FLAC samples, 48 kHz mono; renamed to sequential filenames without transcoding.
- ku100.json: horizontal KU100 minimum-phase cepstra and estimated ITD derived from the SADIE Database, University of York (2024), Apache-2.0. Data source: https://zenodo.org/records/12542676 ; see KU100-LICENSE.txt. Derived data (not the original SOFA file).
- st-marys-phase2.flac: OpenAIR, University of York, St Mary's Abbey Reconstruction, phase2 stereo. CC BY 4.0: https://creativecommons.org/licenses/by/4.0/ . Source: https://webfiles.york.ac.uk/OPENAIR/IRs/st-marys-abbey-reconstruction/stereo/phase2_stereo.wav ; 48 kHz/24-bit conversion, removed first 150 ms with 0.5 ms fade-in (remaining duration 19.87 s), FLAC encoding.
