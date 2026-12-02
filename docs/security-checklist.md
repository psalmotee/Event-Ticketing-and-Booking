# Security checklist

- **Ticket integrity:** Ticket QR values contain only a booking reference and issued-at time, and are signed with HMAC-SHA256 using `TICKET_SECRET`. Verification uses a constant-time signature comparison.
- **Secret separation:** `JWT_SECRET` is for login tokens; `TICKET_SECRET` is for ticket tokens. Both come from environment variables and must not be committed.
- **Check-in authorization:** The check-in API requires the staff role. Cancelled, refunded, forged, wrong-event and already-used tickets are rejected.
- **Atomic admission:** Check-in changes booking state with one compare-and-set update, so simultaneous scans admit exactly once.
- **Browser delivery:** CSP, `X-Content-Type-Options: nosniff`, and a strict referrer policy are added to responses.
- **Abuse limits:** Login and check-in attempts are limited per client IP.
- **Personal data:** QR values do not contain names, email addresses or any account secret.
