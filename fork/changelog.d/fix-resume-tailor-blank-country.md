### Fixed
- `job_resume_tailor` reads a blank `country` as not given and tailors for the US (2026-12-10): models send `""` for an omitted optional argument, and all 5 country refusals in production on 2026-12-09/10 were `""`, each costing a retry.
