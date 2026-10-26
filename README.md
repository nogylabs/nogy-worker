# nogira-worker

One image. `WORKER_MODE` is `all`, `email`, or `notification`.

`email` delivers `EMAIL_DELIVERY` jobs. `notification` turns `DomainEvent` rows into those jobs. Job leases and event leases are separate owner tokens.

The notification resolvers and email layout files under `src/domains` and `src/platform/email` are the minimum copy from `nogira-core`. This package does not import Core `dist/`.

Database login is `nogira_worker`, not the Core role. SMTP passwords stay in the environment or `InstanceSettings`, not in job payloads.
