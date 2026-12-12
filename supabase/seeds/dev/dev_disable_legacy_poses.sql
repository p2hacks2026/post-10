-- 描画情報のない旧ポーズ（display_settings = '{}'、例: pose_001）を抽選対象から外す（開発用DB向け）
--
-- * 変えるのは is_active だけ。ポーズの内容（説明・原案・描画設定）は変更しない
--   （is_active は不変トリガーの対象外。公開済みのオツゲは元のポーズ版を参照したまま）。
-- * 描画できるポーズが1件も有効でない場合は何もせずに中止する（抽選できるポーズが0件になり、
--   初回生成が no_active_pose で失敗するのを防ぐ）。
-- * 元に戻すとき: UPDATE public.pose_versions SET is_active = true WHERE pose_id = 'pose_001';
--
-- 実行例（ローカル。リポジトリ直下。static_pose_dev.sql の後に実行）:
--   docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/seeds/dev/dev_disable_legacy_poses.sql
-- 確認: 最後の SELECT で、有効（is_active = t）な行がすべて has_render = t になっている。

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.pose_versions WHERE is_active AND display_settings <> '{}'::jsonb
  ) THEN
    RAISE EXCEPTION 'no active pose with render settings; register one before disabling legacy poses';
  END IF;
END;
$$;

UPDATE public.pose_versions
SET is_active = false
WHERE is_active
  AND display_settings = '{}'::jsonb;

COMMIT;

SELECT pose_id, revision, is_active, display_settings <> '{}'::jsonb AS has_render
FROM public.pose_versions
ORDER BY pose_id, revision;
