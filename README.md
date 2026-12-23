[![Nogy](https://raw.githubusercontent.com/nogylabs/nogy/main/docs/assets/nogy-banner.gif)](https://github.com/nogylabs/nogy)

# Nogy Worker

[![Install with Docker Compose](https://img.shields.io/badge/install-Docker_Compose-1672C4?logo=docker&logoColor=white)](https://github.com/nogylabs/nogy#quick-start)
[![TypeScript](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![nogy Community License](https://img.shields.io/badge/license-nogy_Community-7058A3)](LICENSE.md)
[![Last commit](https://img.shields.io/github/last-commit/nogylabs/nogy-worker)](https://github.com/nogylabs/nogy-worker/commits/main/)

Nogy Worker processes background jobs for Nogy Core. It turns workspace events into notifications and sends queued email so users can keep working while messages are delivered.

**[Install Nogy Community Edition with Docker Compose →](https://github.com/nogylabs/nogy#quick-start)**

The [Nogy installer](https://github.com/nogylabs/nogy) runs the prebuilt API, web UI, worker and MCP server with PostgreSQL. No local build is required.

## Build from source

Use Node.js 22 with npm. If you already have a checkout, start with `npm ci` in the repository root.

```bash
git clone https://github.com/nogylabs/nogy-worker.git
cd nogy-worker
npm ci
npx prisma generate
npm run build
```

The compiled entry point is `dist/main.js`. Run `npm test` to generate the Prisma client, compile the worker and run its tests.

### Run a development worker

Copy [`.env.example`](.env.example) to `.env`. Set `DATABASE_URL` to the same development database used by [Nogy Core](https://github.com/nogylabs/nogy-core) after Core has applied its migrations. Use a test mail server for email delivery.

Choose a `WORKER_MODE` and run `npm start`.

| Mode | Work performed |
| --- | --- |
| `notification` | Turn domain events into delivery jobs. |
| `email` | Send queued email. |
| `portals` | Process portal verification jobs when `PORTAL_CHECK_SOCKET` is set. |
| `all` | Run notification and email jobs, plus portal verification when `PORTAL_CHECK_SOCKET` is set. |

The worker builds independently of the Core build output. SMTP passwords stay in the environment or `InstanceSettings` and are never included in job payloads.

## Build a local Docker image

```bash
docker build -t nogy-worker:local .
```

## License

See the [nogy Community License](LICENSE.md). For commercial licensing enquiries, email NogyLabs Ltd at [licensing@nogylabs.com](mailto:licensing@nogylabs.com).
