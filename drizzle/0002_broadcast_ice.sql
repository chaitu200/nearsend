CREATE TABLE IF NOT EXISTS broadcast_ice (
 peer TEXT NOT NULL REFERENCES broadcast_peers(id) ON DELETE CASCADE,
 side TEXT NOT NULL CHECK(side IN ('host','guest')),
 n INTEGER NOT NULL CHECK(n BETWEEN 1 AND 32),
 c TEXT NOT NULL,
 PRIMARY KEY(peer,side,n),
 UNIQUE(peer,side,c)
);
