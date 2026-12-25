BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS actors (
  id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('customer','rider','restaurant')),
  fleet TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 10),
  lat REAL NOT NULL, lng REAL NOT NULL
) STRICT;

-- One row per rider, indexed by a stable integer key. Actor IDs are public UUIDs.
CREATE TABLE IF NOT EXISTS locations (
  k INTEGER PRIMARY KEY, rider_id TEXT UNIQUE NOT NULL REFERENCES actors(id),
  lat REAL NOT NULL, lng REAL NOT NULL, seen INTEGER NOT NULL
) STRICT;
CREATE VIRTUAL TABLE IF NOT EXISTS geo USING rtree(k, south, north, west, east);
CREATE TRIGGER IF NOT EXISTS new_point AFTER INSERT ON locations BEGIN
  INSERT INTO geo VALUES(NEW.k,NEW.lat,NEW.lat,NEW.lng,NEW.lng);
END;
CREATE TRIGGER IF NOT EXISTS move_point AFTER UPDATE OF lat,lng ON locations
WHEN OLD.lat <> NEW.lat OR OLD.lng <> NEW.lng BEGIN
  UPDATE geo SET south=NEW.lat,north=NEW.lat,west=NEW.lng,east=NEW.lng WHERE k=NEW.k;
END;
CREATE TRIGGER IF NOT EXISTS remove_point AFTER DELETE ON locations BEGIN
  DELETE FROM geo WHERE k=OLD.k;
END;

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES actors(id),
  restaurant_id TEXT NOT NULL REFERENCES actors(id), rider_id TEXT REFERENCES actors(id),
  status TEXT NOT NULL CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  total INTEGER NOT NULL CHECK(total>0), paid INTEGER NOT NULL DEFAULT 0 CHECK(paid IN(0,1)),
  lat REAL NOT NULL, lng REAL NOT NULL, items TEXT NOT NULL,
  idem TEXT NOT NULL, fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL, changed INTEGER NOT NULL, assigned INTEGER,
  UNIQUE(customer_id,idem),
  CHECK(status IN ('PLACED','CANCELLED') OR paid=1),
  CHECK(status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL)
) STRICT;
CREATE INDEX IF NOT EXISTS rider_orders ON orders(rider_id,status);
CREATE INDEX IF NOT EXISTS active_orders ON orders(status,changed);
CREATE INDEX IF NOT EXISTS kitchen_backlog ON orders(restaurant_id,status,rider_id);
CREATE TABLE IF NOT EXISTS payments (
  event_id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  amount INTEGER NOT NULL, received INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS history ON events(order_id,seq);

-- Each queued order is also its own timer for the 30s offer lease.
CREATE TABLE IF NOT EXISTS jobs (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), due INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, surge INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS due_jobs ON jobs(due);
CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  rider_id TEXT NOT NULL REFERENCES actors(id), expires INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('OPEN','EXPIRED','ACCEPTED','CLOSED')),
  distance_m INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS exclusive_offer ON offers(order_id) WHERE state IN ('OPEN','ACCEPTED');
CREATE INDEX IF NOT EXISTS rider_slots ON offers(rider_id,state,expires);
CREATE INDEX IF NOT EXISTS last_tried ON offers(order_id, rider_id, expires);
CREATE TRIGGER IF NOT EXISTS capacity_guard BEFORE INSERT ON offers
WHEN (SELECT count(*) FROM offers WHERE rider_id=NEW.rider_id AND state IN ('OPEN','ACCEPTED'))
  >= (SELECT capacity FROM actors WHERE id=NEW.rider_id)
BEGIN SELECT RAISE(ABORT, 'Rider capacity reached'); END;
COMMIT;
