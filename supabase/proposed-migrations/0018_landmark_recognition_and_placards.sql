-- ============================================================================
-- PROPOSED MIGRATION (FOR HUMAN REVIEW — NOT APPLIED AUTOMATICALLY)
-- 0018_landmark_recognition_and_placards.sql
--
-- Purpose:
--   1. Support real-world area-based landmark recognition on `public.landmarks`
--      via optional GeoJSON polygon boundaries (`boundary_geojson`) and
--      configurable inner/outer recognition radii (`recognition_radius_meters`,
--      `nearby_radius_meters`).
--   2. Support scalable discovery (~20+ landmarks per service zone) via
--      optional `popularity_rank`, compact map placard labels
--      (`placard_short_label`), and optional verified landmark illustrations
--      (`image_url`).
--
-- Non-destructive & backwards-compatible:
--   - All columns are nullable or carry safe defaults.
--   - Does NOT modify fare tables, directional guidance, pricing triggers,
--     service-zone validation, or existing RLS policies.
--   - To deploy after review, move this file into `supabase/migrations/` and
--     update the migration inventory check accordingly.
-- ============================================================================

BEGIN;

ALTER TABLE public.landmarks
  ADD COLUMN IF NOT EXISTS boundary_geojson JSONB,
  ADD COLUMN IF NOT EXISTS recognition_radius_meters INTEGER,
  ADD COLUMN IF NOT EXISTS nearby_radius_meters INTEGER,
  ADD COLUMN IF NOT EXISTS popularity_rank INTEGER,
  ADD COLUMN IF NOT EXISTS placard_short_label TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'landmarks_boundary_geojson_shape_chk'
      AND conrelid = 'public.landmarks'::regclass
  ) THEN
    ALTER TABLE public.landmarks
      ADD CONSTRAINT landmarks_boundary_geojson_shape_chk
      CHECK (
        boundary_geojson IS NULL
        OR (
          jsonb_typeof(boundary_geojson) = 'object'
          AND boundary_geojson ->> 'type' IN ('Polygon', 'MultiPolygon', 'Feature')
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'landmarks_recognition_radius_bounds_chk'
      AND conrelid = 'public.landmarks'::regclass
  ) THEN
    ALTER TABLE public.landmarks
      ADD CONSTRAINT landmarks_recognition_radius_bounds_chk
      CHECK (
        recognition_radius_meters IS NULL
        OR (recognition_radius_meters >= 25 AND recognition_radius_meters <= 1500)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'landmarks_nearby_radius_bounds_chk'
      AND conrelid = 'public.landmarks'::regclass
  ) THEN
    ALTER TABLE public.landmarks
      ADD CONSTRAINT landmarks_nearby_radius_bounds_chk
      CHECK (
        nearby_radius_meters IS NULL
        OR (
          nearby_radius_meters >= 50
          AND nearby_radius_meters <= 3000
          AND (
            recognition_radius_meters IS NULL
            OR nearby_radius_meters >= recognition_radius_meters
          )
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'landmarks_popularity_rank_positive_chk'
      AND conrelid = 'public.landmarks'::regclass
  ) THEN
    ALTER TABLE public.landmarks
      ADD CONSTRAINT landmarks_popularity_rank_positive_chk
      CHECK (popularity_rank IS NULL OR popularity_rank >= 1);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'landmarks_placard_short_label_len_chk'
      AND conrelid = 'public.landmarks'::regclass
  ) THEN
    ALTER TABLE public.landmarks
      ADD CONSTRAINT landmarks_placard_short_label_len_chk
      CHECK (
        placard_short_label IS NULL
        OR (char_length(btrim(placard_short_label)) BETWEEN 2 AND 24)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_landmarks_zone_active_verified_popularity
  ON public.landmarks (zone_id, is_active, is_verified, popularity_rank NULLS LAST, name)
  WHERE is_active = TRUE AND is_verified = TRUE;

COMMENT ON COLUMN public.landmarks.boundary_geojson IS
  'Optional GeoJSON Polygon/MultiPolygon representing the landmark recognition area for "At [Landmark]" matching. Display/context only; never overrides customer coordinates or fare calculation.';

COMMENT ON COLUMN public.landmarks.recognition_radius_meters IS
  'Optional inner recognition radius in meters used for "At [Landmark]" when boundary_geojson is null.';

COMMENT ON COLUMN public.landmarks.nearby_radius_meters IS
  'Optional outer recognition radius in meters used for "Near [Landmark]" contextual recognition.';

COMMENT ON COLUMN public.landmarks.popularity_rank IS
  'Optional ascending rank (1 = most popular) used to surface key landmarks first when a zone has 20+ entries.';

COMMENT ON COLUMN public.landmarks.placard_short_label IS
  'Optional concise label (max 24 chars) displayed inside compact Leaflet map placards.';

COMMENT ON COLUMN public.landmarks.image_url IS
  'Optional relative public asset path for landmark discovery cards.';

COMMIT;
