-- 增量迁移：邮箱验证码表（如果 schema.sql 是最早版本建库，单独执行本文件即可）
-- 执行：psql -U postgres -d xinnan -f backend/migrations/001_email_otps.sql
BEGIN;

CREATE TABLE IF NOT EXISTS public.email_otps (
    verification_id text        PRIMARY KEY,
    email           text        NOT NULL,
    code_hash       text        NOT NULL,
    expires_at      timestamptz NOT NULL,
    attempts        integer     NOT NULL DEFAULT 0,
    used            boolean     NOT NULL DEFAULT false,
    ip              text,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_otps_email ON public.email_otps (email, created_at DESC);

COMMIT;
