import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BRAND_CONFIG } from '../src/config/brand';
import { CUSTOMER_AUTH_COOKIE_NAME } from '../src/config/env';
import { LEGAL_PLACEHOLDERS } from '../src/config/legal';
import { RIDER_RECOVERY_COOKIE_NAME } from '../src/lib/auth/rider-password-recovery';

const ROOT = process.cwd();

function readText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

test('GBEMIDEBE Brand Identity: BRAND_CONFIG, palette, and metadata.json are updated without introducing new colours', () => {
  assert.equal(BRAND_CONFIG.name, 'GBEMIDEBE');
  assert.equal(BRAND_CONFIG.tokens.primaryNavy, '#001231');
  assert.equal(BRAND_CONFIG.tokens.orange, '#FF6A0D');
  assert.equal(BRAND_CONFIG.tokens.teal, '#08847B');
  assert.equal(BRAND_CONFIG.tokens.tealBright, '#24A997');
  assert.equal(BRAND_CONFIG.tokens.cream, '#FFF6E9');

  const metadata = JSON.parse(readText('metadata.json')) as { name: string };
  assert.equal(metadata.name, 'GBEMIDEBE');
});

test('GBEMIDEBE Assets: all 11 required brand images, favicons, and SVGs exist and contain no legacy brand text', () => {
  const requiredBinaryAssets = [
    'public/images/logo.png',
    'public/images/logo-cream.png',
    'public/images/gbemidebe-logo.png',
    'public/images/og.png',
    'public/logo.png',
    'public/favicon-32x32.png',
    'public/favicon.ico',
    'public/apple-touch-icon.png',
  ];

  for (const relPath of requiredBinaryAssets) {
    const abs = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(abs), `Missing required asset: ${relPath}`);
    const buf = fs.readFileSync(abs);
    assert.ok(buf.length > 200, `Asset ${relPath} appears empty or corrupt (${buf.length} bytes)`);
    if (relPath.endsWith('.png')) {
      assert.equal(buf[0], 0x89, `${relPath} must have a valid PNG signature`);
      assert.equal(buf[1], 0x50, `${relPath} must have a valid PNG signature`);
      assert.equal(buf[2], 0x4e, `${relPath} must have a valid PNG signature`);
      assert.equal(buf[3], 0x47, `${relPath} must have a valid PNG signature`);
    }
  }

  const requiredSvgAssets = [
    'public/logo.svg',
    'public/logo-wordmark.svg',
    'src/app/icon.svg',
  ];

  for (const relPath of requiredSvgAssets) {
    const svg = readText(relPath);
    assert.match(svg, /<svg\b/, `${relPath} must be a valid SVG`);
    assert.doesNotMatch(svg, /zogbem/i, `${relPath} must not contain old ZOGBEM brand text`);
  }

  const wordmarkSvg = readText('public/logo-wordmark.svg');
  assert.match(wordmarkSvg, /GBEMIDEBE/, 'public/logo-wordmark.svg must render GBEMIDEBE');
});

test('GBEMIDEBE CSS Tokens & Wordmark: --gbemidebe-* variables replace --zogbem-* and BrandWordmark renders live text', () => {
  const globalsCss = readText('src/app/globals.css');
  assert.match(globalsCss, /--gbemidebe-navy:\s*#001231/i);
  assert.match(globalsCss, /--gbemidebe-orange:\s*#ff6a0d/i);
  assert.match(globalsCss, /--gbemidebe-teal:\s*#08847b/i);
  assert.match(globalsCss, /--color-brand-teal-bright:\s*#24a997/i);
  assert.match(globalsCss, /--gbemidebe-cream:\s*#fff6e9/i);
  assert.doesNotMatch(globalsCss, /--zogbem-/i, 'No legacy --zogbem-* CSS custom properties should remain');

  const wordmark = readText('src/components/ui/BrandWordmark.tsx');
  assert.match(wordmark, /\/images\/logo-cream\.png/);
  assert.match(wordmark, /\/images\/logo\.png/);
  assert.match(wordmark, /\{BRAND_CONFIG\.name\}/, 'BrandWordmark must render live brand text from BRAND_CONFIG.name');
  assert.doesNotMatch(wordmark, /zogbem/i);

  const adminSignIn = readText('src/components/admin/AdminSignInScreen.tsx');
  assert.match(adminSignIn, /admin@example\.com/);
  assert.doesNotMatch(adminSignIn, /admin@zogbem\.example/i);
});

test('GBEMIDEBE UI Audit: zero customer, rider, admin, or public screens expose the legacy brand name', () => {
  const uiDirs = [
    path.join(ROOT, 'src/app'),
    path.join(ROOT, 'src/components'),
  ];

  // Explicitly permitted technical compatibility lines (protocol headers & internal Leaflet divIcon class hooks)
  const allowedTechnicalLine =
    /['"]X-Requested-With['"]\s*:\s*['"]ZOGBEM['"]|['"]x-zogbem-portal['"]|['"]X-Zogbem-Portal['"]|className:\s*['"]zogbem-(pickup-pin-wrapper|zone-label-wrapper|zone-vertex-handle|radius-center-handle)['"]|^\s*\/\/|^\s*\*/;

  const violations: string[] = [];

  for (const dir of uiDirs) {
    for (const absFile of walkFiles(dir, ['.ts', '.tsx'])) {
      const rel = path.relative(ROOT, absFile);
      const lines = fs.readFileSync(absFile, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/zogbem/i.test(line) && !allowedTechnicalLine.test(line)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found unexpected legacy brand references in UI/routes:\n${violations.join('\n')}`
  );
});

test('GBEMIDEBE Compatibility Guardrails: cookies, CSRF headers, realtime channels, URLs, package name, and Task B search are preserved', () => {
  assert.equal(CUSTOMER_AUTH_COOKIE_NAME, 'sb-zogbem-customer-auth-token');
  assert.equal(RIDER_RECOVERY_COOKIE_NAME, 'zogbem_rider_recovery');
  assert.equal(LEGAL_PLACEHOLDERS.websiteUrl, 'https://zogbem.vercel.app');

  const pkg = JSON.parse(readText('package.json')) as { name: string };
  assert.equal(pkg.name, 'zogbem');

  const csrfSource = readText('src/lib/auth/csrf.ts');
  assert.match(csrfSource, /xRequestedWith === 'ZOGBEM'/);

  const realtimeSource = readText('src/lib/realtime/rider-subscriptions.ts');
  assert.match(realtimeSource, /`zogbem:rider:\$\{riderProfileId\}`/);

  // Task B searchable pickup/destination feature remains intact
  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/customer/CustomerLocationSearch.tsx')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/app/api/customer/places/search/route.ts')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/lib/marketplace/place-search.ts')));
});
