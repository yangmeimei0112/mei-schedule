-- ============================================================================
-- 咩時光 (MeiSchedule) — 資安防護強化遷移腳本 (Security Blueprint Appendix A)
-- 適用：Supabase PostgreSQL 16+（需先套用 supabase/mei_schedule_migrations.sql）
-- 目標：
--   1. 邀請碼過期機制 (invite_expires_at)
--   2. 邀請碼暴力列舉速率限制表 (mei_schedule_invite_attempts, FORCE RLS, REVOKE ALL)
--   3. 伺服端 CSPRNG 8 碼邀請碼輪替函式 (mei_schedule_rotate_invite_code)
--   4. 強化加入函式 (15 分鐘 5 次失敗鎖定 P0429、失效回傳 NULL 避免交易回滾失敗紀錄、預設 viewer 最小權限)
--   5. 成員異動稽核表 (mei_security_audit_log, FORCE RLS, REVOKE ALL) 與觸發器
--   6. 每小時告警檢視 (mei_security_alerts_last_hour, R4 暴力列舉 / R5 異常爆量加入)
-- ============================================================================

-- A-1. 邀請碼期限欄位（NULL 代表無期限舊碼或尚未產生）
ALTER TABLE public.mei_schedule_calendars
  ADD COLUMN IF NOT EXISTS invite_expires_at TIMESTAMPTZ;

-- A-2. 邀請碼加入嘗試紀錄表（僅允許 SECURITY DEFINER 函式寫入，一般角色完全不可讀寫）
CREATE TABLE IF NOT EXISTS public.mei_schedule_invite_attempts (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  success BOOLEAN NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mei_invite_attempts_user_time
  ON public.mei_schedule_invite_attempts (user_id, attempted_at DESC);

ALTER TABLE public.mei_schedule_invite_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mei_schedule_invite_attempts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.mei_schedule_invite_attempts FROM PUBLIC, anon, authenticated;

-- A-3. 伺服端 CSPRNG 產生 8 碼邀請碼（取代前端 Math.random），僅日曆擁有者可呼叫
CREATE OR REPLACE FUNCTION public.mei_schedule_rotate_invite_code(
  p_calendar_id UUID,
  p_valid_days INT DEFAULT 7
)
RETURNS VARCHAR
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes BYTEA;
  v_code TEXT;
  i INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.mei_schedule_calendars c
     WHERE c.id = p_calendar_id
       AND c.owner_id = auth.uid()
       AND c.is_shared = true
  ) THEN
    RAISE EXCEPTION 'Only the calendar owner can rotate invite codes';
  END IF;

  LOOP
    v_bytes := extensions.gen_random_bytes(8);
    v_code := '';
    FOR i IN 0..7 LOOP
      -- 256 可被 32 整除，取餘數無統計偏差
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.mei_schedule_calendars WHERE invite_code = v_code
    );
  END LOOP;

  UPDATE public.mei_schedule_calendars
     SET invite_code = v_code,
         invite_expires_at = clock_timestamp() + make_interval(days => GREATEST(1, LEAST(p_valid_days, 30))),
         updated_at = clock_timestamp()
   WHERE id = p_calendar_id;

  RETURN v_code;
END;
$$;

