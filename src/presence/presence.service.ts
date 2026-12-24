import { Injectable } from '@nestjs/common';

/** A visitor counts as on the site for this long after their last heartbeat (the shop sends one every 30s). */
const ONLINE_MS = 70_000;
/** Ids come from the browser, so the list is capped against someone making them up. */
const MAX = 10_000;

/**
 * Who has the shop open right now. Kept in memory: it is only ever "the last minute", so losing it on a
 * restart costs nothing. That assumes one backend process (pm2 fork mode).
 */
@Injectable()
export class PresenceService {
  private readonly seen = new Map<string, number>();

  ping(id: string) {
    if (!this.seen.has(id) && this.seen.size >= MAX) this.prune();
    if (this.seen.has(id) || this.seen.size < MAX) this.seen.set(id, Date.now());
  }

  online() {
    this.prune();
    return this.seen.size;
  }

  private prune() {
    const cutoff = Date.now() - ONLINE_MS;
    for (const [id, at] of this.seen) if (at < cutoff) this.seen.delete(id);
  }
}
