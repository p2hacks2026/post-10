-- 開発用の架空ポーズ pose_dev_apose と、それを使う2つのシチュエーション（静止ポーズJSON方式の動作確認用）
--
-- * マイグレーションではない。ローカル・開発用DBにだけ手動で入れる（本番用DBには入れない）。
-- * ボーンの回転はオイラー角から手計算した値（A字の立ち姿）。FBX・Mixamo などの素材から抽出した
--   データではないので、リポジトリに置ける。
-- * 何度実行しても同じ結果になる（同じ pose_id・revision があれば何もしない）。
-- * 既存の pose_001 は変更しない。描画情報のない旧ポーズを抽選から外す手順は
--   dev_disable_legacy_poses.sql（別ファイル。実行は任意）を使う。
--
-- 実行例（ローカル。リポジトリ直下。project_id が otuge の場合）:
--   docker exec -i supabase_db_otuge psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/seeds/dev/static_pose_dev.sql
-- 確認: 最後の SELECT に scn_dev_apose_station・scn_dev_apose_evening の2行（is_active = t、
--       material_pose_id = pose_dev_apose）が表示される。

BEGIN;

-- 素材（骨格データ）の poseId は pose_dev_apose の1つ。シチュエーション（scenarioId =
-- pose_versions.pose_id）を2つ登録し、同じ骨格データを再利用する。原案・説明・時間帯は
-- シチュエーションごとに別。
INSERT INTO public.pose_versions (
  pose_id, revision, asset_url, frame_seconds, description, draft_body,
  camera_id, display_settings, license_note, credit_text, is_active, window_start, window_end
)
SELECT s.scenario_id, 1, 'dev-handmade:pose_dev_apose', 0.000, s.description, s.draft_body,
  'cheki_fullbody_angle', r.display_settings,
  'Development-only fictional pose hand-authored by the OTUGE team (no third-party source). Not for public release.',
  'OTUGE Dev Pose', true, s.window_start, s.window_end
FROM (VALUES
  ('scn_dev_apose_station',
   '両腕を体の横に少し開いて下ろし、まっすぐ前を見て立っているポーズ',
   '駅の改札を抜けたところで、ふと立ち止まって深呼吸すると、今日の予定がすっきり整理できそう。',
   NULL::time, NULL::time),
  ('scn_dev_apose_evening',
   '夕方の帰り道で、両腕を下ろして立ち止まり、前を見ているポーズ',
   '夕方の帰り道でふと立ち止まると、見慣れた景色の中に小さな変化を見つけて少しうれしくなりそう。',
   '17:00'::time, '19:55'::time)
) AS s(scenario_id, description, draft_body, window_start, window_end)
CROSS JOIN (SELECT $json${
    "renderFormat": "otuge-pose-render-v1",
    "poseId": "pose_dev_apose",
    "backgroundId": "bg_dev_gradient",
    "camera": {
      "width": 672,
      "height": 928,
      "fov": 34,
      "near": 0.01,
      "far": 100,
      "position": [1.38, 0.88, 3.45],
      "lookAt": [0.0, 0.8, 0.0],
      "scaleWithAvatar": true,
      "referenceModelScale": 0.894
    },
    "staticPose": {
      "format": "otuge-static-pose-v1",
      "coordinateSystem": "vrm1-normalized-humanoid",
      "hipsPosition": { "yRatio": 1.0, "inPlace": true },
      "bones": {
        "hips": [0, 0, 0, 1],
        "spine": [0.043619, 0, 0, 0.999048],
        "neck": [-0.087156, 0, 0, 0.996195],
        "leftUpperArm": [0, 0, -0.5, 0.866025],
        "rightUpperArm": [0, 0, 0.5, 0.866025],
        "leftLowerArm": [0, 0, -0.087156, 0.996195],
        "rightLowerArm": [0, 0, 0.087156, 0.996195]
      }
    }
  }$json$::jsonb AS display_settings) AS r
ON CONFLICT (pose_id, revision) DO NOTHING;

COMMIT;

SELECT pose_id AS scenario_id, revision, is_active, camera_id,
       display_settings->>'poseId' AS material_pose_id,
       display_settings->>'backgroundId' AS background_id,
       octet_length(display_settings::text) AS display_settings_bytes
FROM public.pose_versions
WHERE display_settings->>'poseId' = 'pose_dev_apose'
ORDER BY pose_id, revision;
