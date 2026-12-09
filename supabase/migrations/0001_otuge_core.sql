-- OTUGE Core Schema, Constraints, RLS Policies, and Private Storage Boundaries
-- Tasks: T005 (data-model.md entities, state invariants, owner/publish isolation)

-- ============================================================================
-- 1. Utility Trigger Functions
-- ============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. Avatar Versions (分身の版)
-- ============================================================================

CREATE TABLE public.avatar_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bucket_id text NOT NULL DEFAULT 'avatars',
  object_key text NOT NULL,
  byte_size bigint NOT NULL,
  media_type text NOT NULL DEFAULT 'application/octet-stream',
  request_key text NULL,
  status text NOT NULL DEFAULT 'uploading',
  registered_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT avatar_versions_bucket_check CHECK (bucket_id = 'avatars'),
  CONSTRAINT avatar_versions_object_key_unique UNIQUE (object_key),
  CONSTRAINT avatar_versions_id_user_unique UNIQUE (id, user_id),
  CONSTRAINT avatar_versions_user_request_key_unique UNIQUE (user_id, request_key),
  CONSTRAINT avatar_versions_byte_size_check CHECK (byte_size > 0 AND byte_size <= 52428800),
  CONSTRAINT avatar_versions_media_type_check CHECK (btrim(media_type) <> ''),
  CONSTRAINT avatar_versions_request_key_check CHECK (request_key IS NULL OR btrim(request_key) <> ''),
  CONSTRAINT avatar_versions_status_check CHECK (status IN ('uploading', 'ready')),
  CONSTRAINT avatar_versions_object_key_valid_check CHECK (
    object_key LIKE (user_id::text || '/%')
    AND object_key NOT LIKE '%..%'
    AND lower(object_key) NOT LIKE '%.ply'
  ),
  CONSTRAINT avatar_versions_status_registered_at_check CHECK (
    (status = 'uploading' AND registered_at IS NULL)
    OR (status = 'ready' AND registered_at IS NOT NULL)
  )
);

CREATE INDEX avatar_versions_user_status_idx
  ON public.avatar_versions (user_id, status);

CREATE OR REPLACE FUNCTION public.enforce_avatar_version_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.bucket_id IS DISTINCT FROM OLD.bucket_id
     OR NEW.object_key IS DISTINCT FROM OLD.object_key THEN
    RAISE EXCEPTION 'avatar_versions ownership and object_key cannot be mutated'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'ready' THEN
    IF NEW.status IS DISTINCT FROM 'ready' THEN
      RAISE EXCEPTION 'cannot revert ready avatar_version back to uploading'
        USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.byte_size IS DISTINCT FROM OLD.byte_size
       OR NEW.media_type IS DISTINCT FROM OLD.media_type
       OR NEW.registered_at IS DISTINCT FROM OLD.registered_at
       OR NEW.request_key IS DISTINCT FROM OLD.request_key THEN
      RAISE EXCEPTION 'confirmed avatar_version metadata is immutable'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER avatar_versions_enforce_immutability
  BEFORE UPDATE ON public.avatar_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_avatar_version_immutability();

CREATE TRIGGER avatar_versions_set_updated_at
  BEFORE UPDATE ON public.avatar_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 3. Profiles (プロフィール)
-- ============================================================================

CREATE TABLE public.profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  occupation text NULL,
  about text NULL,
  gender text NULL,
  birth_date date NULL,
  active_avatar_version_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_gender_check CHECK (gender IS NULL OR btrim(gender) <> ''),
  CONSTRAINT profiles_birth_date_check CHECK (birth_date IS NULL OR birth_date >= DATE '1900-01-01'),
  CONSTRAINT profiles_required_fields_pair_check CHECK (
    (occupation IS NULL AND about IS NULL)
    OR (
      occupation IS NOT NULL
      AND btrim(occupation) <> ''
      AND about IS NOT NULL
      AND btrim(about) <> ''
    )
  ),
  CONSTRAINT profiles_active_avatar_fk FOREIGN KEY (active_avatar_version_id, user_id)
    REFERENCES public.avatar_versions(id, user_id)
);

CREATE INDEX profiles_active_avatar_idx
  ON public.profiles (active_avatar_version_id);

