package internalmessaging

import (
	"context"
	"testing"
	"time"

	domain "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/internalmessaging"
)

func TestPendingReactionsOnlyCountOriginalOnce(t *testing.T) {
	r := newTestRepo(t)
	ctx := context.Background()
	for _, mid := range []int64{3, 4} {
		if err := r.ApplyReaction(ctx, 1, 2, mid, mid+10, "text/plain", "edited", "{}", false); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.MarkRead(ctx, 2, 1, 0); err != nil {
		t.Fatal(err)
	}
	if unread, err := r.TotalUnread(ctx, 2); err != nil || unread != 0 {
		t.Fatalf("pending edits changed unread=%d err=%v", unread, err)
	}
	if found, err := r.SearchMessages(ctx, 2, 1, "edited", 0, 10); err != nil || len(found) != 0 {
		t.Fatalf("pending edits included in search: %+v err=%v", found, err)
	}
	sentAt := time.Now().UTC().Truncate(time.Second)
	original := domain.MessageIndex{MID: 3, SenderUserID: 1, RecipientUserID: 2, ReplyToMID: 1, SentAt: sentAt, Content: "old"}
	if err := r.RecordMessages(ctx, []domain.MessageIndex{original, original}); err != nil {
		t.Fatal(err)
	}
	message, err := r.FindMessage(ctx, 2, 3)
	if err != nil || message.Content != "edited" || message.LastEventMID != 13 || message.ReplyToMID != 1 || !message.SentAt.Equal(sentAt) {
		t.Fatalf("incomplete edit after history: %+v err=%v", message, err)
	}
	states, _, unread, err := r.ListConversations(ctx, 2, 0, 10)
	if err != nil || unread != 1 || len(states) != 1 || states[0].LastMessagePreview != "edited" {
		t.Fatalf("after edit: %+v unread=%d err=%v", states, unread, err)
	}
	if err := r.ApplyReaction(ctx, 1, 2, 4, 15, "text/plain", "", "{}", true); err != nil {
		t.Fatal(err)
	}
	original.MID, original.ContentType, original.MetadataJSON = 4, "vocechat/file", `{"path":"private"}`
	if err := r.RecordMessages(ctx, []domain.MessageIndex{original, original}); err != nil {
		t.Fatal(err)
	}
	message, err = r.FindMessage(ctx, 2, 4)
	if err != nil || !message.Deleted || message.Content != "" || message.MetadataJSON != "{}" {
		t.Fatalf("file restored after deletion: %+v err=%v", message, err)
	}
	states, _, unread, err = r.ListConversations(ctx, 2, 0, 10)
	if err != nil || unread != 1 || len(states) != 1 || states[0].LastMessagePreview != "[消息已撤回]" {
		t.Fatalf("after recall: %+v unread=%d err=%v", states, unread, err)
	}
}

func TestReactionReplayCannotOverwriteNewerEditOrDoubleDecrementUnread(t *testing.T) {
	r := newTestRepo(t)
	ctx := context.Background()
	if _, err := r.RecordMessage(ctx, domain.MessageIndex{MID: 1, SenderUserID: 1, RecipientUserID: 2, Content: "original", SentAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, event := range []struct {
		id      int64
		text    string
		deleted bool
	}{
		{5, "newest edit", false}, {3, "stale edit", false}, {5, "newest edit", false},
	} {
		if err := r.ApplyReaction(ctx, 1, 2, 1, event.id, "text/plain", event.text, "{}", event.deleted); err != nil {
			t.Fatal(err)
		}
	}
	item, _ := r.FindMessage(ctx, 1, 1)
	if item.Content != "newest edit" {
		t.Fatalf("stale replay won: %q", item.Content)
	}
	if err := r.ApplyReaction(ctx, 1, 2, 1, 6, "text/plain", "", "{}", true); err != nil {
		t.Fatal(err)
	}
	if err := r.ApplyReaction(ctx, 1, 2, 1, 6, "text/plain", "", "{}", true); err != nil {
		t.Fatal(err)
	}
	if err := r.ApplyReaction(ctx, 1, 2, 1, 4, "text/plain", "resurrect", "{}", false); err != nil {
		t.Fatal(err)
	}
	item, _ = r.FindMessage(ctx, 1, 1)
	if !item.Deleted || item.Content != "" {
		t.Fatalf("deleted message resurrected: %+v", item)
	}
	if unread, _ := r.TotalUnread(ctx, 2); unread != 0 {
		t.Fatalf("unread=%d", unread)
	}
}
