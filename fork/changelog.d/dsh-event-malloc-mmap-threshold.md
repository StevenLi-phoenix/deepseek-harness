### Changed
- dsh-event runs with glibc's mmap threshold fixed at 128 KiB (2026-12-12): its main malloc heap held 321 MB beside 161 MB of array buffers, space glibc keeps after large frees; a Linux replay of the pattern went from 128 MB to 7 MB of main heap (`MALLOC_MMAP_THRESHOLD_` in `compose.yaml`, `DSH_MALLOC_MMAP_THRESHOLD`).
