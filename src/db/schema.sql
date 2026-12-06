PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'attendee'
    CHECK (role IN ('organizer', 'attendee', 'staff'))
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  organizer_id TEXT REFERENCES users(id),
  title TEXT NOT NULL,
  city TEXT,
  venue TEXT,
  starts_at TEXT,
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1))
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  sold INTEGER NOT NULL DEFAULT 0 CHECK (sold >= 0 AND sold <= capacity),
  UNIQUE (event_id, name)
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
  reference TEXT NOT NULL UNIQUE,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 5),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  checked_in_at TEXT,
  checked_in_by TEXT REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'paid', 'cancelled', 'refunded', 'checked_in', 'CONFIRMED', 'CANCELLED'
  )),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  booking_reference TEXT NOT NULL REFERENCES bookings(reference) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position > 0),
  code TEXT NOT NULL UNIQUE,
  attendee_name TEXT,
  attendee_email TEXT,
  attendee_phone TEXT,
  share_token TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'paid', 'cancelled', 'refunded'
  )),
  checked_in_at TEXT,
  checked_in_by TEXT REFERENCES users(id),
  UNIQUE (booking_reference, position)
);

CREATE INDEX IF NOT EXISTS tickets_booking_position_idx
  ON tickets(booking_reference, position);

CREATE TABLE IF NOT EXISTS ticket_attendee_history (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  changed_by_user_id TEXT NOT NULL REFERENCES users(id),
  previous_name TEXT,
  previous_email TEXT,
  previous_phone TEXT,
  new_name TEXT,
  new_email TEXT,
  new_phone TEXT,
  changed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ticket_attendee_history_ticket_changed_idx
  ON ticket_attendee_history(ticket_id, changed_at);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  requested_quantity INTEGER NOT NULL DEFAULT 1 CHECK (requested_quantity BETWEEN 1 AND 5),
  status TEXT NOT NULL DEFAULT 'WAITING',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_active_tier_user_idx
  ON waitlist_entries(tier_id, user_id)
  WHERE status IN ('WAITING', 'OFFERED');

CREATE TABLE IF NOT EXISTS waitlist_offers (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES waitlist_entries(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL REFERENCES events(id),
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  status TEXT NOT NULL CHECK (status IN (
    'offered', 'claiming', 'accepted', 'expired', 'cancelled'
  )),
  offered_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  booking_reference TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  href TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications(user_id, created_at DESC);