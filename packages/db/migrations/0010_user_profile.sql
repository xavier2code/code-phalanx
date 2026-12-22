-- 个人资料：简介随用户行读取（顶栏/会话需要），头像二进制单独存表避免每次查用户都带出 bytea。
ALTER TABLE users ADD COLUMN bio text NOT NULL DEFAULT '';

CREATE TABLE user_avatars (
  user_id    text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime_type  text NOT NULL,
  data       bytea NOT NULL,
  size_bytes integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
