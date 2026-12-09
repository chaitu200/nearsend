CREATE TABLE IF NOT EXISTS rooms_v1 (code TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL, phase TEXT NOT NULL, host TEXT NOT NULL, guest TEXT, offer TEXT, answer TEXT);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS rooms_v1_expiry ON rooms_v1(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS rate_v1 (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, count INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS rate_v1_expiry ON rate_v1(expires);
