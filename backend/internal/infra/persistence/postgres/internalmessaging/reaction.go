package internalmessaging

import (
	"context"
	"errors"
	"time"

	model "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/infra/persistence/models"
	"github.com/DEEIX-AI/DEEIX-Chat/backend/internal/repository"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ApplyReaction is monotonic across SSE replay, API responses, repair workers,
// and application instances. Old edits never overwrite a newer edit or deletion.
func (r *Repo) ApplyReaction(ctx context.Context, senderID, recipientID uint, mid, eventMID int64, contentType, content, metadata string, deleted bool) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var item model.InternalMessagingMessage
		find := func() error {
			return tx.Clauses(clause.Locking{Strength: "UPDATE"}).
				Where("mid = ? AND sender_user_id = ? AND recipient_user_id = ?", mid, senderID, recipientID).First(&item).Error
		}
		err := find()
		if errors.Is(err, gorm.ErrRecordNotFound) {
			// History and SSE may deliver the reaction on a different page from
			// the original. Persist the change before advancing the stream.
			pending := model.InternalMessagingMessage{
				MID: mid, SenderUserID: senderID, RecipientUserID: recipientID,
				PendingOriginal: true, LastEventMID: eventMID, EditedAt: time.Now().UTC(),
				ContentType: contentType, Content: content, MetadataJSON: metadata, MessageDeleted: deleted,
			}
			if deleted {
				pending.Content, pending.MetadataJSON = "", "{}"
			}
			result := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "mid"}}, DoNothing: true}).Create(&pending)
			if result.Error != nil || result.RowsAffected > 0 {
				return result.Error
			}
			// Another transaction inserted the original or a competing reaction.
			err = find()
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// The MID is reserved by a different pair or a soft-deleted row.
				return repository.ErrNotFound
			}
		}
		if err != nil {
			return err
		}
		if item.MessageDeleted || item.LastEventMID >= eventMID {
			return nil
		}
		values := map[string]any{"last_event_mid": eventMID, "content_type": contentType,
			"content": content, "metadata_json": metadata, "edited_at": gorm.Expr("CURRENT_TIMESTAMP")}
		preview := messagePreview(content, contentType)
		if deleted {
			values["message_deleted"], values["content"], values["metadata_json"] = true, "", "{}"
			preview = "[消息已撤回]"
		}
		result := tx.Model(&item).Where("last_event_mid < ? AND message_deleted = ?", eventMID, false).Updates(values)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 || item.PendingOriginal {
			return nil
		}
		if deleted {
			if err := tx.Model(&model.InternalMessagingConversation{}).
				Where("user_id = ? AND peer_user_id = ? AND read_through_mid < ? AND unread_count > 0", item.RecipientUserID, item.SenderUserID, mid).
				Update("unread_count", gorm.Expr("unread_count - 1")).Error; err != nil {
				return err
			}
		}
		return tx.Model(&model.InternalMessagingConversation{}).Where("last_message_mid = ?", mid).Update("last_message_preview", preview).Error
	})
}
