# nogy-worker

One image. `WORKER_MODE` is `all`, `email`, or `notification`.

`email` delivers `EMAIL_DELIVERY` jobs. `notification` turns `DomainEvent` rows into those jobs. Job leases and event leases are separate owner tokens.

The notification resolvers and email layout files under `src/domains` and `src/platform/email` are the minimum copy from `nogy-core`. This package does not import Core `dist/`.

Uses the same database login as core. SMTP passwords stay in the environment or `InstanceSettings`, not in job payloads.

## License

See the [nogy Community License](LICENSE.md). For commercial licensing enquiries, email NogyLabs Ltd at [licensing@nogylabs.com](mailto:licensing@nogylabs.com).
