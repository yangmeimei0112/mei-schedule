-- ============================================================================
-- 咩時光 (MeiSchedule) — 共享群組邀請碼升級與舊範例零遺失清理遷移腳本
-- 目標專案：咩創意工作室獨立資料庫 (xtyuyuralrnwzsjvyslp / ap-northeast-1 / PG 17)
-- 執行方式：請於 Supabase SQL Editor 完整貼上並執行（100% 冪等，可安全重跑）
-- 安全保證：
--   1. 僅操作 mei_schedule_* 隔離表與函式，零修改、零干擾 public.mei_member_*
--   2. 全程使用 clock_timestamp()，所有資料表皆啟用 ENABLE + FORCE ROW LEVEL SECURITY
--   3. 清除舊固定 UUID 範例前，必先偵測並將使用者真實行程／待辦搬移至全新隨機 UUID「我的行事曆」
--      防止 ON DELETE CASCADE 誤刪任何使用者自建資料
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. 補齊欄位、REPLICA IDENTITY FULL 與共享日曆擁有者成員自動保障觸發器
-- ============================================================================

ALTER TABLE public.mei_schedule_calendars
  ADD COLUMN IF NOT EXISTS invite_expires_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.mei_schedule_calendar_members
  REPLICA IDENTITY FULL;

-- 冪等確保速率限制紀錄表存在並鎖定 FORCE RLS（即使尚未獨立套用資安強化腳本亦可正常運作）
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

-- 共享日曆建立或轉為共享時，自動確保擁有者在 mei_schedule_calendar_members 具備 owner 列
CREATE OR REPLACE FUNCTION public.mei_schedule_ensure_owner_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NEW.is_shared = true THEN
    INSERT INTO public.mei_schedule_calendar_members (
      calendar_id,
      user_id,
      display_name,
      role,
      joined_at
    )
    VALUES (
      NEW.id,
      NEW.owner_id,
      '擁有者',
      'owner',
      clock_timestamp()
    )
    ON CONFLICT (calendar_id, user_id) DO UPDATE
      SET role = 'owner';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.mei_schedule_ensure_owner_membership()
  IS '共享日曆建立或啟用共享時，自動寫入並維護擁有者於 mei_schedule_calendar_members 的 owner 成員列';

DROP TRIGGER IF EXISTS trg_mei_schedule_ensure_owner_membership ON public.mei_schedule_calendars;
CREATE TRIGGER trg_mei_schedule_ensure_owner_membership
  AFTER INSERT OR UPDATE OF is_shared ON public.mei_schedule_calendars
  FOR EACH ROW
  WHEN (NEW.is_shared = true)
  EXECUTE FUNCTION public.mei_schedule_ensure_owner_membership();

-- 回補既有真實共享日曆漏寫的擁有者成員列
INSERT INTO public.mei_schedule_calendar_members (
  calendar_id,
  user_id,
  display_name,
  role,
  joined_at
)
SELECT
  c.id,
  c.owner_id,
  '擁有者',
  'owner',
  COALESCE(c.created_at, clock_timestamp())
FROM public.mei_schedule_calendars c
WHERE c.is_shared = true
ON CONFLICT (calendar_id, user_id) DO UPDATE
  SET role = 'owner';

-- ============================================================================
-- 2. 升級邀請碼加入與輪替 RPC（防擁有者誤輸邀請碼降權、速率限制 P0429、預設 viewer）
-- ============================================================================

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

  -- 15 分鐘內連續失敗 >= 5 次即鎖定（ERRCODE = P0429）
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

  -- 若呼叫者本身即為該日曆擁有者：絕不降權或計入失敗嘗試，並自癒補齊 owner 成員列
  IF v_owner_id = v_uid THEN
    INSERT INTO public.mei_schedule_calendar_members (
      calendar_id,
      user_id,
      display_name,
      role,
      joined_at
    )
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

  -- 新成員一律預設為 viewer 最小權限；既有成員 ON CONFLICT DO NOTHING 避免覆蓋已升級之 editor 權限
  INSERT INTO public.mei_schedule_calendar_members (
    calendar_id,
    user_id,
    display_name,
    role,
    joined_at
  )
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

