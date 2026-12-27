# Esports Platform

[![CI](https://github.com/sina7843/esports-platform-iran/actions/workflows/ci.yml/badge.svg)](https://github.com/sina7843/esports-platform-iran/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Persian-first platform for running esports tournaments in Iran, from registration and entry fees to
live matches, disputes, rankings and prize payouts.
[راهنمای توسعه به فارسی](docs/DEVELOPMENT.fa.md)

![Home page](docs/images/home.png)

<p>
  <img src="docs/images/events.png" alt="Event list" width="68%">
  <img src="docs/images/events-mobile.png" alt="Event list on a phone" width="26%">
</p>

The screenshots show demo data.

## Highlights

- **A pure competition engine.** Elimination, round robin, groups, Swiss, ladder, multi-lobby and
  record formats, with no clock or database inside. Draws are
  seeded, so each one can be replayed.
- **Results nobody can quietly change.** A result is submitted, confirmed or disputed, then finalized
  in one transaction. Corrections keep every earlier version.
- **Two-person approvals** for sensitive roles, settlements, refunds and payouts, bound to the exact
  target and amount.
- **Scoped permissions.** An organizer's rights end at their own events.
- **Live updates** over SSE and WebSocket, with a polling fallback.

## Stack

Vue 3, TypeScript, Fastify, MongoDB (replica set, transactions), Zod contracts and OpenAPI, Vitest,
Playwright, Docker. A modular monolith in a pnpm workspace:

```
apps/web            Vue 3 interface, Persian (right to left) and English
apps/api            Fastify API, OpenAPI
apps/worker         outbox consumer
packages/contracts  schemas, permissions and state machines shared by all of them
packages/core       domain services
```

## Run it

Needs Docker. For development: Node.js 22.12 or newer and pnpm 11.

```sh
docker compose up -d --build      # web on http://127.0.0.1:8080, API on http://127.0.0.1:3000
```

Running from source, seeding test data and signing in are covered in
[docs/DEVELOPMENT.fa.md](docs/DEVELOPMENT.fa.md) (Persian).

## Checks

```sh
pnpm check        # types, lint, tests (needs MongoDB) and build
pnpm test:e2e     # the main journeys in a real browser
```

## Documentation

| | |
| --- | --- |
| [docs/architecture/overview.md](docs/architecture/overview.md) | How the parts fit together |
| [docs/architecture/competition-engine.md](docs/architecture/competition-engine.md) | Formats, draws and scheduling |
| [docs/architecture/results-integrity-ranking.md](docs/architecture/results-integrity-ranking.md) | Results, disputes and rankings |
| [docs/architecture/security.md](docs/architecture/security.md) | Security model |
| [docs/release/readiness.md](docs/release/readiness.md) | What is accepted and what is missing |

Most documents are in Persian.

## Status

Feature-complete for a private trial, not for public launch. Payments run on test adapters, and an
independent security assessment has not been done.

## License

[MIT](LICENSE)
