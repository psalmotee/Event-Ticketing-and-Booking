# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 1

### Prompt 1: Domain core

- **What I asked:** Create the Build 1 domain modules, demo, and lookup benchmark from `docs/build-1.md`.
- **What came back:** Implemented validation, domain errors, cryptographic ids and references, a linked-list queue, in-memory inventory, and terminal scripts.
- **What was wrong (or "nothing"):** Nothing identified yet, the test passed.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)

- **What I asked:** Implement Build 2 event publishing, summaries, pure search/filter/sort functions, merge sort, and tests from `docs/build-2.md`.
- **What came back:** Added stable merge sort, inventory publishing and summary functions, event search functions, Build 2 tests, and the `npm test` script.
- **What was wrong (or "nothing"):** The legacy Build 1 event shape only had `name`, so the implementation preserves it while validating the new title/city/venue/date shape; no test failures remained after review.

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)

- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)

- **What I asked:** Implement the in-memory REST API for event and tier creation, publishing, event search, booking, mock payment and cancellation, with injected services/repository, curl examples and real-server API tests.
- **What came back:** Added the memory repository, event and booking services, mock payment gateway, API routes and JSON error mapping, API examples, and an integration test covering the main event-to-payment flow.
- **What was wrong (or "nothing"):** The event's internal `Map` of tiers would not serialize as a useful JSON object, so responses were normalized to tier arrays. The prompt did not specify how to request a mock decline, so the API uses `{ "decline": true }`; all 22 tests passed.

## Build 5

### Prompt 1: Build 5 prompt (docs/build-5.md)

- **What I asked:** Add SQLite tables and connection setup, a SQLite repository, an idempotent seed script, persistent server storage, and a 50-request oversell demo without fixing the race yet.
- **What came back:** Added the SQLite schema and repository, switched the server default to SQLite, added seed and oversell scripts, and kept the existing API test isolated with the memory repository.
- **What was wrong (or "nothing"):** The first demo used one in-memory snapshot and showed only one success, so it did not reproduce competing server instances. Separate repository connections against one database exposed the stale absolute `sold` write: all 50 bookings succeeded, representing 99 tickets against capacity 50.

### Prompt 2: Build 5 prompt (docs/build-5.md)

- **What I asked:** Reserve capacity with one conditional atomic SQLite update, return `SOLD_OUT` when it changes no row, and add a 50-request regression test that fails if the fix is removed.
- **What came back:** Added the conditional `sold = sold + ?` update and affected-row check inside the booking transaction, a 50-connection oversell test, and updated the demo to report successful and sold-out requests.
- **What was wrong (or "nothing"):** The initial fix still performed an in-memory availability check before the database update; I removed that duplicate decision so SQLite is the sole capacity authority. I also preserved cancellation seat release in the repository. The final demo reports 1 success, 49 `SOLD_OUT`, and 50/50 tickets booked; all 24 tests pass.

## Build 6

### Prompt 1: Build 6 frontend prompt (docs/build-6.md)

- **What I asked:** Build the event browsing, filtering, sorting, ticket selection, checkout countdown and mock payment UI in plain HTML, CSS and browser ES modules.
- **What came back:** A complete mock-data frontend with labelled controls, sold-out tier states, booking checkout and payment retry handling.
- **What was wrong (or "nothing"):** Nothing in the initial implementation was identified as incorrect during review.

## Build 7

### Prompt 1: Build 7 prompt (docs/build-7.md)

- **What I asked:** Add password hashing, signed bearer-token authentication, role and ownership guards, connected browser pages, and API tests.
- **What came back:** Scrypt password hashes, expiring HS256 tokens, authenticated booking/event routes, login, tickets and organizer pages, and signup/login/authorization tests.
- **What was wrong (or "nothing"):** Build 7's story text said cross-attendee booking reads return `FORBIDDEN`, but the implementation prompt explicitly requires `NOT_FOUND`; used `NOT_FOUND` to avoid disclosing whether a booking exists. Build 6's countdown was mock-only, so it was removed rather than imply an expiry the API does not enforce yet.

## Build 8

### Prompt 1: Build 8 refunds, waitlists, expiry and tests