-- A-4. 強化後的加入函式：速率限制 + 期限檢查 + 預設檢視者 (viewer)
--      無效或過期時寫入失敗紀錄並回傳 NULL（禁止 RAISE，否則失敗紀錄將隨交易回滾）
CREATE OR REPLACE FUNCTION public.mei_schedule_join_by_invite_code(
  p_invite_code VARCHAR,
  p_display_name VARCHAR DEFAULT '成員'
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_code VARCHAR(12);
  v_calendar_id UUID;
  v_owner_id UUID;
  v_recent_failures INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- 15 分鐘內連續失敗 >= 5 次即鎖定
  SELECT count(*) INTO v_recent_failures
    FROM public.mei_schedule_invite_attempts
   WHERE user_id = v_uid
     AND success = false
     AND attempted_at > clock_timestamp() - interval '15 minutes';

  IF v_recent_failures >= 5 THEN
    RAISE EXCEPTION 'Too many attempts, please retry later'
      USING ERRCODE = 'P0429';
  END IF;

  v_code := UPPER(TRIM(COALESCE(p_invite_code, '')));
  IF v_code !~ '^[A-Z0-9]{6,12}$' THEN
    INSERT INTO public.mei_schedule_invite_attempts (user_id, success) VALUES (v_uid, false);
    RETURN NULL;
  END IF;

  SELECT c.id, c.owner_id
    INTO v_calendar_id, v_owner_id
    FROM public.mei_schedule_calendars c
   WHERE c.is_shared = true
     AND UPPER(c.invite_code) = v_code
     AND (c.invite_expires_at IS NULL OR c.invite_expires_at > clock_timestamp())
   LIMIT 1;

  IF v_calendar_id IS NULL THEN
    INSERT INTO public.mei_schedule_invite_attempts (user_id, success) VALUES (v_uid, false);
    RETURN NULL;
  END IF;

  -- 擁有者誤輸自己邀請碼時絕不降權為 viewer，並自癒補齊 owner 成員列
  IF v_owner_id = v_uid THEN
    INSERT INTO public.mei_schedule_calendar_members (calendar_id, user_id, display_name, role, joined_at)
    VALUES (
      v_calendar_id,
      v_uid,
      LEFT(COALESCE(NULLIF(TRIM(p_display_name), ''), '擁有者'), 40),
      'owner',
      clock_timestamp()
    )
    ON CONFLICT (calendar_id, user_id) DO UPDATE
      SET role = 'owner',
          display_name = EXCLUDED.display_name;
    RETURN v_calendar_id;
  END IF;

  INSERT INTO public.mei_schedule_invite_attempts (user_id, success) VALUES (v_uid, true);

  INSERT INTO public.mei_schedule_calendar_members (calendar_id, user_id, display_name, role, joined_at)
  VALUES (
    v_calendar_id,
    v_uid,
    LEFT(COALESCE(NULLIF(TRIM(p_display_name), ''), '成員'), 40),
    'viewer',
    clock_timestamp()
  )
  ON CONFLICT (calendar_id, user_id) DO NOTHING;

  RETURN v_calendar_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mei_schedule_rotate_invite_code(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mei_schedule_rotate_invite_code(UUID, INT) TO authenticated;
REVOKE ALL ON FUNCTION public.mei_schedule_join_by_invite_code(VARCHAR, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mei_schedule_join_by_invite_code(VARCHAR, VARCHAR) TO authenticated;

-- B-1. 資安稽核表與成員異動觸發器
CREATE TABLE IF NOT EXISTS public.mei_security_audit_log (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID,
  event_type TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_mei_security_audit_time
  ON public.mei_security_audit_log (occurred_at DESC);

ALTER TABLE public.mei_security_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mei_security_audit_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.mei_security_audit_log FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mei_security_audit_members()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.mei_security_audit_log (actor_id, event_type, target_table, target_id, detail)
  VALUES (
    auth.uid(),
    CASE
      WHEN TG_OP = 'INSERT' THEN 'member_joined'
      WHEN TG_OP = 'DELETE' THEN 'member_removed'
      WHEN NEW.role IS DISTINCT FROM OLD.role THEN 'member_role_changed'
      ELSE 'member_updated'
    END,
    TG_TABLE_NAME,
    COALESCE(NEW.calendar_id, OLD.calendar_id)::text,
    jsonb_build_object(
      'user_id', COALESCE(NEW.user_id, OLD.user_id),
      'old_role', CASE WHEN TG_OP <> 'INSERT' THEN OLD.role END,
      'new_role', CASE WHEN TG_OP <> 'DELETE' THEN NEW.role END
    )
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_mei_security_audit_members ON public.mei_schedule_calendar_members;
CREATE TRIGGER trg_mei_security_audit_members
  AFTER INSERT OR UPDATE OR DELETE ON public.mei_schedule_calendar_members
  FOR EACH ROW EXECUTE FUNCTION public.mei_security_audit_members();

-- B-2. 每小時資安告警檢視（R4 邀請碼暴力列舉 / R5 異常爆量加入成員）
CREATE OR REPLACE VIEW public.mei_security_alerts_last_hour AS
  SELECT 'R4_invite_bruteforce' AS rule_id, user_id::text AS subject, count(*) AS hits
    FROM public.mei_schedule_invite_attempts
   WHERE success = false AND attempted_at > clock_timestamp() - interval '1 hour'
   GROUP BY user_id HAVING count(*) >= 5
  UNION ALL
  SELECT 'R5_mass_join' AS rule_id, target_id AS subject, count(*) AS hits
    FROM public.mei_security_audit_log
   WHERE event_type = 'member_joined' AND occurred_at > clock_timestamp() - interval '1 hour'
   GROUP BY target_id HAVING count(*) >= 10;

REVOKE ALL ON public.mei_security_alerts_last_hour FROM PUBLIC, anon, authenticated;
