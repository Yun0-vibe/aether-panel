import type Database from "better-sqlite3";

/**
 * Active/passive HA for two or more panel instances sharing the same SQLite
 * file (and uploads dir) on reliable shared storage. A single row in the DB is
 * the leader lease: updates are atomic, so there is no split brain. The leader
 * serves HTTP/WS and runs the scheduler; standby instances poll the lease and
 * take over if the leader stops heartbeating.
 */

const LEASE_MS = 15_000;

export interface HaLease {
  tryAcquire(): boolean;
  heartbeat(): void;
  release(): void;
  isLeader(): boolean;
}

export function createHaLease(db: Database.Database, instanceId: string): HaLease {
  let leader = false;

  const tryAcquire = db.transaction((): boolean => {
    const now = Date.now();
    const row = db.prepare("SELECT instance_id, last_seen FROM ha_leader WHERE id = 1").get() as
      | { instance_id: string; last_seen: number }
      | undefined;
    if (!row) {
      db.prepare("INSERT INTO ha_leader (id, instance_id, last_seen) VALUES (1, ?, ?)").run(instanceId, now);
      leader = true;
      return true;
    }
    if (row.instance_id === instanceId || row.last_seen < now - LEASE_MS) {
      db.prepare("UPDATE ha_leader SET instance_id = ?, last_seen = ? WHERE id = 1").run(instanceId, now);
      leader = true;
      return true;
    }
    leader = false;
    return false;
  });

  return {
    tryAcquire,
    heartbeat() {
      if (!leader) return;
      const changed = db
        .prepare("UPDATE ha_leader SET last_seen = ? WHERE id = 1 AND instance_id = ?")
        .run(Date.now(), instanceId).changes;
      if (changed === 0) leader = false;
    },
    release() {
      if (!leader) return;
      db.prepare("UPDATE ha_leader SET last_seen = 0 WHERE id = 1 AND instance_id = ?").run(instanceId);
      leader = false;
    },
    isLeader: () => leader,
  };
}
