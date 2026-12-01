-- Transactional notifications (M6 dispute e-mails). Messages queued inside a business transaction now share the notifications outbox
-- in every MAIL_MODE. In MAIL_MODE=capture (local and tests) nothing is delivered: such a message is marked provider 'capture' when it
-- is queued (so no provider ever delivers it, even if the mode changes later) and the delivery job closes it as `captured`, a final
-- state distinct from `sent` (which still means "accepted by the provider, with its message id"). A captured row is never 'sent'.
ALTER TABLE notifications DROP CONSTRAINT notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'captured'));
ALTER TABLE notifications DROP CONSTRAINT notifications_final_payload_cleared;
ALTER TABLE notifications ADD CONSTRAINT notifications_final_payload_cleared CHECK (status NOT IN ('sent', 'failed', 'captured') OR payload_enc IS NULL);
ALTER TABLE notifications DROP CONSTRAINT notifications_provider_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_provider_check CHECK (provider IS NULL OR provider IN ('resend', 'capture'));
ALTER TABLE notifications ADD CONSTRAINT notifications_capture_never_sent CHECK (provider IS DISTINCT FROM 'capture' OR status <> 'sent');
ALTER TABLE notifications ADD CONSTRAINT notifications_captured_is_capture CHECK (status <> 'captured' OR provider = 'capture');

SELECT ucoex_apply_grants();