CREATE OR REPLACE FUNCTION public.enforce_profile_active_avatar_ready()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.active_avatar_version_id IS NOT NULL THEN
    -- Let profiles_active_avatar_fk enforce cross-owner rejection (23503),
    -- while enforcing ready status when the avatar belongs to the same user (23514).
    IF EXISTS (
      SELECT 1
      FROM public.avatar_versions av
      WHERE av.id = NEW.active_avatar_version_id
        AND av.user_id = NEW.user_id
        AND av.status <> 'ready'
    ) THEN
      RAISE EXCEPTION 'active_avatar_version_id must reference a ready avatar_version owned by the user'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER profiles_enforce_active_avatar_ready
  BEFORE INSERT OR UPDATE OF active_avatar_version_id, user_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_profile_active_avatar_ready();

CREATE TRIGGER profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. LLM Consents (LLM同意)
-- ============================================================================

CREATE TABLE public.llm_consents (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  notice_version text NOT NULL,
  allowed_fields_version text NOT NULL,
  allowed_fields text[] NOT NULL DEFAULT ARRAY['occupation', 'about']::text[],
  consented_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT llm_consents_notice_version_check CHECK (btrim(notice_version) <> ''),
  CONSTRAINT llm_consents_allowed_fields_version_check CHECK (btrim(allowed_fields_version) <> ''),
  CONSTRAINT llm_consents_allowed_fields_check CHECK (cardinality(allowed_fields) > 0)
);

CREATE TRIGGER llm_consents_set_updated_at
  BEFORE UPDATE ON public.llm_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 5. Pose Versions (ポーズの版)
-- ============================================================================

CREATE TABLE public.pose_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pose_id text NOT NULL,
  revision integer NOT NULL,
  asset_url text NOT NULL,
  frame_seconds numeric(8,3) NOT NULL,
  description text NOT NULL,
  draft_body text NOT NULL,
  camera_id text NOT NULL DEFAULT 'default',
  display_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  license_note text NOT NULL,
  credit_text text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pose_versions_pose_revision_unique UNIQUE (pose_id, revision),
  CONSTRAINT pose_versions_pose_id_check CHECK (btrim(pose_id) <> ''),
  CONSTRAINT pose_versions_revision_check CHECK (revision >= 1),
  CONSTRAINT pose_versions_asset_url_check CHECK (btrim(asset_url) <> ''),
  CONSTRAINT pose_versions_frame_seconds_check CHECK (frame_seconds >= 0),
  CONSTRAINT pose_versions_description_check CHECK (btrim(description) <> ''),
  CONSTRAINT pose_versions_draft_body_check CHECK (char_length(btrim(draft_body)) BETWEEN 1 AND 120),
  CONSTRAINT pose_versions_camera_id_check CHECK (btrim(camera_id) <> ''),
  CONSTRAINT pose_versions_display_settings_check CHECK (jsonb_typeof(display_settings) = 'object'),
  CONSTRAINT pose_versions_license_note_check CHECK (btrim(license_note) <> ''),
  CONSTRAINT pose_versions_credit_text_check CHECK (btrim(credit_text) <> '')
);

CREATE OR REPLACE FUNCTION public.enforce_pose_version_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.pose_id IS DISTINCT FROM OLD.pose_id
     OR NEW.revision IS DISTINCT FROM OLD.revision
     OR NEW.asset_url IS DISTINCT FROM OLD.asset_url
     OR NEW.frame_seconds IS DISTINCT FROM OLD.frame_seconds
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.draft_body IS DISTINCT FROM OLD.draft_body
     OR NEW.camera_id IS DISTINCT FROM OLD.camera_id
     OR NEW.display_settings IS DISTINCT FROM OLD.display_settings THEN
    RAISE EXCEPTION 'pose_versions content attributes are immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER pose_versions_enforce_immutability
  BEFORE UPDATE ON public.pose_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_pose_version_immutability();

-- ============================================================================
-- 6. Fortune Slots (オツゲ枠)
-- ============================================================================