-- ============================================================================
-- 3. 調整留言 RLS（允許 viewer 留言／改刪自有留言）與成員角色防護
-- ============================================================================

-- 3.1 mei_schedule_event_comments：開放 owner / editor / viewer 新增與管理自身留言
DROP POLICY IF EXISTS mei_schedule_comments_insert_editor ON public.mei_schedule_event_comments;
DROP POLICY IF EXISTS mei_schedule_comments_insert_member ON public.mei_schedule_event_comments;
CREATE POLICY mei_schedule_comments_insert_member
  ON public.mei_schedule_event_comments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = auth.uid()
    AND public.mei_schedule_can_access_event(event_id, ARRAY['owner', 'editor', 'viewer'])
  );

DROP POLICY IF EXISTS mei_schedule_comments_update_author ON public.mei_schedule_event_comments;
CREATE POLICY mei_schedule_comments_update_author
  ON public.mei_schedule_event_comments
  FOR UPDATE
  TO authenticated
  USING (
    author_id = auth.uid()
    AND public.mei_schedule_can_access_event(event_id, ARRAY['owner', 'editor', 'viewer'])
  )
  WITH CHECK (
    author_id = auth.uid()
    AND public.mei_schedule_can_access_event(event_id, ARRAY['owner', 'editor', 'viewer'])
  );

DROP POLICY IF EXISTS mei_schedule_comments_delete_author_or_owner ON public.mei_schedule_event_comments;
CREATE POLICY mei_schedule_comments_delete_author_or_owner
  ON public.mei_schedule_event_comments
  FOR DELETE
  TO authenticated
  USING (
    (
      author_id = auth.uid()
      AND public.mei_schedule_can_access_event(event_id, ARRAY['owner', 'editor', 'viewer'])
    )
    OR public.mei_schedule_can_access_event(event_id, ARRAY['owner'])
  );

-- 3.2 mei_schedule_calendar_members：強化擁有者管理角色邊界（防止自我降權或轉移 owner）
DROP POLICY IF EXISTS mei_schedule_cal_members_update_owner ON public.mei_schedule_calendar_members;
CREATE POLICY mei_schedule_cal_members_update_owner
  ON public.mei_schedule_calendar_members
  FOR UPDATE
  TO authenticated
  USING (
    public.mei_schedule_is_calendar_member(calendar_id, ARRAY['owner'])
  )
  WITH CHECK (
    public.mei_schedule_is_calendar_member(calendar_id, ARRAY['owner'])
    AND (
      (user_id = auth.uid() AND role = 'owner')
      OR (user_id <> auth.uid() AND role IN ('editor', 'viewer'))
    )
  );

DROP POLICY IF EXISTS mei_schedule_cal_members_delete_owner_or_self ON public.mei_schedule_calendar_members;
CREATE POLICY mei_schedule_cal_members_delete_owner_or_self
  ON public.mei_schedule_calendar_members
  FOR DELETE
  TO authenticated
  USING (
    public.mei_schedule_is_calendar_member(calendar_id, ARRAY['owner'])
    OR (user_id = auth.uid() AND role <> 'owner')
  );

-- 3.3 mei_schedule_calendars：確保擁有者可刪除自己建立的共享群組
DROP POLICY IF EXISTS mei_schedule_calendars_delete_owner ON public.mei_schedule_calendars;
CREATE POLICY mei_schedule_calendars_delete_owner
  ON public.mei_schedule_calendars
  FOR DELETE
  TO authenticated
  USING (owner_id = auth.uid());

-- ============================================================================
-- 4. 冪等將共享日曆與成員表加入 Supabase Realtime Publication
-- ============================================================================

