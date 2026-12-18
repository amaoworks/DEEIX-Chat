type MessageVersion = { id: number; deleted?: boolean; editedAt?: string; lastEventMID?: number };

// History, HTTP acknowledgments and SSE may complete in any order.
export function latestMessage<T extends MessageVersion>(current: T | undefined, incoming: T): T {
  if (!current) return incoming;
  if (incoming.deleted) return incoming;
  if (current.deleted) return current;
  if (current.lastEventMID || incoming.lastEventMID) {
    return (current.lastEventMID ?? 0) > (incoming.lastEventMID ?? 0) ? current : incoming;
  }
  if (current.editedAt && (!incoming.editedAt || Date.parse(current.editedAt) > Date.parse(incoming.editedAt))) {
    return current;
  }
  return incoming;
}

// A request may still be in flight after its conversation has been closed
// or evicted. Remember only revisions, keyed by VoceChat's global MID.
export class MessageRevisions<T extends MessageVersion> {
  private readonly revisions = new Map<number, T>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  resolve = (message: T) => latestMessage(this.revisions.get(message.id), message);

  remember(message: T) {
    const latest = this.resolve(message);
    if (latest.deleted || latest.editedAt || latest.lastEventMID) {
      this.revisions.delete(latest.id);
      this.revisions.set(latest.id, latest);
      if (this.revisions.size > this.limit) {
        const oldest = this.revisions.keys().next().value;
        if (oldest !== undefined) this.revisions.delete(oldest);
      }
    }
    return latest;
  }
}

export function mergeMessages<T extends MessageVersion>(...groups: T[][]): T[] {
  const byID = new Map<number, T>();
  for (const group of groups) {
    for (const message of group) byID.set(message.id, latestMessage(byID.get(message.id), message));
  }
  return [...byID.values()].sort((left, right) => left.id - right.id);
}

export type HistoryUpdate<T> = { message: T; includeIfMissing: boolean };

export function mergeHistoryUpdates<T extends MessageVersion>(
  page: T[],
  loaded: T[],
  updates: Iterable<HistoryUpdate<T>>,
  hasMore = true,
): T[] {
  const byID = new Map<number, T>();
  for (const message of [...page, ...loaded]) {
    byID.set(message.id, latestMessage(byID.get(message.id), message));
  }
  const oldestMID = page[0]?.id ?? 0;
  for (const { message, includeIfMissing } of updates) {
    const current = byID.get(message.id);
    if (!current && (!includeIfMissing || (hasMore && message.id < oldestMID))) continue;
    byID.set(message.id, latestMessage(current, message));
  }
  return [...byID.values()].sort((left, right) => left.id - right.id);
}

export type SelectedConversationLiveEvent<T extends MessageVersion> = {
  loaded: T[];
  incoming: T;
  reaction: boolean;
  allowEarlier?: boolean;
};

export type SelectedConversationLiveEventResult<T extends MessageVersion> = {
  messages: T[];
  changed: boolean;
  advanceReadCursor: boolean;
  mergedAsTail: boolean;
  inserted: boolean;
};

export function applySelectedConversationLiveEvent<T extends MessageVersion>(
  event: SelectedConversationLiveEvent<T>,
): SelectedConversationLiveEventResult<T> {
  const { loaded, incoming, reaction, allowEarlier } = event;
  const current = loaded.find((message) => message.id === incoming.id);
  // A send receipt can arrive before an earlier incoming message. Fill the
  // gap without pulling in old replay events or unrequested reaction targets.
  const inserted = !current && !reaction &&
    (allowEarlier || !loaded.length || incoming.id >= loaded[0].id);
  const changed = inserted || Boolean(current && latestMessage(current, incoming) !== current);
  const mergedAsTail = inserted && incoming.id > (loaded.at(-1)?.id ?? 0);
  return {
    messages: changed ? mergeMessages(loaded, [incoming]) : loaded,
    changed,
    advanceReadCursor: mergedAsTail,
    mergedAsTail,
    inserted,
  };
}