CREATE TABLE public.fortune_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  slot_kind text NOT NULL,
  avatar_version_id uuid NULL,
  pose_version_id uuid NULL REFERENCES public.pose_versions(id),
  generation bigint NOT NULL DEFAULT 1,
  scheduled_generate_at timestamptz NULL,
  scheduled_publish_at timestamptz NULL,
  publish_date date NULL,
  target_date date NULL,
  body text NULL,
  body_source text NULL,
  llm_error_code text NULL,
  status text NOT NULL DEFAULT 'scheduled',
  run_token uuid NULL,
  run_token_expires_at timestamptz NULL,
  published_at timestamptz NULL,
  prerendered_image_key text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fortune_slots_id_user_unique UNIQUE (id, user_id),
  CONSTRAINT fortune_slots_avatar_fk FOREIGN KEY (avatar_version_id, user_id)
    REFERENCES public.avatar_versions(id, user_id),
  CONSTRAINT fortune_slots_slot_kind_check CHECK (slot_kind IN ('initial', 'daily')),
  CONSTRAINT fortune_slots_generation_check CHECK (generation >= 1),
  CONSTRAINT fortune_slots_body_source_values_check CHECK (
    body_source IS NULL OR body_source IN ('llm', 'fallback_draft')
  ),
  CONSTRAINT fortune_slots_llm_error_code_values_check CHECK (
    llm_error_code IS NULL OR llm_error_code IN (
      'configuration',
      'upstream_auth',
      'rate_limit',
      'timeout',
      'upstream',
      'invalid_output'
    )
  ),
  CONSTRAINT fortune_slots_status_check CHECK (
    status IN ('scheduled', 'generating', 'ready', 'failed', 'paused', 'published')
  ),
  CONSTRAINT fortune_slots_dates_pair_check CHECK (
    (publish_date IS NULL AND target_date IS NULL)
    OR (publish_date IS NOT NULL AND target_date = publish_date + 1)
  ),
  CONSTRAINT fortune_slots_daily_schedule_window_check CHECK (
    slot_kind = 'initial'
    OR (
      publish_date IS NOT NULL
      AND target_date IS NOT NULL
      AND scheduled_generate_at IS NOT NULL
      AND scheduled_publish_at IS NOT NULL
      AND scheduled_publish_at >= scheduled_generate_at + interval '30 minutes'
      AND scheduled_publish_at <= scheduled_generate_at + interval '60 minutes'
      AND (scheduled_publish_at AT TIME ZONE 'Asia/Tokyo')::date = publish_date
    )
  ),
  CONSTRAINT fortune_slots_run_token_pair_check CHECK (
    (run_token IS NULL AND run_token_expires_at IS NULL)
    OR (run_token IS NOT NULL AND run_token_expires_at IS NOT NULL)
  ),
  CONSTRAINT fortune_slots_body_source_check CHECK (
    (body IS NULL AND body_source IS NULL)
    OR (body IS NOT NULL AND btrim(body) <> '' AND body_source IS NOT NULL)
  ),
  CONSTRAINT fortune_slots_llm_error_consistency_check CHECK (
    (body_source IS DISTINCT FROM 'llm' OR llm_error_code IS NULL)
    AND (body_source IS DISTINCT FROM 'fallback_draft' OR llm_error_code IS NOT NULL)
  ),
  CONSTRAINT fortune_slots_prerendered_image_key_check CHECK (
    prerendered_image_key IS NULL
    OR (
      prerendered_image_key LIKE (user_id::text || '/%')
      AND prerendered_image_key NOT LIKE '%..%'
      AND lower(prerendered_image_key) LIKE '%.png'
    )
  ),
  CONSTRAINT fortune_slots_state_invariants_check CHECK (
    (status = 'scheduled' AND published_at IS NULL AND body IS NULL)
    OR (
      status = 'generating'
      AND avatar_version_id IS NOT NULL
      AND pose_version_id IS NOT NULL
      AND run_token IS NOT NULL
      AND published_at IS NULL
    )
    OR (
      status = 'ready'
      AND avatar_version_id IS NOT NULL
      AND pose_version_id IS NOT NULL
      AND body IS NOT NULL
      AND published_at IS NULL
    )
    OR (status = 'failed' AND published_at IS NULL AND body IS NULL)
    OR (
      status = 'paused'
      AND slot_kind = 'initial'
      AND body IS NULL
      AND run_token IS NULL
      AND published_at IS NULL
    )
    OR (
      status = 'published'
      AND avatar_version_id IS NOT NULL
      AND pose_version_id IS NOT NULL
      AND body IS NOT NULL
      AND published_at IS NOT NULL
      AND publish_date IS NOT NULL
      AND target_date IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX fortune_slots_one_initial_per_user_idx
  ON public.fortune_slots (user_id)
  WHERE slot_kind = 'initial';

CREATE UNIQUE INDEX fortune_slots_one_daily_per_user_date_idx
  ON public.fortune_slots (user_id, publish_date)
  WHERE slot_kind = 'daily';

CREATE INDEX fortune_slots_user_status_idx
  ON public.fortune_slots (user_id, status);

CREATE INDEX fortune_slots_avatar_version_idx
  ON public.fortune_slots (avatar_version_id);

CREATE INDEX fortune_slots_pose_version_idx
  ON public.fortune_slots (pose_version_id);

CREATE TRIGGER fortune_slots_set_updated_at
  BEFORE UPDATE ON public.fortune_slots
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 7. User Delivery States (利用者の配信状態)
-- ============================================================================

CREATE TABLE public.user_delivery_states (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  delivery_enabled boolean NOT NULL DEFAULT true,
  generation bigint NOT NULL DEFAULT 1,
  resume_on date NULL,
  initial_completed_date date NULL,
  latest_fortune_slot_id uuid NULL,
  last_daily_scheduled_date date NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_delivery_states_generation_check CHECK (generation >= 1),
  CONSTRAINT user_delivery_states_resume_on_check CHECK (
    delivery_enabled = true OR resume_on IS NULL
  ),
  CONSTRAINT user_delivery_states_latest_slot_fk FOREIGN KEY (latest_fortune_slot_id, user_id)
    REFERENCES public.fortune_slots(id, user_id)
);

CREATE INDEX user_delivery_states_latest_slot_idx
  ON public.user_delivery_states (latest_fortune_slot_id);

CREATE TRIGGER user_delivery_states_set_updated_at
  BEFORE UPDATE ON public.user_delivery_states
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 8. Fortune Generation Inputs (生成入力 — Internal Only)
-- ============================================================================

CREATE TABLE public.fortune_generation_inputs (
  fortune_slot_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  run_token uuid NOT NULL,
  consent_notice_version text NOT NULL,
  consent_fields_version text NOT NULL,
  profile_snapshot jsonb NULL,
  avatar_version_id uuid NOT NULL,
  pose_version_id uuid NOT NULL REFERENCES public.pose_versions(id),
  pose_description_snapshot text NOT NULL,
  draft_body_snapshot text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fortune_generation_inputs_slot_fk FOREIGN KEY (fortune_slot_id, user_id)
    REFERENCES public.fortune_slots(id, user_id) ON DELETE CASCADE,
  CONSTRAINT fortune_generation_inputs_avatar_fk FOREIGN KEY (avatar_version_id, user_id)
    REFERENCES public.avatar_versions(id, user_id),
  CONSTRAINT fortune_generation_inputs_consent_notice_check CHECK (btrim(consent_notice_version) <> ''),
  CONSTRAINT fortune_generation_inputs_consent_fields_check CHECK (btrim(consent_fields_version) <> ''),
  CONSTRAINT fortune_generation_inputs_profile_snapshot_check CHECK (
    profile_snapshot IS NULL OR jsonb_typeof(profile_snapshot) = 'object'
  ),
  CONSTRAINT fortune_generation_inputs_pose_desc_check CHECK (btrim(pose_description_snapshot) <> ''),
  CONSTRAINT fortune_generation_inputs_draft_body_check CHECK (btrim(draft_body_snapshot) <> '')
);

CREATE INDEX fortune_generation_inputs_user_idx
  ON public.fortune_generation_inputs (user_id);

CREATE TRIGGER fortune_generation_inputs_set_updated_at
  BEFORE UPDATE ON public.fortune_generation_inputs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 9. Default Initialization for Newly Created Auth Users
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_delivery_states (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- ============================================================================
-- 10. Row Level Security (RLS) & Table Privileges
-- ============================================================================

ALTER TABLE public.avatar_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pose_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fortune_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_delivery_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fortune_generation_inputs ENABLE ROW LEVEL SECURITY;

-- Deny anonymous role completely across all tables
REVOKE ALL ON TABLE public.avatar_versions FROM anon;
REVOKE ALL ON TABLE public.profiles FROM anon;
REVOKE ALL ON TABLE public.llm_consents FROM anon;
REVOKE ALL ON TABLE public.pose_versions FROM anon;
REVOKE ALL ON TABLE public.fortune_slots FROM anon;
REVOKE ALL ON TABLE public.user_delivery_states FROM anon;
REVOKE ALL ON TABLE public.fortune_generation_inputs FROM anon;

-- All mutations from clients must go through otuge-api Edge Function
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.avatar_versions FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.profiles FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.llm_consents FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.pose_versions FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.fortune_slots FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.user_delivery_states FROM authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.fortune_generation_inputs FROM authenticated;

GRANT SELECT ON TABLE public.avatar_versions TO authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT SELECT ON TABLE public.llm_consents TO authenticated;
GRANT SELECT ON TABLE public.user_delivery_states TO authenticated;
GRANT SELECT ON TABLE public.pose_versions TO authenticated;
GRANT SELECT ON TABLE public.fortune_slots TO authenticated;
GRANT SELECT ON TABLE public.fortune_generation_inputs TO authenticated;

-- Own-row SELECT only for user-owned profile/consent/avatar/delivery tables
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY llm_consents_select_own
  ON public.llm_consents
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY avatar_versions_select_own
  ON public.avatar_versions
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY user_delivery_states_select_own
  ON public.user_delivery_states
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- Complete denial of direct client access to internal/unpublished tables
CREATE POLICY fortune_slots_deny_all_client_access
  ON public.fortune_slots
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY fortune_generation_inputs_deny_all_client_access
  ON public.fortune_generation_inputs
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY pose_versions_deny_all_client_access
  ON public.pose_versions
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- ============================================================================
-- 11. Private Storage Buckets & Owner/Publish-Gated Storage Policies
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('avatars', 'avatars', false, 52428800, NULL),
  ('fortune-images', 'fortune-images', false, 10485760, ARRAY['image/png']::text[])
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.can_upload_avatar_object(
  p_bucket_id text,
  p_object_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_bucket_id = 'avatars'
    AND p_object_name IS NOT NULL
    AND p_object_name LIKE (auth.uid()::text || '/%')
    AND p_object_name NOT LIKE '%..%'
    AND lower(p_object_name) NOT LIKE '%.ply'
    AND EXISTS (
      SELECT 1
      FROM public.avatar_versions av
      WHERE av.user_id = auth.uid()
        AND av.bucket_id = 'avatars'
        AND av.object_key = p_object_name
        AND av.status = 'uploading'
    );
$$;

CREATE OR REPLACE FUNCTION public.can_read_avatar_object(
  p_bucket_id text,
  p_object_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_bucket_id = 'avatars'
    AND p_object_name IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.avatar_versions av
      WHERE av.user_id = auth.uid()
        AND av.bucket_id = 'avatars'
        AND av.object_key = p_object_name
        AND av.status = 'ready'
        AND (
          EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.user_id = auth.uid()
              AND p.active_avatar_version_id = av.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.user_delivery_states uds
            JOIN public.fortune_slots fs
              ON fs.id = uds.latest_fortune_slot_id
             AND fs.user_id = uds.user_id
            WHERE uds.user_id = auth.uid()
              AND fs.status = 'published'
              AND fs.published_at IS NOT NULL
              AND fs.published_at <= now()
              AND fs.avatar_version_id = av.id
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION public.can_read_fortune_image_object(
  p_bucket_id text,
  p_object_name text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND p_bucket_id = 'fortune-images'
    AND p_object_name IS NOT NULL
    AND p_object_name LIKE (auth.uid()::text || '/%')
    AND EXISTS (
      SELECT 1
      FROM public.user_delivery_states uds
      JOIN public.fortune_slots fs
        ON fs.id = uds.latest_fortune_slot_id
       AND fs.user_id = uds.user_id
      WHERE uds.user_id = auth.uid()
        AND fs.status = 'published'
        AND fs.published_at IS NOT NULL
        AND fs.published_at <= now()
        AND fs.prerendered_image_key = p_object_name
    );
$$;

REVOKE ALL ON FUNCTION public.can_upload_avatar_object(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_read_avatar_object(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_read_fortune_image_object(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.can_upload_avatar_object(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_avatar_object(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_fortune_image_object(text, text) TO authenticated;

DROP POLICY IF EXISTS otuge_avatars_insert_own_uploading ON storage.objects;
DROP POLICY IF EXISTS otuge_avatars_select_own_authorized ON storage.objects;
DROP POLICY IF EXISTS otuge_fortune_images_select_own_published_latest ON storage.objects;

CREATE POLICY otuge_avatars_insert_own_uploading
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (public.can_upload_avatar_object(bucket_id, name));

CREATE POLICY otuge_avatars_select_own_authorized
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (public.can_read_avatar_object(bucket_id, name));

CREATE POLICY otuge_fortune_images_select_own_published_latest
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (public.can_read_fortune_image_object(bucket_id, name));
