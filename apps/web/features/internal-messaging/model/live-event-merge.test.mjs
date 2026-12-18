import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applySelectedConversationLiveEvent, mergeHistoryUpdates, mergeMessages, MessageRevisions,
} from "./live-event-merge.ts";
import { receivedThroughMID } from "./message-read-state.ts";
import { messageRowContainmentStyle } from "./message-row-visibility.ts";

function msg(id, extra = {}) {
  return { id, content: extra.content ?? `m${id}`, ...extra };
}

test("a send receipt cannot acknowledge or displace an earlier incoming message", () => {
  const first = msg(10, { fromUserPublicID: "peer" });
  const receipt = msg(12, { fromUserPublicID: "self" });
  const incoming = msg(11, { fromUserPublicID: "peer" });
  const loaded = [first, receipt];
  assert.equal(receivedThroughMID(loaded, "peer"), 10);
  assert.equal(receivedThroughMID([receipt], "peer"), 0);
  const result = applySelectedConversationLiveEvent({ loaded, incoming, reaction: false });
  assert.equal(result.inserted, true);
  assert.deepEqual(result.messages, [first, incoming, receipt]);
  assert.equal(receivedThroughMID(result.messages, "peer"), 11);
  assert.deepEqual(mergeHistoryUpdates(loaded, [], [
    { message: incoming, includeIfMissing: result.inserted },
  ]), result.messages);
  const emptyHistory = applySelectedConversationLiveEvent({
    loaded: [receipt], incoming, reaction: false, allowEarlier: true,
  });
  assert.deepEqual(emptyHistory.messages, [incoming, receipt]);
  assert.deepEqual(mergeHistoryUpdates([receipt], [], [
    { message: incoming, includeIfMissing: true },
  ], false), [incoming, receipt]);
});

test("late sends, stale history and replay cannot undo edits or recalls", () => {
  const sent = msg(12, { deleted: false });
  const edited = msg(12, { content: "edited", editedAt: "2026-12-18T07:00:02Z" });
  const old = msg(12, { content: "older", editedAt: "2026-12-18T07:00:01Z" });
  const deleted = msg(12, { content: "", deleted: true });
  assert.deepEqual(mergeMessages([edited], [sent], [old]), [edited]);
  const newest = { ...edited, lastEventMID: 15 };
  const delayed = { ...edited, lastEventMID: 14, content: "earlier edit in the same second" };
  assert.deepEqual(mergeMessages([newest], [delayed]), [newest]);
  assert.deepEqual(mergeMessages([deleted], [sent], [edited]), [deleted]);
  assert.deepEqual(mergeHistoryUpdates([deleted], [sent], []), [deleted]);
  assert.deepEqual(applySelectedConversationLiveEvent({
    loaded: [deleted], incoming: sent, reaction: false,
  }).messages, [deleted]);

  const revisions = new MessageRevisions(2);
  revisions.remember(edited);
  assert.deepEqual(revisions.remember(sent), edited);
  revisions.remember(deleted);
  assert.deepEqual([sent].map(revisions.resolve).filter((message) => !message.deleted), []);
  assert.deepEqual(revisions.remember(old), deleted);
  assert.equal(revisions.resolve(msg(11)).id, 11);
});

test("off-window reaction does not insert or advance the read cursor", () => {
  const result = applySelectedConversationLiveEvent({
    loaded: [msg(10), msg(11), msg(12)],
    incoming: msg(3, { content: "edited", deleted: true }),
    reaction: true,
  });
  assert.deepEqual(
    result.messages.map((item) => item.id),
    [10, 11, 12],
  );
  assert.equal(result.changed, false);
  assert.equal(result.advanceReadCursor, false);
  assert.equal(result.mergedAsTail, false);
});

test("in-window reaction updates that row without advancing the read cursor", () => {
  const result = applySelectedConversationLiveEvent({
    loaded: [msg(10), msg(11, { content: "old" }), msg(12)],
    incoming: msg(11, { content: "edited" }),
    reaction: true,
  });
  assert.deepEqual(
    result.messages.map((item) => item.id),
    [10, 11, 12],
  );
  assert.equal(result.messages.find((item) => item.id === 11)?.content, "edited");
  assert.equal(result.changed, true);
  assert.equal(result.advanceReadCursor, false);
  assert.equal(result.mergedAsTail, false);
});

test("newer non-reaction merges as a tail message", () => {
  const result = applySelectedConversationLiveEvent({
    loaded: [msg(10), msg(11), msg(12)],
    incoming: msg(13, { content: "new" }),
    reaction: false,
  });
  assert.deepEqual(
    result.messages.map((item) => item.id),
    [10, 11, 12, 13],
  );
  assert.equal(result.messages.at(-1)?.content, "new");
  assert.equal(result.changed, true);
  assert.equal(result.advanceReadCursor, true);
  assert.equal(result.mergedAsTail, true);
});

test("older non-reaction is not inserted", () => {
  const result = applySelectedConversationLiveEvent({
    loaded: [msg(10), msg(11), msg(12)],
    incoming: msg(3, { content: "stale" }),
    reaction: false,
  });
  assert.deepEqual(
    result.messages.map((item) => item.id),
    [10, 11, 12],
  );
  assert.equal(result.messages.some((item) => item.id === 3), false);
  assert.equal(result.changed, false);
  assert.equal(result.advanceReadCursor, false);
  assert.equal(result.mergedAsTail, false);
});

test("message rows disable content-visibility during older-history prepend/preserve", () => {
  assert.equal(
    messageRowContainmentStyle({
      loadingOlderMessages: true,
      preservingOlderScroll: false,
    }),
    undefined,
  );
  assert.equal(
    messageRowContainmentStyle({
      loadingOlderMessages: false,
      preservingOlderScroll: true,
    }),
    undefined,
  );
  assert.equal(
    messageRowContainmentStyle({
      loadingOlderMessages: false,
      preservingOlderScroll: false,
    }),
    undefined,
  );
});

test("a delayed history page keeps live arrivals and applies reactions to returned rows", () => {
  const page = [msg(5), msg(6), msg(7, { deleted: true })];
  const updates = [
    { message: msg(4, { deleted: true }), includeIfMissing: false },
    { message: msg(5, { deleted: true, content: "" }), includeIfMissing: false },
    { message: msg(6, { editedAt: "2026-12-18T07:09:23Z", content: "new edit" }), includeIfMissing: false },
    { message: msg(7, { content: "old replay" }), includeIfMissing: true },
    { message: msg(8), includeIfMissing: true },
  ];
  const merged = mergeHistoryUpdates(page, [], updates);
  assert.deepEqual(merged.map((item) => item.id), [5, 6, 7, 8]);
  assert.equal(merged[0].deleted, true);
  assert.equal(merged[1].content, "new edit");
  assert.equal(merged[2].deleted, true);
});
