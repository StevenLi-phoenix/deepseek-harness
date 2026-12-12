### Changed
- Container host: `dsh-event` gets the whole server, `DSH_MEM_LIMIT` 8g and `DSH_MEMSWAP_LIMIT` 16g (8 GiB of swap), instead of 5 GiB and 3 GiB of swap.

### Fixed
- The health check reports a global out-of-memory kill inside the project's container, which names the container only in `task_memcg`.
