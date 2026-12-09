ALTER TABLE rooms_v1 ADD COLUMN host_trickle INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE rooms_v1 ADD COLUMN guest_trickle INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE rooms_v1 ADD COLUMN host_open INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE rooms_v1 ADD COLUMN guest_open INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS direct_ice (
 code TEXT NOT NULL REFERENCES rooms_v1(code) ON DELETE CASCADE,
 side TEXT NOT NULL CHECK(side IN ('host','guest')),
 n INTEGER NOT NULL CHECK(n BETWEEN 1 AND 32),
 c TEXT NOT NULL,
 PRIMARY KEY(code,side,n),
 UNIQUE(code,side,c)
);
