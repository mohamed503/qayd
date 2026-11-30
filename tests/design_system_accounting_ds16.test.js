import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');

test('DS-16 [1/3] — سلامة جميع شاشات المحاسبة الست (114A–114D) ومركز الفواتير (.pv-shell) دون تغيير في الهيكلة', () => {
  for (const id of ['id="qaydCoaTreeCard"', 'id="qaydVouchersCard"', 'id="qaydJournalEntryCard"', 'id="qaydJournalBookCard"', 'id="qaydBalancesCard"', 'id="qaydAccountingSettingsCard"', 'id="qaydJeBalanceBadge"', 'id="qaydHashChainBadge"']) {
    assert.ok(indexHtml.includes(id), `Missing accounting UI element: ${id}`);
  }
  assert.ok(indexHtml.includes('.pv-shell'), 'Pro Vouchers workbench (.pv-shell) must remain intact');
});

test('DS-16 [2/3] — عزل الأرقام والأكواد المالية وتوحيد شارات الفواتير (.pv-badge-ok/warn/err) على التوكنز الدلالية', () => {
  assert.ok(tokensCss.includes('#qaydCoaTreeCard .qayd-coa-cur-pill'), 'COA currency pills must enforce numeric isolation');
  assert.ok(tokensCss.includes('.pv-badge-ok') && tokensCss.includes('var(--ds-ok)'), '.pv-badge-ok must consume --ds-ok');
  assert.ok(tokensCss.includes('.pv-badge-warn') && tokensCss.includes('var(--ds-warn)'), '.pv-badge-warn must consume --ds-warn');
  assert.ok(tokensCss.includes('.pv-badge-err') && tokensCss.includes('var(--ds-danger)'), '.pv-badge-err must consume --ds-danger');
  assert.ok(tokensCss.includes('.pv-cell-input:focus-visible'), 'Voucher grid inputs must have :focus-visible');
});

test('DS-16 [3/3] — تطابق النسخة المستقلة بايت-ببايت واحتواؤها على عقد DS-16', () => {
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html byte-for-byte');
  assert.ok(distHtml.includes('#qaydCoaTreeCard .qayd-coa-cur-pill'), 'dist standalone HTML must include DS-16 accounting rules');
});
