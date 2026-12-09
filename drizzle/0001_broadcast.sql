CREATE TABLE IF NOT EXISTS broadcast_rooms (code TEXT PRIMARY KEY, expires INTEGER NOT NULL, host TEXT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS broadcast_rooms_expiry ON broadcast_rooms(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS broadcast_peers (id TEXT PRIMARY KEY, code TEXT NOT NULL REFERENCES broadcast_rooms(code) ON DELETE CASCADE, guest TEXT NOT NULL, label TEXT NOT NULL, phase TEXT NOT NULL, offer TEXT, answer TEXT);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS broadcast_peers_room ON broadcast_peers(code);
