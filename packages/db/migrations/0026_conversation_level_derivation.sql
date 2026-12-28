-- 派生来源从 Run 改为 Conversation，并固定来源 Session / Entry 快照。
-- Session 必须随派生动作保存：来源会话之后 reset 不能导致旧 Entry 与新 Session 错配。
ALTER TABLE project_conversations
  ADD COLUMN derived_from_conversation_id uuid,
  ADD COLUMN derived_from_session_id uuid;

UPDATE project_conversations AS child
   SET derived_from_conversation_id = source.conversation_id,
       derived_from_session_id = source.agent_session_id
  FROM runs AS source
 WHERE child.derived_from_run_id = source.id;

ALTER TABLE project_conversations
  ADD CONSTRAINT project_conversations_derived_conversation_fk
  FOREIGN KEY (derived_from_conversation_id)
  REFERENCES project_conversations(id) ON DELETE SET NULL;

DROP INDEX project_conversations_derived_idx;
CREATE INDEX project_conversations_derived_idx
  ON project_conversations(derived_from_conversation_id, created_at)
  WHERE deleted_at IS NULL AND derived_from_conversation_id IS NOT NULL;

ALTER TABLE project_conversations
  DROP CONSTRAINT project_conversations_derived_run_fk,
  DROP COLUMN derived_from_run_id;
