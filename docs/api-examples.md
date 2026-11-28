# Build 7 API examples

Set a private `JWT_SECRET` environment variable, start the server with `npm start`,
then sign up an organizer and an attendee. Replace the token placeholders with
the `token` values returned by signup.

```bash
# Create an organizer account
curl -X POST http://localhost:3000/api/auth/signup \
  -H "content-type: application/json" \
  -d '{"email":"organizer@example.com","password":"organizer-password","role":"organizer"}'

# Create an attendee account
curl -X POST http://localhost:3000/api/auth/signup \
  -H "content-type: application/json" \
  -d '{"email":"attendee@example.com","password":"attendee-password","role":"attendee"}'

# Log in (the response contains a token and a safe user profile)
curl -X POST http://localhost:3000/api/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"attendee@example.com","password":"attendee-password"}'

# Read the signed-in user's profile
curl http://localhost:3000/api/auth/me \
  -H "authorization: Bearer ATTENDEE_TOKEN"

# Create an event
curl -X POST http://localhost:3000/api/events \
  -H "authorization: Bearer ORGANIZER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"title":"Lagos Tech Meetup","city":"Lagos","venue":"Civic Hall","date":"2026-12-05T17:00:00Z"}'

# Add a ticket tier (replace EVENT_ID with the returned id)
curl -X POST http://localhost:3000/api/events/EVENT_ID/tiers \
  -H "authorization: Bearer ORGANIZER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"name":"General","priceCents":500000,"capacity":100}'

# Publish the event
curl -X POST http://localhost:3000/api/events/EVENT_ID/publish \
  -H "authorization: Bearer ORGANIZER_TOKEN"

# Search published events
curl "http://localhost:3000/api/events?q=tech&city=lagos&sort=date"

# Book tickets (replace TIER_ID with the tier id)
curl -X POST http://localhost:3000/api/bookings \
  -H "content-type: application/json" \
  -H "authorization: Bearer ATTENDEE_TOKEN" \
  -d '{"eventId":"EVENT_ID","tierId":"TIER_ID","quantity":2}'

# List only the signed-in attendee's bookings
curl http://localhost:3000/api/bookings \
  -H "authorization: Bearer ATTENDEE_TOKEN"

# Pay a booking (replace REFERENCE with the returned reference)
curl -X POST http://localhost:3000/api/bookings/REFERENCE/pay \
  -H "content-type: application/json" \
  -H "authorization: Bearer ATTENDEE_TOKEN" \
  -d '{}'

# Cancel an unpaid booking
curl -X POST http://localhost:3000/api/bookings/REFERENCE/cancel \
  -H "authorization: Bearer ATTENDEE_TOKEN"
```
