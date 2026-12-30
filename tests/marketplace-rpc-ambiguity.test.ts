import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();

test('Migration 0017 fixes PL/pgSQL 42702 ambiguity across transition_ride_lifecycle, rider_accept_ride_request, accept_ride_offer, and admin_close_stuck_ride', () => {
  const sql = fs.readFileSync(
    path.join(
      ROOT,
      'supabase/migrations/0017_fix_marketplace_rpc_column_ambiguity.sql'
    ),
    'utf8'
  );

  // All 4 affected RPCs must be recreated with #variable_conflict use_column
  const expectedFunctions = [
    'public.transition_ride_lifecycle(',
    'public.rider_accept_ride_request(',
    'public.accept_ride_offer(',
    'public.admin_close_stuck_ride(',
  ];

  for (const fnSig of expectedFunctions) {
    assert.ok(
      sql.includes(`CREATE OR REPLACE FUNCTION ${fnSig}`),
      `Missing CREATE OR REPLACE FUNCTION ${fnSig}`
    );
  }

  const variableConflictDirectives = sql.match(
    /^#variable_conflict use_column$/gm
  );
  assert.equal(
    variableConflictDirectives?.length,
    4,
    'Every fixed RPC in Migration 0017 must declare #variable_conflict use_column'
  );

  // No unqualified WHERE ride_request_id = ... or AND status = ... inside UPDATE statements
  assert.doesNotMatch(
    sql,
    /WHERE\s+ride_request_id\s*=/i,
    'Unqualified WHERE ride_request_id = would trigger PostgreSQL 42702 ambiguity'
  );
  assert.doesNotMatch(
    sql,
    /AND\s+status\s*(=|IN)/i,
    'Unqualified AND status =/IN would trigger PostgreSQL 42702 ambiguity'
  );
  assert.doesNotMatch(
    sql,
    /COALESCE\(\s*(rider_en_route_at|arrived_at|responded_at)\s*,/i,
    'Unqualified COALESCE on RETURNS TABLE column would trigger PostgreSQL 42702 ambiguity'
  );

  // Verify qualified aliases are used for offers & request_notifications updates
  assert.match(sql, /UPDATE public\.offers AS o[\s\S]*?WHERE o\.ride_request_id = v_request\.id/);
  assert.match(
    sql,
    /UPDATE public\.request_notifications AS rn[\s\S]*?WHERE rn\.ride_request_id = v_request\.id/
  );
  assert.match(sql, /COALESCE\(rr\.rider_en_route_at, v_now\)/);
  assert.match(sql, /COALESCE\(rr\.arrived_at, v_now\)/);

  // Verify security boundaries & grants are preserved
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.transition_ride_lifecycle\(UUID, TEXT, TEXT\) FROM PUBLIC, anon;/
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.transition_ride_lifecycle\(UUID, TEXT, TEXT\) TO authenticated, service_role;/
  );
  assert.match(
    sql,
    /PERFORM app_private\.assert_rider_live_marketplace_eligibility/
  );
});