- **What I asked:** Add a controllable clock, refund policy, compare-and-set cancellation, timed waitlist offers, maintenance expiry, UI affordances and Build 8 tests.
- **What came back:** New clock/refund/domain and service modules, waitlist and refund API routes, maintenance scheduling, UI refund/waitlist controls, and a Build 8 test file.
- **What was wrong (or "nothing"):** SQLite compare-and-set advanced booking status before `saveBooking` decided whether inventory was released; changed the repository transaction to carry an explicit `seatsNeedRelease` release marker. Waitlist expiry initially marked an offer before the passing logic could restore and rehold the seat; expiry now restores held inventory first and only then offers it FIFO to the next person.

## Build 9

### Prompt 1: QR check-in, CI and security

- **What I asked:** Add signed ticket tokens, QR ticket and staff check-in screens, atomic duplicate rejection, security headers, rate limits, CI and security documentation.
- **What came back:** HMAC-SHA256 ticket tokens, ticket/check-in browser pages, repository compare-and-set check-in, per-IP limiters and a GitHub Actions test workflow.
- **What was wrong (or "nothing"):** The repository did not contain the Build 7/8 auth or QR source assumed by the prompt, so role enforcement was made backward-compatible with existing `x-user-role`/`x-role` headers and the QR page uses the vendored QR interface without embedding personal data.

## Build 10

### Prompt 1: Build 10 prompt

- **What I asked:** Improve the ticketing workflows and UI across attendee, organizer, and staff roles: role-based navigation and account display; event and tier management; attendee booking, cancellation/refunds, tickets, and waitlists; staff QR/code check-in; notifications; payment/checkout behavior; and database-time refund policy. Most recently, move organizer event and tier create/edit forms into dialogs, add event/tier actions in the dashboard, rename the organizer navigation label to “Event,” and fix the create-event action if it failed.
- **What came back:** Implemented role-aware navigation and account UI, booking/refund/waitlist and staff check-in improvements, organizer event/tier editing and booking views, and modal-based event/tier forms with per-event “Add tier” actions. The refund preview was aligned with the backend policy and database time. The organizer’s Create event button/API name collision was fixed.
- **What was wrong (or "nothing"):** The first refund preview prorated the full booking instead of the selected tickets’ amount; it was corrected. The organizer modal implementation initially named the Create event button `createEvent`, shadowing the imported API function and causing “createEvent is not a function”; renaming the button fixed it. All 51 tests and the build passed, and the organizer script passed syntax checking. Browser verification did not complete.

## Build 11

### Prompt 1: Build 11 prompt

- **What I asked:** Add optional Turso database support for hosted deployments while retaining local SQLite for offline development and tests. Persist waitlist entries and offers across restarts, recover FIFO queues, and cover repository configuration, concurrency, and restart behavior with tests.
- **What came back:** Added the Turso client and repository, shared SQL helpers, asynchronous configured-repository setup for the server and seed script, and persistent waitlist state. Kept SQLite as the default, set the Node.js engine minimum to 22.13.0, and added Turso integration tests.
- **What was wrong (or "nothing"):** Waitlist persistence needed to preserve each entry’s requested quantity and FIFO order after restart. A full `(tier_id, user_id)` unique constraint also blocked a user from rejoining after cancellation, so it was replaced with an active-entry-only index. Declining an active offer now releases held seats atomically.

## Build 12

### Prompt 1: Build 12 prompt

- **What I asked:** Refine My Tickets and booking-ticket cards for readability: show booking cards one per row with event artwork above vertically arranged booking details and actions, and make the individual ticket card grid responsive across mobile, tablet, and desktop.
- **What came back:** Updated the booking card CSS to stack full-width artwork, booking details, and actions in a single-column booking list. Set individual ticket cards to use responsive auto-fit columns with a width-safe 280px minimum.
- **What was wrong (or "nothing"):** The booking cards had been laid out horizontally and the individual-ticket grid used a 220px minimum, which could make cards feel cramped. Browser checks at 375px, 768px, and 1440px showed one, two, and three ticket columns respectively, with no horizontal overflow; the CSS whitespace check passed.
