# Build 3 architecture

## Layers

```mermaid
flowchart TB
  routes[HTTP routes] --> services[Services]
  services --> rules[Domain rules]
  services --> repositories[Repositories]
  repositories --> data[(Data store)]
```

- **Routes** may translate HTTP requests and responses; they may not contain business rules or access data directly.
- **Services** may coordinate domain rules and repositories; they may not depend on HTTP details or call routes.
- **Domain rules** may validate and apply business rules; they may not perform I/O or depend on services, repositories, or routes.
- **Repositories** may read and write data; they may not make business decisions or call services, rules, or routes.
- **Data store** holds persisted data; it may not call application layers.

## Data model

```mermaid
erDiagram
  USERS ||--o{ EVENTS : organizes
  USERS ||--o{ BOOKINGS : makes
  USERS ||--o{ TICKET_ATTENDEE_HISTORY : changes
  EVENTS ||--o{ TICKET_TIERS : offers
  TICKET_TIERS ||--o{ BOOKINGS : reserves
  BOOKINGS ||--o{ TICKETS : contains
  TICKETS ||--o{ TICKET_ATTENDEE_HISTORY : records

  USERS {
    string id PK
    string name
    string email
    string role
  }
  EVENTS {
    string id PK
    string organizer_id FK
    string title
    string city
    string venue
    datetime starts_at
    string status
  }
  TICKET_TIERS {
    string id PK
    string event_id FK
    string name
    integer price_cents
    integer capacity
    integer sold
  }
  BOOKINGS {
    string id PK
    string user_id FK
    string tier_id FK
    string reference
    integer quantity
    integer amount_cents
    string status
    datetime created_at
  }
  TICKETS {
    string id PK
    string booking_reference FK
    integer position
    string code UK
    string attendee_name
    string attendee_email
    string attendee_phone
    string share_token UK
    string status
    datetime checked_in_at
    string checked_in_by FK
  }
  TICKET_ATTENDEE_HISTORY {
    string id PK
    string ticket_id FK
    string changed_by_user_id FK
    string previous_name
    string previous_email
    string previous_phone
    string new_name
    string new_email
    string new_phone
    datetime changed_at
  }
```

Bookings remain the payment and inventory unit. Each booking contains one
persisted ticket per purchased quantity; ticket codes and check-in state are
independent, attendee names are optional, and each ticket can have an
unpredictable public share token without exposing its internal identifier.
Staff scan the individual ticket QR or enter its code, select the event, and
record an atomic check-in against that ticket. The check-in record retains its
timestamp and staff user ID; attendance lists count one row per checked-in
ticket rather than aggregating bookings. Attendee name, email, and phone are
optional ticket-level details; changes are recorded with their prior and new
values and the booking owner who made them. Reassignment is limited to paid,
unchecked tickets and does not change the ticket code or QR.

## Booking life cycle

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> paid
  pending --> cancelled
  paid --> checked_in
  paid --> refunded
  paid --> cancelled
  cancelled --> [*]
  refunded --> [*]
  checked_in --> [*]
```