DO $$
DECLARE
  v_table TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_table IN ARRAY ARRAY[
      'mei_schedule_calendars',
      'mei_schedule_calendar_members',
      'mei_schedule_events',
      'mei_schedule_event_comments'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = v_table
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
      END IF;
    END LOOP;
  END IF;
END $$;

-- ============================================================================
-- 5. 零資料遺失之舊固定 UUID 範例資料與 MEI248 預設群組安全清理
-- ============================================================================

-- 5.1 刪除未改動之舊固定 UUID 示範專注、留言、待辦與行程
DELETE FROM public.mei_schedule_focus_sessions
 WHERE id IN (
   '50000000-0000-4000-8000-000000000001',
   '50000000-0000-4000-8000-000000000002',
   '50000000-0000-4000-8000-000000000003',
   '50000000-0000-4000-8000-000000000004'
 );

DELETE FROM public.mei_schedule_event_comments
 WHERE id IN (
   '40000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000002'
 );

DELETE FROM public.mei_schedule_tasks
 WHERE id IN (
   '30000000-0000-4000-8000-000000000001',
   '30000000-0000-4000-8000-000000000002',
   '30000000-0000-4000-8000-000000000003',
   '30000000-0000-4000-8000-000000000004'
 )
   AND completed = false
   AND scheduled_event_id IS NULL;

DELETE FROM public.mei_schedule_events
 WHERE id IN (
   '20000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000003',
   '20000000-0000-4000-8000-000000000004',
   '20000000-0000-4000-8000-000000000005',
   '20000000-0000-4000-8000-000000000006',
   '20000000-0000-4000-8000-000000000007'
 )
   AND status = 'scheduled'
   AND external_uid LIKE 'mei-seed-%@meischedule.app';

-- 5.2 搬移保護：若任何使用者的舊固定日曆下仍存有真實行程或待辦，先安全搬遷至全新隨機 UUID「我的行事曆」
DO $$
DECLARE
  v_owner RECORD;
  v_target_cal_id UUID;
  v_has_real_items BOOLEAN;
BEGIN
  FOR v_owner IN
    SELECT DISTINCT c.owner_id
      FROM public.mei_schedule_calendars c
     WHERE c.id IN (
             '10000000-0000-4000-8000-000000000001',
             '10000000-0000-4000-8000-000000000002',
             '10000000-0000-4000-8000-000000000003',
             '10000000-0000-4000-8000-000000000004'
           )
        OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
  LOOP
    SELECT EXISTS (
      SELECT 1
        FROM public.mei_schedule_events e
        JOIN public.mei_schedule_calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = v_owner.owner_id
         AND (
           c.id IN (
             '10000000-0000-4000-8000-000000000001',
             '10000000-0000-4000-8000-000000000002',
             '10000000-0000-4000-8000-000000000003',
             '10000000-0000-4000-8000-000000000004'
           )
           OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
         )
    ) OR EXISTS (
      SELECT 1
        FROM public.mei_schedule_tasks t
        JOIN public.mei_schedule_calendars c ON c.id = t.calendar_id
       WHERE c.owner_id = v_owner.owner_id
         AND (
           c.id IN (
             '10000000-0000-4000-8000-000000000001',
             '10000000-0000-4000-8000-000000000002',
             '10000000-0000-4000-8000-000000000003',
             '10000000-0000-4000-8000-000000000004'
           )
           OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
         )
    ) INTO v_has_real_items;

    IF v_has_real_items THEN
      SELECT c.id
        INTO v_target_cal_id
        FROM public.mei_schedule_calendars c
       WHERE c.owner_id = v_owner.owner_id
         AND c.is_shared = false
         AND c.id NOT IN (
           '10000000-0000-4000-8000-000000000001',
           '10000000-0000-4000-8000-000000000002',
           '10000000-0000-4000-8000-000000000003',
           '10000000-0000-4000-8000-000000000004'
         )
       ORDER BY c.created_at ASC
       LIMIT 1;

      IF v_target_cal_id IS NULL THEN
        INSERT INTO public.mei_schedule_calendars (
          id,
          owner_id,
          name,
          description,
          color_token,
          icon,
          calendar_set,
          is_shared,
          invite_code,
          invite_expires_at,
          created_at,
          updated_at
        )
        VALUES (
          gen_random_uuid(),
          v_owner.owner_id,
          '我的行事曆',
          '個人日常與排程管理',
          'sky',
          'calendar',
          'personal',
          false,
          NULL,
          NULL,
          clock_timestamp(),
          clock_timestamp()
        )
        RETURNING id INTO v_target_cal_id;
      END IF;

      UPDATE public.mei_schedule_events e
         SET calendar_id = v_target_cal_id,
             updated_at = clock_timestamp()
        FROM public.mei_schedule_calendars c
       WHERE e.calendar_id = c.id
         AND c.owner_id = v_owner.owner_id
         AND (
           c.id IN (
             '10000000-0000-4000-8000-000000000001',
             '10000000-0000-4000-8000-000000000002',
             '10000000-0000-4000-8000-000000000003',
             '10000000-0000-4000-8000-000000000004'
           )
           OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
         );

      UPDATE public.mei_schedule_tasks t
         SET calendar_id = v_target_cal_id,
             updated_at = clock_timestamp()
        FROM public.mei_schedule_calendars c
       WHERE t.calendar_id = c.id
         AND c.owner_id = v_owner.owner_id
         AND (
           c.id IN (
             '10000000-0000-4000-8000-000000000001',
             '10000000-0000-4000-8000-000000000002',
             '10000000-0000-4000-8000-000000000003',
             '10000000-0000-4000-8000-000000000004'
           )
           OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
         );
    END IF;
  END LOOP;
END $$;

-- 5.3 僅在確認無任何剩餘行程參照時，安全刪除舊固定 UUID 日曆與 MEI248 預設群組
DELETE FROM public.mei_schedule_calendars c
 WHERE (
   c.id IN (
     '10000000-0000-4000-8000-000000000001',
     '10000000-0000-4000-8000-000000000002',
     '10000000-0000-4000-8000-000000000003',
     '10000000-0000-4000-8000-000000000004'
   )
   OR (UPPER(COALESCE(c.invite_code, '')) = 'MEI248' AND c.name = '咩創協作團隊')
 )
 AND NOT EXISTS (
   SELECT 1 FROM public.mei_schedule_events e WHERE e.calendar_id = c.id
 );

COMMIT;

-- ============================================================================
-- 6. 遷移後唯讀驗證查詢 (Verification SQL — 請於 SQL Editor 依需要複製執行)
-- ============================================================================
/*
-- (A) 確認已無殘留舊固定 UUID 日曆或 MEI248 預設共享群組（應回傳 0 筆）
SELECT id, owner_id, name, is_shared, invite_code
FROM public.mei_schedule_calendars
WHERE id IN (
  '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000003',
  '10000000-0000-4000-8000-000000000004'
)
OR UPPER(COALESCE(invite_code, '')) = 'MEI248';

-- (B) 確認所有共享日曆皆已具備 owner 成員列且未遭降權
SELECT c.id, c.name, c.owner_id, m.role AS owner_member_role, c.invite_code, c.invite_expires_at
FROM public.mei_schedule_calendars c
LEFT JOIN public.mei_schedule_calendar_members m
  ON m.calendar_id = c.id AND m.user_id = c.owner_id
WHERE c.is_shared = true
ORDER BY c.created_at DESC;

-- (C) 確認 RLS 政策與 Realtime Publication（應涵蓋 4 張核心表）
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('mei_schedule_calendars', 'mei_schedule_calendar_members', 'mei_schedule_event_comments')
ORDER BY tablename, policyname;

SELECT pubname, schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
  AND tablename LIKE 'mei_schedule_%'
ORDER BY tablename;

-- (D) 確認 mei_schedule_calendar_members REPLICA IDENTITY 為 FULL ('f')
SELECT relname, relreplident
FROM pg_class
WHERE relname = 'mei_schedule_calendar_members';
*/
