import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('فقط نقش برتر نمایش داده می‌شود: admin > CE > بازدیدکننده', async () => {
  const source = read('lib/auth-client.ts');
  assert.match(source, /export function pickPrimaryRole/);
  assert.match(source, /admin: 3/);
  assert.match(source, /creditEvaluation: 2/);
  assert.match(source, /creditEvaluation: 'CE'/);
  assert.match(source, /return formatRoleShortFa\(pickPrimaryRole\(roles\)\)/);
});

test('کلاینت گزارش هم فقط برترین نقش را نشان می‌دهد', () => {
  const report = read('../backend/services/legacy-report/assets/client.js');
  assert.match(report, /function primaryRoleLabel\(roles\)/);
  assert.match(report, /badge\.textContent = primaryRoleLabel\(roles\)/);
  assert.doesNotMatch(report, /roles\.map\(\(r\) => ROLE_FA\[r\] \|\| r\)\.join/);
});

test('هاور دکمهٔ اصلی ورود روشن/سفید نمی‌شود', () => {
  const css = read('app/login/login.css');
  assert.match(css, /\.lgn-btn\.lgn-btn-primary:hover:not\(:disabled\)[\s\S]{0,220}color: #ffffff/);
  assert.match(css, /--glass-accent-hover/);
});

test('blوک‌های adm-bank-foot و adm-bank-metrics پس‌زمینه را ارث می‌برند', () => {
  const css = read('app/admin/admin.css');
  assert.match(css, /\.adm-bank-metrics,\n\.adm-bank-foot \{\n  background: inherit;/);
});

test('دکمهٔ اصلی پنل ادمین در حالت عادی هم آبی می‌ماند (قواعد پایانی بر بلوک شیشه‌ای اولویت دارند)', () => {
  const css = read('app/admin/admin.css');

  // بلوک شیشه‌ای و قاعدهٔ روشن‌کردن دکمه‌ها در حالت لایت
  const glassBtn = css.indexOf('-webkit-backdrop-filter: blur(16px) saturate(150%);');
  const lightBtn = css.indexOf(':root[data-theme="light"] .adm-btn,');
  // قاعدهٔ نهاییِ دکمهٔ اصلی
  const finalPrimary = css.indexOf('.adm-btn.adm-btn-primary,\n.adm-btn.adm-btn-primary:link,');

  assert.ok(glassBtn > 0 && lightBtn > 0 && finalPrimary > 0, 'همهٔ بلوک‌های مربوط باید موجود باشند');
  assert.ok(
    finalPrimary > glassBtn && finalPrimary > lightBtn,
    'قاعدهٔ دکمهٔ اصلی باید بعد از بلوک شیشه‌ای/لایت بیاید تا پس‌زمینهٔ آبی در حالت عادی بازنویسی نشود',
  );

  const tail = css.slice(finalPrimary);
  assert.match(tail, /:root\[data-theme="light"\] \.adm-btn\.adm-btn-primary/);
  assert.match(tail, /background-image: linear-gradient\(135deg, #003ea4 0%, #0b5ed7 58%, #0ea5e9 100%\)/);
  // هاور و حالت غیرفعال هم پوشش داده شده‌اند
  assert.match(tail, /\.adm-btn\.adm-btn-primary:hover:not\(:disabled\)/);
  assert.match(tail, /\.adm-btn\.adm-btn-primary:disabled/);
});

test('جست‌وجوی جدول با debounce به API پایگاه داده می‌رود و شمارنده را از نتایج سرور می‌گیرد', () => {
  const client = read('../backend/services/legacy-report/assets/client.js');
  const render = read('../backend/services/legacy-report/render.js');
  const reportBuilder = read('../backend/services/legacy-report/report-builder.js');
  const adminCss = read('app/admin/admin.css');
  assert.match(client, /search\.addEventListener\('input'/);
  assert.match(client, /\}, 500\)/);
  assert.match(client, /table-search-spinner/);
  assert.match(reportBuilder, /\.ce-live-bar\{position:sticky;top:82px/);
  assert.match(reportBuilder, /@keyframes ce-search-spin/);
  assert.match(adminCss, /\.adm-topbar\s*\{\s*position: sticky;\s*top: 0;/);
  assert.match(client, /params\.set\('search',state\.search\)/);
  assert.match(client, /نمایش \$\{numberFormat\.format\(rows\.length\)\} از \$\{numberFormat\.format\(state\.total\)\} نتیجه/);
  assert.match(client, /data-search-caption/);
  assert.match(client, /data-search-count/);
  assert.doesNotMatch(client, /row\.hidden = !!query/);
  assert.match(render, /data-list-type=/);
  assert.match(render, /placeholder="جست‌وجو در همهٔ گزارش‌های پایگاه داده/);
});

test('هدر ادمین تمام‌عرض است و خاموشی فقط اجراهای در حال اجرا را interrupted می‌کند', () => {
  const glassCss = read('app/admin/glass-redesign.css');
  const ingestion = read('../backend/services/ingestion/ingestion.service.js');
  assert.match(glassCss, /\.adm-topbar::before\s*\{[^}]*width:100vw/);
  assert.match(ingestion, /FROM day_runs WHERE status = 'running' AND updated_at/);
  assert.doesNotMatch(ingestion, /WHERE status IN \('running','partial'\)/);
});

test('CSS پنل ادمین برای اسکرول از backdrop blur و background ثابت استفاده نمی‌کند', () => {
  const css = read('app/admin/glass-redesign.css');
  assert.doesNotMatch(css, /background-attachment:fixed/);
  assert.match(css, /Scroll-performance:[\s\S]*?backdrop-filter:none/);
  assert.match(css, /\.adm-bank-grid \.adm-card:hover \{ transform:none/);
});

test('نام تهران در متن‌های داشبورد ادمین نمایش داده نمی‌شود', () => {
  const admin = read('app/admin/AdminClient.tsx');
  assert.doesNotMatch(admin, /تهران/);
  assert.ok(admin.includes('<span>ساعت سرور</span>'));
  assert.match(admin, /زمان اجرای بعدی:/);
});

test('پایش اجراها فقط پنج جاب آخر را نشان می‌دهد و جزئیات گام‌ها پیش‌فرض بسته است', () => {
  const monitor = read('app/admin/JobsMonitor.tsx');
  const css = read('app/admin/admin.css');
  assert.ok(monitor.includes('.sort((a, b) => createdAtMs(b) - createdAtMs(a))'));
  assert.ok(monitor.includes('.slice(0, 5)'));
  assert.match(monitor, /<details className="adm-job-steps">/);
  assert.match(css, /\.adm-job-card\s*\{[^}]*padding:\s*9px 12px/s);
  assert.match(css, /\.adm-job-steps > summary\s*\{/);
});

test('نام CreditEvaluation در داشبورد و جزئیات گزارش یکپارچه است و هدر جزئیات تمام‌عرض می‌ماند', () => {
  const login = read('app/login/page.tsx');
  const report = read('../backend/services/legacy-report/render.js');
  const viewer = read('../backend/services/legacy-report/assets/viewer.js');
  const viewerCss = read('../backend/services/legacy-report/assets/viewer.css');
  assert.match(login, /CreditEvaluation/);
  assert.match(report, /CreditEvaluation/);
  assert.match(viewer, /CreditEvaluation/);
  assert.match(viewerCss, /\.viewer > :not\(\.detail-topbar\)/);
  assert.match(viewerCss, /\.detail-topbar\s*\{[^}]*width:\s*100%/s);
  assert.match(viewerCss, /font-family:\s*Inter,\s*"Segoe UI",\s*system-ui/);
  assert.match(viewerCss, /\.toolbar\s*\{[^}]*border-radius:\s*18px/s);
  assert.match(viewerCss, /\.toolbar button\s*\{[^}]*min-height:\s*42px/s);
  assert.match(viewerCss, /\.toolbar #copyJson\s*\{[^}]*background:\s*linear-gradient/s);
});
