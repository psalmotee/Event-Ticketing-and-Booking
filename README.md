# Event Ticketing and Booking Platform

A full-stack event ticketing platform that allows organizers to publish events, attendees to discover and book tickets, and staff to verify admissions using signed per-ticket QR codes.

The project progresses through twelve implementation stages. Builds 1–9 follow the course capstone milestones; Build 10 adds cross-role workflow polish; Build 11 adds Turso cloud persistence and Render deployment readiness; and Build 12 adds individual ticket management, secure ticket sharing, PDF ticket downloads, attendee reassignment history, and responsive mobile navigation.

## Live Demo & Media

- **Live URL:** https://event-ticketing-and-booking.onrender.com
- **Demo Video:** [Watch walkthrough video]([docs/media/demo-video/event-ticketing-and-booking.mp4](https://drive.google.com/file/d/1b4kEg6mTIL7l-ls5zRDUOcgli42jm4ts/view?usp=sharing))

### Screenshots

| View | Preview |
|---|---|
| Event Discovery | ![Event Discovery](docs/media/screenshot/Event-discovery.png) |
| My Tickets | ![My Tickets](docs/media/screenshot/My-Tickets.png) |
| Individual QR & Sharing | ![My Tickets](docs/media/screenshot/Individual-QR-&-Sharing.png) |
| QR Check-in Code | ![Staff Check-in](docs/media/screenshot/QR-Check-in.png) |
| Waitlist Page| ![My Tickets](docs/media/screenshot/Waitlist.png) |
| Organizer Page | ![My Tickets](docs/media/screenshot/organizer-page.png) |
| Staff Page | ![My Tickets](docs/media/screenshot/Staff-page.png) |
| Mobile Sidebar | ![My Tickets](docs/media/screenshot/Mobile-Sidebar.jpg) |

## Table of Contents

- [Live Demo & Media](#live-demo--media)
- [Overview](#overview)
- [Key Features](#key-features)
- [Technology Stack](#technology-stack)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Deploying on Render & Turso](#deploying-on-render--turso)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [Build Progress](#build-progress)
  - [Build 1: Domain Core](#build-1-domain-core)
  - [Build 2: Search and Testing](#build-2-search-and-testing)
  - [Build 3: Architecture and State](#build-3-architecture-and-state)
  - [Build 4: REST API](#build-4-rest-api)
  - [Build 5: SQLite and Overselling](#build-5-sqlite-and-overselling)
  - [Build 6: Frontend](#build-6-frontend)
  - [Build 7: Authentication and Roles](#build-7-authentication-and-roles)
  - [Build 8: Refunds and Waitlists](#build-8-refunds-and-waitlists)
  - [Build 9: QR Check-in and Security](#build-9-qr-check-in-and-security)
  - [Build 10: Integrated Workflows](#build-10-integrated-workflows)
  - [Build 11: Turso Persistence & Waitlist Recovery](#build-11-turso-persistence--waitlist-recovery)
  - [Build 12: Individual Tickets, Sharing, PDF & Responsive Nav](#build-12-individual-tickets-sharing-pdf--responsive-nav)
- [User Roles](#user-roles)
- [Project Structure](#project-structure)
- [Testing](#testing)
- [Security Notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [Documentation](#documentation)

## Overview

The application separates domain rules, services, repositories, HTTP routing, and browser UI code. It supports local SQLite (`node:sqlite`) by default, remote Turso (`@libsql/client`) for hosted deployments, and an in-memory repository for isolated testing.

The three main concurrency and lifecycle challenges implemented by the system are:

1. **Overselling:** only one request may reserve the final seat.
2. **Refund and cancellation handling:** seat inventory is released once and refunds follow the event date policy.
3. **Waitlists:** sold-out capacity is offered to the longest-waiting attendee for a limited period, with waitlist entries and offers persisted across restarts.

Payments are simulated. No real payment provider or money transfer is involved.

## Key Features

- Event creation, editing, publishing, search, filtering, and sorting
- Ticket tiers with capacity and price management
- Atomic ticket reservation and oversell protection
- Mock checkout and configurable payment outcomes
- Partial or full booking cancellation with database-time refund calculations
- Persistent FIFO waitlist entries, timed waitlist offers, and automatic seat handoff
- Individual ticket generation per booking with unique codes and independent check-in state
- Signed HMAC-SHA256 QR codes and atomic staff check-in (duplicate and wrong-event rejection)
- Secure shareable public ticket view (`/shared-ticket.html`) without exposing internal IDs
- Printable PDF ticket download (`pdfkit`) with embedded QR code
- Attendee assignment and reassignment with recorded change history
- Signup and login for attendees, organizers, and staff with HS256 bearer tokens
- Role-aware responsive navigation with a mobile slide-over sidebar and bell-icon notification center
- Optional Turso (`@libsql/client`) cloud persistence alongside local SQLite (`node:sqlite`)
- Security headers, rate limiting, and GitHub Actions CI

## Technology Stack

| Area | Technology |
|---|---|
| Runtime | Node.js 22.13 or newer |
| Backend | Native Node.js HTTP server and ES modules |
| Frontend | HTML, CSS, and browser JavaScript |
| Database | SQLite (`node:sqlite`) locally / Turso (`@libsql/client`) when hosted |
| Authentication | HS256 signed bearer tokens and scrypt password hashing |
| QR & PDF | `qrcode`, `pdfkit`, and HMAC-SHA256 ticket tokens |
| Testing | Node.js built-in test runner (`node --test`) |
| Hosting | Render Web Service + Turso libSQL |
| CI | GitHub Actions |

No frontend framework is required.

## Prerequisites

Install:

- Node.js 22.13 or newer
- npm
- Git

Verify the installation:

```bash
node --version
npm --version
```

## Quick Start

1. Clone the repository:

```bash
git clone https://github.com/psalmotee/Event-Ticketing-and-Booking.git
cd Event-Ticketing-and-Booking
```

2. Install dependencies:

```bash
npm install
```

3. Create a local environment file:

```bash
# Windows PowerShell
New-Item .env
```

Add private values for `JWT_SECRET` and `TICKET_SECRET` using the format in [Environment Variables](#environment-variables).

4. Seed the local SQLite database:

```bash
npm run seed
```

5. Start the server:

```bash
npm start
```

6. Open:

- Main site: http://localhost:3000/
- Login: http://localhost:3000/login.html
- Signup: http://localhost:3000/signup.html
- Organizer dashboard: http://localhost:3000/organizer.html
- Attendee tickets: http://localhost:3000/tickets.html
- Shared ticket view: http://localhost:3000/shared-ticket.html
- Waitlist: http://localhost:3000/waitlist.html
- Staff check-in: http://localhost:3000/checkin.html

The local SQLite database is stored in `data/events.db` (or the path set in `DATABASE_PATH`). To recreate the local database, stop the server and delete `data/events.db`.

## Deploying on Render & Turso

Because the backend runs a persistent `node:http` server with a background maintenance timer and SQLite storage, free ephemeral-disk hosts wipe local `data/events.db` files on sleep or redeploy. When `TURSO_DATABASE_URL` is configured, the server automatically uses `TursoRepository` (`@libsql/client`) so events, tiers, users, bookings, individual tickets, waitlists, and notifications persist across sleeps and redeploys.

1. Create a database on [Turso](https://turso.tech/) and generate a **Read & Write** auth token.
2. Create a **Node Web Service** on [Render](https://render.com/) connected to your GitHub repository:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Add `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `JWT_SECRET`, and `TICKET_SECRET` under **Environment Variables** in Render (`PORT` is injected automatically by Render).
4. Optionally run `npm run seed` locally once with `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` set to populate initial sample events.

## Environment Variables

| Variable | Required | Purpose |
|---|---:|---|
| `JWT_SECRET` | Yes | Signs and verifies login bearer tokens |
| `TICKET_SECRET` | Yes | Signs and verifies QR ticket tokens |
| `PORT` | No | HTTP port; defaults to `3000` |
| `DATABASE_PATH` | No | Local SQLite database path; defaults to `data/events.db` |
| `TURSO_DATABASE_URL` | No | Turso libSQL URL (`libsql://...`); switches persistence from local SQLite to Turso |
| `TURSO_AUTH_TOKEN` | No | Turso authentication token (required when connecting to a remote Turso database) |

Generate two independent private secrets:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Example `.env`:

```dotenv
PORT=3000
JWT_SECRET=replace-with-a-long-random-private-value
TICKET_SECRET=replace-with-a-different-long-random-private-value
DATABASE_PATH=data/events.db
# Optional for hosted/Turso mode:
# TURSO_DATABASE_URL=libsql://your-db-name.turso.io
# TURSO_AUTH_TOKEN=your-turso-auth-token
```

Never commit real secrets or `.env` files.

## Available Scripts

| Command | Description |
|---|---|
| `npm start` | Start the HTTP server |
| `npm test` | Run the complete automated test suite |
| `npm run build` | Run the server syntax check |
| `npm run demo` | Run the terminal domain demonstration |
| `npm run benchmark` | Compare linear and indexed booking lookup |
| `npm run seed` | Insert sample published events (SQLite or Turso) |
| `npm run oversell` | Demonstrate the last-ticket concurrency behavior |

## Build Progress

### Build 1: Domain Core

Build 1 establishes the pure domain model used by later builds:

- Event and ticket-tier models
- Whole-cent monetary values
- Booking validation and capacity checks
- Booking references and identifiers
- FIFO waitlist queue
- Domain error codes such as `SOLD_OUT`
- `Map`-based booking lookup
- A terminal demo and lookup benchmark

Run:

```bash
npm run demo
npm run benchmark
```

### Build 2: Search and Testing

Build 2 introduces reusable search and sorting behavior:

- Search events by text and location
- Filter by date and price
- Sort events by date or price
- A custom merge-sort implementation
- Stable comparator behavior
- Pure functions and acceptance-focused tests

Run:

```bash
npm test
```

### Build 3: Architecture and State

Build 3 introduces a maintainable application structure:

- Domain, service, repository, HTTP, and UI boundaries
- Booking state transitions
- Static file serving
- Health endpoint
- Router and request/response separation
- Architecture documentation

Health check:

```bash
curl http://localhost:3000/health
```

### Build 4: REST API

Build 4 provides the first complete in-memory API:

- Create and publish events
- Add and update ticket tiers
- Search published events
- Create and pay bookings
- Cancel bookings
- Mock payment processing
- Structured API error responses

The server remains in memory unless the SQLite or Turso repository is selected.

### Build 5: SQLite and Overselling

Build 5 persists application state and fixes the final-seat race:

- SQLite schema with primary, foreign-key, unique, and check constraints
- Parameterized SQL
- Persistent events, tiers, users, bookings, and waitlists
- Atomic conditional inventory updates
- One successful request and 49 `SOLD_OUT` responses in a last-seat race

Demonstrate:

```bash
npm run seed
npm start
```

Then, in another terminal:

```bash
npm run oversell
```

### Build 6: Frontend

Build 6 creates the browser experience in plain HTML, CSS, and JavaScript:

- Event discovery and filtering
- Event detail pages
- Ticket-tier selection
- Mock checkout
- Responsive and accessible UI patterns
- ES-module organization

### Build 7: Authentication and Roles

Build 7 connects authentication and protected workflows:

- Account signup and login
- Password hashing
- Signed, expiring bearer tokens
- Attendee, organizer, and staff roles
- Role and ownership guards
- Organizer-only event management
- Attendee-only private booking access

### Build 8: Refunds and Waitlists

Build 8 implements lifecycle policies and maintenance behavior:

- Database-time refund policy
- Refund preview calculation
- Compare-and-set cancellation
- Partial ticket cancellation
- FIFO waitlist entries
- Timed waitlist offers
- Offer acceptance and expiration
- Unpaid booking expiration
- Controllable clock support for deterministic tests

### Build 9: QR Check-in and Security

Build 9 completes admission and operational security:

- Signed QR tokens for paid tickets
- Staff-only check-in
- Forged-ticket rejection
- Wrong-event rejection
- Cancelled/refunded-ticket rejection
- Duplicate and simultaneous scan protection
- Security headers
- Login and check-in rate limits
- Automated tests in GitHub Actions

### Build 10: Integrated Workflows

Build 10 provides cross-role integration and usability improvements:

- Role-aware navigation and account display
- Dialog-based event and ticket-tier creation
- Organizer event, tier, booking, and notification actions
- Attendee booking, refund, ticket, and waitlist actions
- Database-time refund previews
- Staff QR/code admission workflow
- Notification read and unread behavior
- Mock payment and checkout improvements

### Build 11: Turso Persistence & Waitlist Recovery

Build 11 prepares the app for free cloud hosting on Render with persistent state:

- Optional `TursoRepository` (`@libsql/client`) with serialized write transactions
- Shared SQL helpers (`src/repositories/sqlShared.js`) and repository factory (`src/repositories/factory.js`)
- Local `node:sqlite` preserved as the zero-config offline default
- Persistent `waitlist_entries` (including `requested_quantity`) and `waitlist_offers` across restarts
- Rebuilt FIFO waitlist queues on startup and atomic seat release when declining offers
- `"engines": { "node": ">=22.13.0" }` for Render compatibility

### Build 12: Individual Tickets, Sharing, PDF & Responsive Nav

Build 12 upgrades ticket management, sharing, and mobile navigation:

- Independent persisted tickets per booking (`tickets` and `ticket_attendee_history` tables)
- Unique per-ticket codes, QR codes, and per-ticket atomic staff check-in
- Secure public ticket sharing links (`/shared-ticket.html`)
- PDF ticket export (`src/lib/ticketPdf.js` with `pdfkit`)
- Optional attendee assignment/reassignment with change history on paid, unchecked tickets
- Responsive single-column booking summaries and auto-fit ticket grids in My Tickets
- Responsive mobile slide-over sidebar (with close button, backdrop, outside-click dismissal, and compact spacing) and bell-icon notification toggle

## User Roles

| Role | Permissions |
|---|---|
| Attendee | Browse events, book and pay, cancel, join waitlists, manage/share/download individual tickets, and reassign attendees |
| Organizer | Create and edit events and tiers, publish events, and view owned event bookings |
| Staff | Check in admitted individual tickets by QR/code and review staff check-in records |

Private resources are protected with bearer authentication and server-side role or ownership checks.

## Project Structure

```text
src/
  domain/         Pure domain rules and state models
  services/       Application and business workflows
  repositories/   SQLite, Turso, shared SQL helpers, factory, and in-memory data access
  db/             SQLite / Turso connections and schema
  http/           Router, guards, app, and server security
  routes/         Authentication routes
  lib/            Tokens, PDF generation, payment mock, clock, and rate limits
  jobs/           Maintenance and expiration jobs

public/
  css/            Application styles and responsive mobile sidebar rules
  js/             Browser modules, navigation/bell icon, and page controllers
  *.html          Role-specific and shared-ticket browser pages

scripts/          Demo, seed, benchmark, and oversell tools
test/             Automated Node.js tests (including Turso & waitlist persistence tests)
docs/             Milestones, API examples, architecture, security notes, and AI log
.github/workflows/ Continuous integration configuration
```

## Testing

Run all tests:

```bash
npm test
```

Run a syntax/build check:

```bash
npm run build
```

The suite covers:

- Search and sorting
- Booking state transitions
- API behavior
- Authentication and authorization
- SQLite and Turso overselling protection
- Turso restart recovery and waitlist/offer persistence
- Refund and waitlist behavior
- Individual ticket generation, sharing, PDF download, and attendee reassignment
- Duplicate and simultaneous per-ticket check-in
- Maintenance and expiration behavior

On every push and pull request, GitHub Actions runs the test suite.

## Security Notes

- Store real secrets outside source control.
- Use separate `JWT_SECRET` and `TICKET_SECRET` values.
- Never place names or email addresses in QR payloads.
- Share tokens are unpredictable random values that do not expose internal ticket IDs.
- The server uses parameterized SQL and atomic updates.
- QR signatures are verified with constant-time comparison.
- Browser responses include security headers.
- Login and check-in attempts are rate-limited.
- Cancelled, refunded, forged, wrong-event, and reused tickets are rejected.

See [docs/security-checklist.md](docs/security-checklist.md) for the security review checklist.

## Troubleshooting

| Problem | Resolution |
|---|---|
| `node` is not recognized | Install Node.js 22.13 or newer and reopen the terminal |
| `JWT_SECRET is required` | Add `JWT_SECRET` to `.env` or the process environment |
| `TICKET_SECRET is required` | Add `TICKET_SECRET` to `.env` or the process environment |
| `TURSO_DATABASE_URL` connection fails | Verify the `libsql://...` URL and `TURSO_AUTH_TOKEN` (Read & Write) |
| Port 3000 is already in use | Set `PORT=3001` in `.env` or stop the process using port 3000 |
| Database contains old or inconsistent data | Stop the server and remove `data/events.db` |
| Module or dependency error | Run `npm install` again from the project root |
| Browser displays stale UI | Refresh with cache disabled or close and reopen the page |

## Documentation

- [Course milestones](docs/milestones.md)
- [User stories](docs/user-stories.md)
- [API examples](docs/api-examples.md)
- [Architecture notes](docs/architecture.md)
- [Security checklist](docs/security-checklist.md)
- [AI development log](docs/ai-log.md)
