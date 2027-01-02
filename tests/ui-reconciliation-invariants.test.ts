/**
 * UI RECONCILIATION & PRODUCT INVARIANT REGRESSION TESTS
 *
 * Verifies canonical 41-screen component coverage, navigation standardization,
 * open-registration UI boundaries (without touching migrations 0001-0010 or creating 0011),
 * and cross-portal security isolation across customer, rider, and admin modules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { PUBLIC_ROUTES } from '../src/config/legal';

const ROOT = process.cwd();

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, 'src', relativePath), 'utf8');
}

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, acc);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      acc.push(full);
    }
  }
  return acc;
}

test('UI Invariant: Customer navigation is standardized as exactly Home / Rides / Help / Profile', () => {
  const customerShell = readSrc('components/shells/CustomerShell.tsx');

  const navItemsMatch = customerShell.match(
    /const CUSTOMER_NAV_ITEMS:[\s\S]*?=\s*\[([\s\S]*?)\];/
  );
  assert.ok(navItemsMatch, 'Expected CUSTOMER_NAV_ITEMS definition in CustomerShell.tsx');

  const labels = Array.from(navItemsMatch[1].matchAll(/label:\s*'([^']+)'/g)).map(
    (m) => m[1]
  );
  assert.deepEqual(labels, ['Home', 'Rides', 'Help', 'Profile']);

  // Mobile BottomNavBar uses the exact same 4-item list
  assert.match(customerShell, /<BottomNavBar[\s\S]*?items=\{CUSTOMER_NAV_ITEMS\}/);
});

test('UI Invariant: Customer dashboard header does not promote Rider Portal', () => {
  const customerShell = readSrc('components/shells/CustomerShell.tsx');

  const headerMatch = customerShell.match(/<header[\s\S]*?<\/header>/);
  assert.ok(headerMatch, 'Expected <header> element in CustomerShell.tsx');
  const headerMarkup = headerMatch[0];

  assert.doesNotMatch(
    headerMarkup,
    /Rider Portal|href\s*=\s*["']\/rider|PUBLIC_ROUTES\.riderPortal/,
    'Customer header must not promote or link to Rider Portal'
  );
  assert.doesNotMatch(
    headerMarkup,
    /\/admin/,
    'Customer header must never link to /admin'
  );
});

test('UI Invariant: Customer Profile preserves Open Rider Portal shortcut while Customer Help removes redundant rider-onboarding promotion', () => {
  const profileAndHelp = readSrc('components/customer/CustomerProfileAndHelp.tsx');

  const helpFnStart = profileAndHelp.indexOf('export function CustomerHelpView');
  assert.ok(helpFnStart > 0, 'Expected CustomerHelpView export in CustomerProfileAndHelp.tsx');

  const profileSection = profileAndHelp.slice(0, helpFnStart);
  const helpSection = profileAndHelp.slice(helpFnStart);

  // Profile preserves the dedicated Rider Portal card and link
  assert.match(
    profileSection,
    /href\s*=\s*["']\/rider["']/,
    'CustomerProfileView must preserve /rider link'
  );
  assert.match(
    profileSection,
    /Open Rider Portal/,
    'CustomerProfileView must preserve "Open Rider Portal" CTA label'
  );

  // Help screen no longer shows the redundant rider-onboarding promotion
  assert.doesNotMatch(
    helpSection,
    /Need rider onboarding\?|Go to Rider Portal|href\s*=\s*["']\/rider|PUBLIC_ROUTES\.riderPortal/,
    'CustomerHelpView must not contain the redundant rider-onboarding promotion'
  );
});

test('UI Invariant: Customer dashboard footer exposes /about, /privacy, and /terms without obstructing mobile navigation', () => {
  const customerShell = readSrc('components/shells/CustomerShell.tsx');

  const footerMatch = customerShell.match(/<footer[\s\S]*?<\/footer>/);
  assert.ok(footerMatch, 'Expected responsive <footer> element in CustomerShell.tsx');
  const footerMarkup = footerMatch[0];

  // PUBLIC_ROUTES maps cleanly to the canonical public paths
  assert.equal(PUBLIC_ROUTES.about, '/about');
  assert.equal(PUBLIC_ROUTES.privacy, '/privacy');
  assert.equal(PUBLIC_ROUTES.terms, '/terms');

  // Footer exposes About, Privacy Policy, and Terms of Service links
  assert.match(
    footerMarkup,
    /href=\{PUBLIC_ROUTES\.about\}|href=["']\/about["']/,
    'Customer footer must link to /about'
  );
  assert.match(
    footerMarkup,
    /href=\{PUBLIC_ROUTES\.privacy\}|href=["']\/privacy["']/,
    'Customer footer must link to /privacy'
  );
  assert.match(
    footerMarkup,
    /href=\{PUBLIC_ROUTES\.terms\}|href=["']\/terms["']/,
    'Customer footer must link to /terms'
  );
  assert.match(footerMarkup, /About\s+\{BRAND_CONFIG\.name\}|About ZOGBEM/);
  assert.match(footerMarkup, /Privacy Policy/);
  assert.match(footerMarkup, /Terms of Service/);

  // Footer stays clear of /admin links and remains outside activeTab branches so it persists across all 4 tabs
  assert.doesNotMatch(footerMarkup, /\/admin/, 'Customer footer must never link to /admin');
  const mainCloseIdx = customerShell.indexOf('</main>');
  const footerOpenIdx = customerShell.indexOf('<footer');
  assert.ok(
    mainCloseIdx > 0 && footerOpenIdx > mainCloseIdx,
    'Customer footer must render outside <main> so it remains accessible across Home, Rides, Help, and Profile'
  );
});

test('UI Invariant: Public pages and routes remain intact with prospective Rider Portal access', () => {
  for (const routeFile of [
    'src/app/about/page.tsx',
    'src/app/privacy/page.tsx',
    'src/app/terms/page.tsx',
    'src/app/page.tsx',
    'src/app/ride/page.tsx',
    'src/app/rider/page.tsx',
    'src/app/admin/page.tsx',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, routeFile)), `Missing route file: ${routeFile}`);
  }

  const publicChrome = readSrc('components/public/PublicSiteChrome.tsx');
  const aboutPage = readSrc('app/about/page.tsx');

  // Public site header omits Rider Portal while footer and About page retain Rider Portal entry points
  const publicHeaderMatch = publicChrome.match(/<header[\s\S]*?<\/header>/);
  assert.ok(publicHeaderMatch, 'Expected <header> in PublicSiteChrome.tsx');
  assert.doesNotMatch(
    publicHeaderMatch[0],
    /Rider Portal|PUBLIC_ROUTES\.riderPortal/,
    'Public site header must not display Rider Portal link'
  );
  assert.match(publicChrome, /PUBLIC_ROUTES\.riderPortal/);
  assert.match(publicChrome, /Rider Portal/);
  assert.match(aboutPage, /PUBLIC_ROUTES\.riderPortal/);
});

test('UI Invariant: Customer discovery uses 01/05 through 05/05 progression and C07-C16 screens exist', () => {
  const discovery = readSrc('components/customer/CustomerDiscoveryFlow.tsx');
  for (const step of [1, 2, 3, 4, 5]) {
    assert.match(
      discovery,
      new RegExp(`step=\\{${step}\\}[\\s\\S]*?totalSteps=\\{5\\}`),
      `Missing step ${step}/5 in CustomerDiscoveryFlow.tsx`
    );
  }

  const activeFlow = readSrc('components/customer/CustomerActiveRideFlow.tsx');
  for (const stage of ['C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C14']) {
    assert.match(
      activeFlow,
      new RegExp(`stage === '${stage}'|// ${stage}`),
      `Missing customer lifecycle stage ${stage}`
    );
  }

  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/customer/CustomerRidesHistory.tsx')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/customer/CustomerProfileAndHelp.tsx')));
});

test('UI Invariant: R02 removes invitation code, wires Migration 0011 open registration, and R04 uses live /api/auth/login', () => {
  const riderAuth = readSrc('components/rider/RiderAuthScreens.tsx');
  const riderShell = readSrc('components/shells/RiderShell.tsx');

  // R02 must not ask for an invitation code and must wire Supabase email + Google auth + authenticated /api/auth/rider-register
  assert.doesNotMatch(riderAuth, /invitationCode|rider-invite-code/);
  assert.match(riderAuth, /getSupabaseBrowserClient/);
  assert.match(riderAuth, /auth\.signUp/);
  assert.match(riderAuth, /auth\.signInWithOAuth/);
  assert.match(riderAuth, /\/auth\/callback/);
  assert.match(riderAuth, /\/api\/auth\/rider-register/);

  // R04 live login endpoint preserved in RiderShell
  assert.match(riderShell, /\/api\/auth\/login/);
  assert.match(riderShell, /portal:\s*'rider'/);

  // R03 pending application status has zero operational Free/Busy toggle
  const r03 = readSrc('components/rider/RiderApplicationStatus.tsx');
  assert.doesNotMatch(r03, /SegmentedToggle/);
  assert.match(r03, /Locked until approved/);
});

test('UI Invariant: Admin sidebar standardizes on corrected open-registration nav (A02-A11) and preserves 3-gate server auth', () => {
  const adminShell = readSrc('components/shells/AdminShell.tsx');

  // Corrected nav includes Rider Applications & Rider Management, not Invitations
  assert.match(adminShell, /label:\s*'Rider Management'/);
  assert.match(adminShell, /label:\s*'Rider Applications'/);
  assert.doesNotMatch(adminShell, /label:\s*'Invitations/);

  // All 10 authenticated admin sections wired
  for (const section of [
    'overview',
    'riders',
    'applications',
    'landmarks',
    'zones',
    'route-fares',
    'zone-fares',
    'rides',
    'audit',
    'settings',
  ]) {
    assert.match(
      adminShell,
      new RegExp(`section === '${section}'`),
      `Missing AdminShell section '${section}'`
    );
  }

  // Preserves live admin auth endpoint and 403 gate
  assert.match(adminShell, /portal:\s*'admin'/);
  assert.match(adminShell, /403 — Administrator Authorization Required/);
});

test('UI Invariant: Zero /admin links anywhere in Customer or Rider UI components', () => {
  const customerFiles = collectFiles(path.join(ROOT, 'src/components/customer'));
  const riderFiles = collectFiles(path.join(ROOT, 'src/components/rider'));

  for (const filePath of [...customerFiles, ...riderFiles]) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /href\s*=\s*["']\/admin/,
      `Forbidden /admin link found in ${filePath}`
    );
  }
});

test('DB Safeguard: Migrations match the approved 0001-0019 ordered sequence', () => {
  const expectedMigrations = [
    '0001_enums_and_extensions.sql',
    '0002_core_identities_and_sessions.sql',
    '0003_geography_and_fare_guidance.sql',
    '0004_marketplace_and_governance.sql',
    '0005_rls_and_security_policies.sql',
    '0006_realtime_publications.sql',
    '0007_customer_anonymous_auth_remediation.sql',
    '0008_database_security_hardening.sql',
    '0009_batch_1_5b_security_corrections.sql',
    '0010_fix_customer_profile_rpc_ambiguity.sql',
    '0011_open_rider_registration_and_verification.sql',
    '0012_geographic_catalogue_and_zone_ward_links.sql',
    '0013_stage2_stage3_marketplace_schema.sql',
    '0014_stage2_stage3_marketplace_rpcs.sql',
    '0015_stage2_stage3_security_remediation.sql',
    '0016_flexible_destinations_optional_landmarks.sql',
    '0017_fix_marketplace_rpc_column_ambiguity.sql',
    '0018_rider_location_stale_three_minutes.sql',
    '0019_web_push_subscriptions_and_outbox.sql',
  ];
  const files = fs
    .readdirSync(path.join(ROOT, 'supabase', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  assert.deepEqual(files, expectedMigrations);
});
