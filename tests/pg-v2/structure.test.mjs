import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { BULK, connect, database, fails, token, uid, ID, ROLE } from './harness.mjs';

const FKS = `SELECT c.conname AS name, c.conrelid::regclass::text AS src, c.confrelid::regclass::text AS dst,
  c.confdeltype AS del, c.confupdtype AS upd,
  (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) AS cols,
  (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(c.confkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n) AS refs
  FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'app'::regnamespace ORDER BY 1`;

const FILL = `
  INSERT INTO app.password_credentials VALUES ('${ID.user(1)}', 'argon2id', substr(sha256('s'), 1, 16), NULL, 64, 1, 1, 1, sha256('v'));
  INSERT INTO app.email_tokens (id, token_hash, purpose, user_id, contact, expires_at) VALUES ('${uid(980001)}', sha256('a'), 'reset', '${ID.user(1)}', 'a@x.test', now());
  INSERT INTO app.login_devices (id, user_id, token_hash, expires_at) VALUES ('${uid(980002)}', '${ID.user(1)}', sha256('b'), now());
  INSERT INTO app.security_events (id, user_id, session_id, kind) VALUES ('${uid(980003)}', '${ID.user(1)}', '${uid(950001)}', 'test');
  INSERT INTO app.mfa_totp VALUES ('${ID.user(1)}', sha256('x') || sha256('y'), 1);
  INSERT INTO app.mfa_recovery_codes VALUES ('${ID.user(1)}', sha256('c'));
  INSERT INTO app.mfa_reset_requests (id, user_id, confirm_hash, cancel_hash) VALUES ('${uid(980004)}', '${ID.user(1)}', sha256('d'), sha256('e'));
  INSERT INTO app.roles (id, company_id, key, name) VALUES ('${uid(980010)}', '${ID.company(1)}', 'custom', 'خاص');
  INSERT INTO app.role_permissions VALUES ('${uid(980010)}', 'pos.discount');
  INSERT INTO app.role_limits VALUES ('${uid(980010)}', 'pos.discount_max_pct', 5);
  INSERT INTO app.permission_exceptions (id, company_id, membership_id, permission_key, effect, granted_by, branch_id) VALUES ('${uid(980011)}', '${ID.company(1)}', '${uid(1051)}', 'pos.sell', 'deny', '${ID.user(1)}', '${ID.branch(1)}');
  INSERT INTO app.ownership_offers (id, company_id, from_membership_id, to_membership_id, expires_at) VALUES ('${uid(980012)}', '${ID.company(1)}', '${uid(1051)}', '${uid(1052)}', now());
  INSERT INTO app.group_memberships (id, group_id, user_id) VALUES ('${uid(980013)}', '${uid(1)}', '${ID.user(1)}');
  INSERT INTO app.group_member_permissions VALUES ('${uid(980013)}', 'group.members.manage');
  INSERT INTO app.group_grants (id, group_id, group_membership_id, company_id, permission_key, granted_by) VALUES ('${uid(980014)}', '${uid(1)}', '${uid(980013)}', '${ID.company(1)}', 'group.reports.view', '${ID.user(1)}');
  INSERT INTO app.company_transfers (id, company_id, from_group_id, to_group_id, requested_by, expires_at) VALUES ('${uid(980015)}', '${ID.company(1)}', '${uid(1)}', '${uid(2)}', '${ID.user(1)}', now());
  INSERT INTO app.platform_admins VALUES ('${ID.user(1)}');
  INSERT INTO app.invitations (id, company_id, contact, token_hash, invited_by_membership_id, expires_at) VALUES ('${uid(980005)}', '${ID.company(1)}', 'i@x.test', sha256('f'), '${uid(1051)}', now()), ('${uid(980006)}', '${ID.company(2)}', 'j@x.test', sha256('g'), '${uid(2051)}', now());
  INSERT INTO app.invitation_grants (id, company_id, invitation_id, role_id) VALUES ('${uid(980016)}', '${ID.company(1)}', '${uid(980005)}', '${uid(980010)}');
  INSERT INTO app.operations (company_id, operation_id, type, payload_version, request_hash, actor_id, session_id) VALUES ('${ID.company(1)}', '${uid(980020)}', 'x.y', 1, sha256('o'), '${ID.user(1)}', '${uid(950001)}');
  INSERT INTO app.account_operations (user_id, operation_id, type, payload_version, request_hash, session_id) VALUES ('${ID.user(1)}', '${uid(980021)}', 'x.y', 1, sha256('o'), '${uid(950001)}');
  INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch) VALUES ('${ID.company(1)}', '${uid(980022)}', '${ID.user(1)}', 'act', 'role', '${uid(1)}', 1), ('${ID.company(2)}', '${uid(980023)}', '${ID.user(1)}', 'act', 'role', '${uid(1)}', 1);
  INSERT INTO app.audit_changes (company_id, event_id, field) VALUES ('${ID.company(1)}', '${uid(980022)}', 'name');
  INSERT INTO app.audit_seals (company_id, seq, epoch, from_tx, upto_tx, events, prev_hash, hash) VALUES ('${ID.company(1)}', 1, 1, 0, 1, 1, sha256('p'), sha256('h'));
  INSERT INTO app.outbox (id, company_id, topic, aggregate_key, entity_id) VALUES ('${uid(980024)}', '${ID.company(1)}', 'mail.invitation', 'key', '${uid(1)}');
  INSERT INTO app.outbox_attempts (outbox_id, attempt, outcome) VALUES ('${uid(980024)}', 1, 'failed');
  INSERT INTO app.jobs (id, company_id, kind, next_operation_id) VALUES ('${uid(980025)}', '${ID.company(1)}', 'x.yy', '${uid(1)}');
  INSERT INTO app.device_enrollments (id, company_id, token_hash, label, issued_by, expires_at) VALUES ('${uid(980030)}', '${ID.company(1)}', sha256('e1'), 'ج', '${ID.user(1)}', now()), ('${uid(980031)}', '${ID.company(2)}', sha256('e2'), 'ج', '${ID.user(1)}', now());
  INSERT INTO app.devices (id, company_id, enrollment_id, label, public_key, key_hash, status, approved_by, approved_at) VALUES
    ('${uid(980032)}', '${ID.company(1)}', '${uid(980030)}', 'ج', decode(repeat('ab', 91), 'hex'), sha256(decode(repeat('ab', 91), 'hex')), 'active', '${ID.user(1)}', now()),
    ('${uid(980033)}', '${ID.company(2)}', '${uid(980031)}', 'ج', decode(repeat('cd', 91), 'hex'), sha256(decode(repeat('cd', 91), 'hex')), 'active', '${ID.user(1)}', now());
  INSERT INTO app.device_assignments (id, company_id, device_id, register_id, epoch, started_by) VALUES ('${uid(980034)}', '${ID.company(1)}', '${uid(980032)}', '${ID.register(1)}', 1, '${ID.user(1)}');
  INSERT INTO app.device_sessions (id, company_id, device_id, token_hash, expires_at) VALUES ('${uid(980035)}', '${ID.company(1)}', '${uid(980032)}', sha256('d1'), now()), ('${uid(980036)}', '${ID.company(2)}', '${uid(980033)}', sha256('d2'), now());
  INSERT INTO app.member_pins (company_id, membership_id, salt, memory_kib, passes, parallelism, pepper_kid, verifier) VALUES ('${ID.company(1)}', '${uid(1051)}', substr(sha256('s'), 1, 16), 64, 1, 1, 1, sha256('p'));
  INSERT INTO app.operator_sessions (id, company_id, device_session_id, device_id, register_id, membership_id, user_id, token_hash, expires_at) VALUES ('${uid(980037)}', '${ID.company(1)}', '${uid(980035)}', '${uid(980032)}', '${ID.register(1)}', '${uid(1051)}', '${ID.user(1)}', sha256('o1'), now());
  INSERT INTO app.categories (company_id, id, parent_id, name, depth) VALUES ('${ID.company(1)}', '${uid(981001)}', NULL, 'ك', 1), ('${ID.company(2)}', '${uid(981002)}', NULL, 'ك', 1);
  INSERT INTO app.attribute_definitions (company_id, id, key, name) VALUES ('${ID.company(1)}', '${uid(981003)}', 'size', 'م'), ('${ID.company(2)}', '${uid(981004)}', 'size', 'م');
  INSERT INTO app.attribute_values (company_id, id, definition_id, value) VALUES ('${ID.company(1)}', '${uid(981005)}', '${uid(981003)}', 'S'), ('${ID.company(1)}', '${uid(981008)}', '${uid(981003)}', 'M'), ('${ID.company(2)}', '${uid(981007)}', '${uid(981004)}', 'S');
  INSERT INTO app.brands (company_id, id, name) VALUES ('${ID.company(1)}', '${uid(981210)}', 'ب'), ('${ID.company(2)}', '${uid(981211)}', 'ب'); -- R6-2B
  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit, brand_id) VALUES ('${ID.company(1)}', '${uid(981008)}', 'goods', 'ق', '${uid(981001)}', '${ID.activity(1)}', 'قطعة', '${uid(981210)}'), ('${ID.company(2)}', '${uid(981009)}', 'goods', 'ق', '${uid(981002)}', '${ID.activity(2)}', 'قطعة', '${uid(981211)}'); -- R6-2B: brand_id
  INSERT INTO app.product_options (company_id, product_id, definition_id, position) VALUES ('${ID.company(1)}', '${uid(981008)}', '${uid(981003)}', 1), ('${ID.company(2)}', '${uid(981009)}', '${uid(981004)}', 1);
  INSERT INTO app.product_variants (company_id, id, product_id, combo_key) VALUES ('${ID.company(1)}', '${uid(981010)}', '${uid(981008)}', '${uid(981005)}'), ('${ID.company(1)}', '${uid(981011)}', '${uid(981008)}', '${uid(981008)}'), ('${ID.company(2)}', '${uid(981012)}', '${uid(981009)}', '${uid(981007)}');
  INSERT INTO app.variant_values (company_id, product_id, variant_id, definition_id, value_id) VALUES ('${ID.company(1)}', '${uid(981008)}', '${uid(981010)}', '${uid(981003)}', '${uid(981005)}'), ('${ID.company(1)}', '${uid(981008)}', '${uid(981011)}', '${uid(981003)}', '${uid(981008)}'), ('${ID.company(2)}', '${uid(981009)}', '${uid(981012)}', '${uid(981004)}', '${uid(981007)}');
  INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor) VALUES ('${ID.company(1)}', '${uid(981013)}', '${uid(981010)}', 'كرتونة', 12), ('${ID.company(2)}', '${uid(981014)}', '${uid(981012)}', 'كرتونة', 12);
  INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id) VALUES ('${ID.company(1)}', 'B1', '${uid(981010)}', '${uid(981013)}');
  INSERT INTO app.variant_reference_costs (company_id, id, variant_id, cost, source, set_by) VALUES ('${ID.company(1)}', '${uid(981015)}', '${uid(981010)}', 1, 'مصدر', '${ID.user(1)}');
  INSERT INTO app.recipes (company_id, output_variant_id, component_variant_id, qty) VALUES ('${ID.company(1)}', '${uid(981010)}', '${uid(981011)}', 1);
  INSERT INTO app.template_applications (company_id, id, activity_id, template_key, version, applied_by) VALUES ('${ID.company(1)}', '${uid(981016)}', '${ID.activity(1)}', 'clothing', 1, '${ID.user(1)}');
  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id) VALUES ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(981010)}'), ('${ID.company(2)}', '${ID.warehouse(2)}', '${uid(981012)}');
  INSERT INTO app.stock_documents (company_id, id, type, branch_id, year, no, occurred_at, actor_id, operation_id) VALUES ('${ID.company(1)}', '${uid(981017)}', 'opening', '${ID.branch(1)}', 2000, 1, now(), '${ID.user(1)}', '${uid(1)}'), ('${ID.company(2)}', '${uid(981018)}', 'opening', '${ID.branch(2)}', 2000, 1, now(), '${ID.user(1)}', '${uid(1)}');
  INSERT INTO app.stock_drafts (company_id, id, kind, status, warehouse_id, doc_date, lines, document_id, created_by, updated_by) VALUES ('${ID.company(1)}', '${uid(981200)}', 'opening', 'posted', '${ID.warehouse(1)}', '2000-01-01', '[]', '${uid(981017)}', '${ID.user(1)}', '${ID.user(1)}'), ('${ID.company(2)}', '${uid(981201)}', 'opening', 'posted', '${ID.warehouse(2)}', '2000-01-01', '[]', '${uid(981018)}', '${ID.user(1)}', '${ID.user(1)}'); -- R6-2
  SET session_replication_role = replica; -- حركة بلا رصيد مطابق: نسخها يرفضه الحارس قبل المفتاح (SHADOWED)
  INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after) VALUES ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(981010)}', 1, '${uid(981017)}', 1, 1, 1, 1, 1), ('${ID.company(2)}', '${ID.warehouse(2)}', '${uid(981012)}', 1, '${uid(981018)}', 1, 1, 1, 1, 1);
  SET session_replication_role = origin;
  INSERT INTO app.stock_issues (company_id, id, warehouse_id, variant_id, on_hand, value, seq, ledger_on_hand, ledger_value, ledger_seq) VALUES ('${ID.company(1)}', '${uid(981019)}', '${ID.warehouse(1)}', '${uid(981010)}', 0, 0, 0, 1, 1, 1);
  INSERT INTO app.parties (company_id, id, kind, name) VALUES ('${ID.company(1)}', '${uid(982001)}', 'person', 'ز'), ('${ID.company(2)}', '${uid(982011)}', 'person', 'ز');
  INSERT INTO app.customers (company_id, party_id, phone) VALUES ('${ID.company(1)}', '${uid(982001)}', '+218910000001'), ('${ID.company(2)}', '${uid(982011)}', '+218910000002'); -- R6-1: E.164
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES ('${ID.company(1)}', '${uid(982001)}', '${ID.branch(1)}'), ('${ID.company(2)}', '${uid(982011)}', '${ID.branch(2)}');
  INSERT INTO app.reservation_policies (company_id, id, version, hold_hours, auto_release, unverified_open_max, cart_minutes, created_by) VALUES ('${ID.company(1)}', '${uid(982002)}', 1, 24, false, 2, 15, '${ID.user(1)}'), ('${ID.company(2)}', '${uid(982012)}', 1, 24, false, 2, 15, '${ID.user(1)}');
  INSERT INTO app.reservations (company_id, id, branch_id, year, no, warehouse_id, customer_id, source, policy_id, hold_status, confirm_by, created_by) VALUES
    ('${ID.company(1)}', '${uid(982003)}', '${ID.branch(1)}', 2000, 1, '${ID.warehouse(1)}', '${uid(982001)}', 'phone', '${uid(982002)}', 'held', now(), '${ID.user(1)}'),
    ('${ID.company(2)}', '${uid(982013)}', '${ID.branch(2)}', 2000, 1, '${ID.warehouse(2)}', '${uid(982011)}', 'phone', '${uid(982012)}', 'held', now(), '${ID.user(1)}');
  INSERT INTO app.reservation_lines (company_id, reservation_id, line_no, variant_id, qty) VALUES ('${ID.company(1)}', '${uid(982003)}', 1, '${uid(981010)}', 1), ('${ID.company(2)}', '${uid(982013)}', 1, '${uid(981012)}', 1);
  INSERT INTO app.reservation_events (company_id, id, reservation_id, type) VALUES ('${ID.company(1)}', '${uid(982004)}', '${uid(982003)}', 'reserved'), ('${ID.company(2)}', '${uid(982014)}', '${uid(982013)}', 'reserved');
  INSERT INTO app.carts (company_id, id, warehouse_id, expires_at) VALUES ('${ID.company(1)}', '${uid(982005)}', '${ID.warehouse(1)}', now()), ('${ID.company(2)}', '${uid(982015)}', '${ID.warehouse(2)}', now());
  INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, released, reservation_id, line_no) VALUES
    ('${ID.company(1)}', '${uid(982006)}', '${ID.warehouse(1)}', '${uid(981010)}', 'reservation', 1, 1, '${uid(982003)}', 1), ('${ID.company(2)}', '${uid(982016)}', '${ID.warehouse(2)}', '${uid(981012)}', 'reservation', 1, 1, '${uid(982013)}', 1);
  INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES
    ('${uid(983000)}', '${ID.company(1)}', '${ID.branch(1)}', 'TR98', 'عبور', 'transit'),
    ('${uid(983010)}', '${ID.company(2)}', '${ID.branch(2)}', 'TR98', 'عبور', 'transit');
  INSERT INTO app.stock_transfers (company_id, id, from_warehouse_id, to_warehouse_id, transit_warehouse_id, branch_id, year, no, status, created_by) VALUES
    ('${ID.company(1)}', '${uid(983001)}', '${ID.warehouse(1)}', '${ID.warehouse(1, 2)}', '${uid(983000)}', '${ID.branch(1)}', 2000, 1, 'draft', '${ID.user(1)}'),
    ('${ID.company(2)}', '${uid(983011)}', '${ID.warehouse(2)}', '${ID.warehouse(2, 2)}', '${uid(983010)}', '${ID.branch(2)}', 2000, 1, 'draft', '${ID.user(1)}');
  INSERT INTO app.stock_transfer_lines (company_id, transfer_id, line_no, variant_id, qty) VALUES
    ('${ID.company(1)}', '${uid(983001)}', 1, '${uid(981010)}', 1),
    ('${ID.company(2)}', '${uid(983011)}', 1, '${uid(981012)}', 1);
  INSERT INTO app.count_sessions (company_id, id, warehouse_id, branch_id, year, no, policy, scope, status, started_by, document_id) VALUES
    ('${ID.company(1)}', '${uid(983002)}', '${ID.warehouse(1)}', '${ID.branch(1)}', 2000, 1, 'freeze', 'warehouse', 'open', '${ID.user(1)}', '${uid(981017)}'),
    ('${ID.company(2)}', '${uid(983012)}', '${ID.warehouse(2)}', '${ID.branch(2)}', 2000, 1, 'freeze', 'warehouse', 'open', '${ID.user(1)}', '${uid(981018)}');
  INSERT INTO app.count_lines (company_id, session_id, variant_id, snapshot_qty, snapshot_seq) VALUES
    ('${ID.company(1)}', '${uid(983002)}', '${uid(981010)}', 0, 0),
    ('${ID.company(2)}', '${uid(983012)}', '${uid(981012)}', 0, 0);
  INSERT INTO app.warehouse_freezes (company_id, warehouse_id, count_session_id) VALUES
    ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(983002)}'),
    ('${ID.company(2)}', '${ID.warehouse(2)}', '${uid(983012)}');
  INSERT INTO app.lots (company_id, id, variant_id, lot_no) VALUES
    ('${ID.company(1)}', '${uid(984001)}', '${uid(981010)}', 'LOT1'),
    ('${ID.company(2)}', '${uid(984011)}', '${uid(981012)}', 'LOT1');
  INSERT INTO app.lot_balances (company_id, warehouse_id, variant_id, lot_id) VALUES
    ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(981010)}', '${uid(984001)}'),
    ('${ID.company(2)}', '${ID.warehouse(2)}', '${uid(981012)}', '${uid(984011)}');
  INSERT INTO app.movement_lots (company_id, warehouse_id, variant_id, seq, lot_id, qty_delta) VALUES
    ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(981010)}', 1, '${uid(984001)}', 1);
  INSERT INTO app.claim_lots (company_id, claim_id, lot_id, qty, released) VALUES
    ('${ID.company(1)}', '${uid(982006)}', '${uid(984001)}', 1, 1);
  INSERT INTO app.substitution_groups (company_id, id, name) VALUES
    ('${ID.company(1)}', '${uid(984002)}', 'بدائل'),
    ('${ID.company(2)}', '${uid(984012)}', 'بدائل');
  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit) VALUES ('${ID.company(1)}', '${uid(981098)}', 'goods', 'ق2', '${uid(981001)}', '${ID.activity(1)}', 'قطعة');
  INSERT INTO app.substitution_members (company_id, group_id, product_id) VALUES
    ('${ID.company(1)}', '${uid(984002)}', '${uid(981008)}');
  INSERT INTO app.serial_units (company_id, id, variant_id, lot_id, warehouse_id, disposition) VALUES
    ('${ID.company(1)}', '${uid(985001)}', '${uid(981010)}', '${uid(984001)}', '${ID.warehouse(1)}', 'stock'),
    ('${ID.company(2)}', '${uid(985011)}', '${uid(981012)}', '${uid(984011)}', '${ID.warehouse(2)}', 'stock');
  INSERT INTO app.stock_transfer_units (company_id, transfer_id, line_no, unit_id, state) VALUES
    ('${ID.company(1)}', '${uid(983001)}', 1, '${uid(985001)}', 'picked'), ('${ID.company(2)}', '${uid(983011)}', 1, '${uid(985011)}', 'picked'); -- R6-2B
  INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES
    ('${ID.company(1)}', '${uid(985001)}', 'sn', 'SN985001');
  INSERT INTO app.movement_serials (company_id, warehouse_id, variant_id, seq, unit_id) VALUES
    ('${ID.company(1)}', '${ID.warehouse(1)}', '${uid(981010)}', 1, '${uid(985001)}');
  INSERT INTO app.claim_serials (company_id, claim_id, unit_id, open) VALUES
    ('${ID.company(1)}', '${uid(982006)}', '${uid(985001)}', false);
  INSERT INTO app.branch_availability_settings (company_id, branch_id) VALUES
    ('${ID.company(1)}', '${ID.branch(1)}'), ('${ID.company(2)}', '${ID.branch(2)}');
  INSERT INTO app.stock_requests (company_id, id, kind, requester_branch_id, requester_register_id, supplier_branch_id, supplier_warehouse_id, status, requested_by, customer_id, answer_by, transfer_id, year, no) VALUES
    ('${ID.company(1)}', '${uid(986001)}', 'ship_here', '${ID.branch(1)}', '${ID.register(1)}', '${ID.branch(1, 2)}', '${ID.warehouse(1, 2)}', 'requested', '${ID.user(1)}', '${uid(982001)}', now() + interval '1 hour', '${uid(983001)}', 2000, 1),
    ('${ID.company(2)}', '${uid(986011)}', 'ship_here', '${ID.branch(2)}', '${ID.register(2)}', '${ID.branch(2, 2)}', '${ID.warehouse(2, 2)}', 'requested', '${ID.user(1)}', '${uid(982011)}', now() + interval '1 hour', '${uid(983011)}', 2000, 1);
  INSERT INTO app.stock_request_lines (company_id, request_id, line_no, variant_id, qty, suggested_variant_id) VALUES
    ('${ID.company(1)}', '${uid(986001)}', 1, '${uid(981010)}', 1, '${uid(981011)}'),
    ('${ID.company(2)}', '${uid(986011)}', 1, '${uid(981012)}', 1, '${uid(981012)}');
  INSERT INTO app.document_counters (company_id, branch_id, doc_type, year, last_no) VALUES ('${ID.company(1)}', '${ID.branch(1)}', 'invoice', 2026, 1);
  INSERT INTO app.cost_centers (company_id, id, code, name, parent_id) VALUES
    ('${ID.company(1)}', '${uid(987001)}', 'CC1', 'م', NULL), ('${ID.company(2)}', '${uid(987011)}', 'CC1', 'م', NULL),
    ('${ID.company(1)}', '${uid(987002)}', 'CC2', 'م', '${uid(987001)}');
  INSERT INTO app.dimension_definitions (company_id, id, key, name) VALUES
    ('${ID.company(1)}', '${uid(987003)}', 'truck', 'ش'), ('${ID.company(2)}', '${uid(987013)}', 'truck', 'ش');
  INSERT INTO app.dimension_values (company_id, id, definition_id, code, name) VALUES
    ('${ID.company(1)}', '${uid(987004)}', '${uid(987003)}', 'T1', 'ش1'), ('${ID.company(2)}', '${uid(987014)}', '${uid(987013)}', 'T1', 'ش1');
  INSERT INTO app.posting_rule_sets (company_id, id, event_key, version, valid_from, drafted_by) VALUES
    ('${ID.company(1)}', '${uid(987005)}', 'sale', 1, '2030-01-01', '${ID.user(1)}'), ('${ID.company(2)}', '${uid(987015)}', 'sale', 1, '2030-01-01', '${ID.user(1)}');
  INSERT INTO app.posting_rule_lines (company_id, rule_set_id, event_key, line_no, group_no, side, amount_source, role, locked) VALUES
    ('${ID.company(1)}', '${uid(987005)}', 'sale', 1, 1, 'debit', 'total', 'treasury', true), ('${ID.company(2)}', '${uid(987015)}', 'sale', 1, 1, 'debit', 'total', 'treasury', true);
  INSERT INTO app.posting_conditions (company_id, rule_set_id, event_key, group_no, attribute, operator, "values") VALUES
    ('${ID.company(1)}', '${uid(987005)}', 'sale', 1, 'settlement', 'eq', '{cash}'), ('${ID.company(2)}', '${uid(987015)}', 'sale', 1, 'settlement', 'eq', '{cash}');
  INSERT INTO app.account_determination (company_id, id, role, account_id, branch_id, activity_id, category_id, warehouse_kind, valid_from) VALUES
    ('${ID.company(1)}', '${uid(987006)}', 'cogs', (SELECT id FROM app.accounts WHERE company_id = '${ID.company(1)}' AND code = '5101001'),
     '${ID.branch(1)}', '${ID.activity(1)}', '${uid(981001)}', 'sales', '2001-01-01');
  INSERT INTO app.branch_locks (company_id, branch_id, locked_through) VALUES
    ('${ID.company(1)}', '${ID.branch(1)}', '2020-01-01'), ('${ID.company(2)}', '${ID.branch(2)}', '2020-01-01');
  INSERT INTO app.dimension_sets (company_id, id, signature) VALUES
    ('${ID.company(1)}', '${uid(988001)}', 'fp1'), ('${ID.company(2)}', '${uid(988011)}', 'fp2');
  INSERT INTO app.dimension_set_items (company_id, set_id, definition_id, value_id) VALUES
    ('${ID.company(1)}', '${uid(988001)}', '${uid(987003)}', '${uid(987004)}'), ('${ID.company(2)}', '${uid(988011)}', '${uid(987013)}', '${uid(987014)}');
  INSERT INTO app.account_dimension_rules (company_id, account_id, definition_id) VALUES
    ('${ID.company(1)}', (SELECT id FROM app.accounts WHERE company_id = '${ID.company(1)}' AND code = '5202001'), '${uid(987003)}'),
    ('${ID.company(2)}', (SELECT id FROM app.accounts WHERE company_id = '${ID.company(2)}' AND code = '5202001'), '${uid(987013)}');
  -- R5-7: اللقطة والتجميع والعلامة والختم والقائمة، وجداول الضريبة (لقطة الضريبة بلا قادحها: الشركة none)
  INSERT INTO app.period_balances (company_id, period_id, account_id, branch_id, debit, credit, seal)
    SELECT '${ID.company(1)}', (SELECT id FROM app.periods WHERE company_id = '${ID.company(1)}' ORDER BY start_date LIMIT 1),
      (SELECT id FROM app.accounts WHERE company_id = '${ID.company(1)}' AND code = '5202001'), '${ID.branch(1)}', 1, 0, md5('s');
  INSERT INTO app.account_daily_totals (company_id, account_id, branch_id, day, debit, credit)
    SELECT '${ID.company(1)}', (SELECT id FROM app.accounts WHERE company_id = '${ID.company(1)}' AND code = '5202001'), '${ID.branch(1)}', '2000-01-01', 1, 0;
  INSERT INTO app.ledger_watermarks (company_id, built_through_txid) VALUES ('${ID.company(1)}', '1');
  INSERT INTO app.ledger_seals (company_id, id, seq, period_id, from_txid, to_txid, entries, digest, hash)
    SELECT '${ID.company(1)}', '${uid(989010)}', 1, (SELECT id FROM app.periods WHERE company_id = '${ID.company(1)}' ORDER BY start_date LIMIT 1), '1', '2', 0, md5('d'), md5('h');
  INSERT INTO app.close_checks (company_id, id, run_id, period_id, item, status)
    SELECT '${ID.company(1)}', '${uid(989011)}', '${uid(989012)}', (SELECT id FROM app.periods WHERE company_id = '${ID.company(1)}' ORDER BY start_date LIMIT 1), 'trial_balance', 'ok';
  INSERT INTO app.tax_codes (company_id, id, code, name, kind) VALUES ('${ID.company(1)}', '${uid(989001)}', 'T1', 'ض', 'rate'), ('${ID.company(2)}', '${uid(989002)}', 'T1', 'ض', 'rate');
  INSERT INTO app.tax_rates (company_id, id, tax_code_id, valid_from, rate) VALUES ('${ID.company(1)}', '${uid(989003)}', '${uid(989001)}', '2000-01-01', 1);
  INSERT INTO app.tax_groups (company_id, id, code, name) VALUES ('${ID.company(1)}', '${uid(989004)}', 'G1', 'م');
  INSERT INTO app.tax_rules (company_id, id, tax_code_id, valid_from) VALUES ('${ID.company(1)}', '${uid(989005)}', '${uid(989001)}', '2000-01-01');
  SET session_replication_role = replica;
  INSERT INTO app.document_taxes (company_id, id, document_type, document_id, tax_code_id, base, amount) VALUES ('${ID.company(1)}', '${uid(989006)}', 'sale', '${uid(989007)}', '${uid(989001)}', 1, 0);
  SET session_replication_role = origin;`;

async function insertCopy(su, table, row) {
  const gen = await su.query('SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attgenerated <> $2', [table, '']);
  for (const g of gen.rows) delete row[g.attname];
  const keys = Object.keys(row);
  return su.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => row[k]));
}

test('T7 كل مفتاح أجنبي يرفض صف شركة أخرى', async () => {
  const { su } = await database();
  await su.query(FILL);
  // R5-2: قيدان متوازنان في C1 وC2 (مع سياق الشركة لتمرير قادح التوازن المؤجل)
  // R5-4: لكل شركة طرف بدور وخزنتان (نقدية ببند رصيد وبنك)، وبيع نقدي وآجل وقبض، ثم سند بجزئه وتخصيص وتحويل خزائن
  for (const [n, br, wh] of [[1, ID.branch(1), ID.warehouse(1)], [2, ID.branch(2), ID.warehouse(2)]]) {
    const c = ID.company(n);
    const [pa, t1, t2] = [uid(988400 + n), uid(988410 + n), uid(988420 + n)];
    await su.query(`INSERT INTO app.parties (company_id, id, kind, name) VALUES ($1, $2, 'person', 'طرف T7');
      INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES ($1, $2, 'customer', $3);
      INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, account_id, currency)
        SELECT $1, x.id, x.kind, x.kind, $6, (SELECT id FROM app.accounts WHERE company_id = $1 AND code = '1101001'), base_currency
        FROM app.companies, (VALUES ($4::uuid, 'safe'), ($5::uuid, 'bank')) x (id, kind) WHERE companies.id = $1;
      INSERT INTO app.treasury_balances (company_id, treasury_id) VALUES ($1, $4);`.replace(/\$(\d)/g, (m, d) => `'${[c, pa, ID.user(1), t1, t2, br][d - 1]}'`));
    await su.query('BEGIN');
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), c]);
    const ctx = JSON.stringify({ warehouses: { inventory: wh }, treasuries: { treasury: t1 }, parties: { receivables: pa } });
    const post = async (i, event, amounts, attrs) => (await su.query(
      `SELECT app_private.ledger_post($1, $5, 'sale', $2, (now() AT TIME ZONE 'Africa/Tripoli')::date, $3, $6::jsonb, $7::jsonb, $4::jsonb, 'main') AS id`,
      [uid(988100 + 10 * i + n), uid(988200 + 10 * i + n), br, ctx, event, JSON.stringify(amounts), JSON.stringify(attrs)],
    )).rows[0].id;
    const cash = await post(0, 'sale', { revenue: 100, discount: 0, tax: 0, total: 100, cost: 50 }, { settlement: 'cash' });
    const sale = await post(1, 'sale', { revenue: 100, discount: 0, tax: 0, total: 100, cost: 50 }, { settlement: 'credit' });
    const rcpt = await post(2, 'customer_receipt', { amount: 40 }, {});
    await su.query(`INSERT INTO app.payments (company_id, id, direction, party_id, branch_id, payment_date, amount, currency, year, no, actor_id, operation_id)
        SELECT $1, $2, 'receive', $3, $4, (now() AT TIME ZONE 'Africa/Tripoli')::date, 40, base_currency, extract(year FROM now())::smallint, 1, $5, $6 FROM app.companies WHERE id = $1`,
      [c, uid(988430 + n), pa, br, ID.user(1), uid(1)]);
    await su.query("INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, entry_id) VALUES ($1, $2, 1, $3, 40, 'cash', $4)", [c, uid(988430 + n), t1, rcpt]);
    await su.query(`INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, amount_tx, kind, actor_id, operation_id)
        SELECT $1, $2, (SELECT id FROM app.open_items WHERE entry_id = $3), (SELECT id FROM app.open_items WHERE entry_id = $4), 1, 1, 'payment', $5, $6`,
      [c, uid(988440 + n), sale, rcpt, ID.user(1), uid(1)]);
    await su.query('INSERT INTO app.treasury_transfers (company_id, id, from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id) VALUES ($1, $2, $3, $4, 5, $5, $6)',
      [c, uid(988450 + n), t1, t2, ID.user(1), cash]);
    // R5-5: سياسة وسعر معتمد بثلاثة مستخدمين وإعادة تقييم
    await su.query(`INSERT INTO app.fx_rate_policies (company_id, id, currency, rate_type, max_deviation_pct) VALUES ($1, $2, 'USD', 'market', 10);
      INSERT INTO app.fx_rates (company_id, id, currency, rate_type, rate, effective_at, entered_by, status, approved_by, approved_at, second_required, second_approved_by)
        VALUES ($1, $3, 'USD', 'market', 5, now(), $5, 'approved', $5, now(), true, $5);
      INSERT INTO app.fx_revaluations (company_id, id, as_of, actor_id, operation_id) VALUES ($1, $4, '2026-01-31', $5, $5);`
      .replace(/\$(\d)/g, (m, d) => `'${[c, uid(988460 + n), uid(988470 + n), uid(988480 + n), ID.user(1)][d - 1]}'`));
    // R5-6: طلب موافقة بقرار، ومصروف نقدي مرحَّل، ومسير مصروف بسطره (شهر مختلف لكل شركة)، وسلفة
    await su.query(`INSERT INTO app.approval_requests (company_id, id, operation, payload, content_hash, amount, branch_id, policy_id, requested_by, deadline)
        SELECT $1, $2, 'journal.post', '{}', md5('{}'), 1, $7, (SELECT id FROM app.approval_policies WHERE company_id = $1 AND operation = 'journal.post' AND status = 'active'), $6, now() + interval '72 hours';
      INSERT INTO app.approval_decisions (company_id, request_id, step_no, actor_id, decision) VALUES ($1, $2, 1, $6, 'approve');
      INSERT INTO app.expenses (company_id, id, branch_id, expense_date, role, net, total, settlement, treasury_id, description, status, entry_id, year, no, created_by)
        VALUES ($1, $3, $7, '2026-01-15', 'expense_general', 1, 1, 'cash', $9, 'T7', 'posted', $10, 2026, 1, $6);
      INSERT INTO app.payroll_runs (company_id, id, branch_id, month, status, gross_total, prepared_by, approved_by, paid_by, accrual_entry_id, payment_entry_id, treasury_id)
        VALUES ($1, $4, $7, $11, 'paid', 1, $6, $6, $6, $10, $10, $9);
      INSERT INTO app.payroll_lines (company_id, run_id, employee_id, month, base, payable, net) VALUES ($1, $4, $8, $11, 1, 1, 1);
      INSERT INTO app.employee_advances (company_id, id, employee_id, amount, granted_at, treasury_id, entry_id) VALUES ($1, $5, $8, 1, '2026-01-15', $9, $10);`
      .replace(/\$(\d+)/g, (m, d) => `'${[c, uid(988490 + n), uid(988500 + n), uid(988510 + n), uid(988520 + n), ID.user(1), br, pa, t1, cash, `2026-0${n}-01`][d - 1]}'`));
    // R6-3B: عكس السند، وسند حساب عام معكوس، وصرف عملة، وسداد سلفة، ومسودة سند بانتظار الموافقة
    await su.query(`INSERT INTO app.payment_reversals (company_id, payment_id, reversal_date, reason, actor_id, operation_id) VALUES ($1, $2, '2026-01-15', 'عكس T7', $6, $6);
      INSERT INTO app.account_vouchers (company_id, id, direction, branch_id, voucher_date, treasury_id, account_id, amount, currency, channel, description, year, no, entry_id,
          status, reversed_by, reversed_at, reversal_reason, reversal_entry_id, created_by, operation_id)
        SELECT $1, $3, 'receive', $7, '2026-01-15', $9, (SELECT id FROM app.accounts WHERE company_id = $1 AND code = '3101001'), 1, base_currency, 'cash', 'T7', 2026, 1, $10,
          'reversed', $6, now(), 'عكس T7', $11, $6, $6 FROM app.companies WHERE id = $1;
      INSERT INTO app.treasury_exchanges (company_id, id, branch_id, exchange_date, from_treasury_id, to_treasury_id, amount_from, amount_to, base_from, base_to, year, no,
          out_entry_id, in_entry_id, diff_entry_id, created_by, operation_id) VALUES ($1, $4, $7, '2026-01-15', $9, $12, 1, 1, 1, 1, 2026, 1, $10, $11, $10, $6, $6);
      INSERT INTO app.advance_repayments (company_id, id, employee_id, branch_id, treasury_id, amount, repaid_at, year, no, entry_id, created_by, operation_id)
        VALUES ($1, $5, $8, $7, $9, 1, '2026-01-15', 2026, 1, $10, $6, $6);
      INSERT INTO app.finance_drafts (company_id, id, kind, status, branch_id, doc_date, party_id, body, approval_id, created_by, updated_by)
        VALUES ($1, $13, 'receipt', 'submitted', $7, '2000-01-01', $8, '{}', $14, $6, $6);`
      .replace(/\$(\d+)/g, (m, d) => `'${[c, uid(988430 + n), uid(988530 + n), uid(988540 + n), uid(988550 + n), ID.user(1), br, pa, t1, cash, sale, t2, uid(988560 + n), uid(988490 + n)][d - 1]}'`));
    await su.query('COMMIT');
  }
  // R5-3: تخفيض مخزون لكل شركة على قيدها
  await su.query(`INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
    SELECT e.company_id, CASE e.company_id WHEN '${ID.company(1)}' THEN '${uid(988301)}'::uuid ELSE '${uid(988302)}'::uuid END,
      CASE e.company_id WHEN '${ID.company(1)}' THEN '${ID.warehouse(1)}'::uuid ELSE '${ID.warehouse(2)}'::uuid END,
      CASE e.company_id WHEN '${ID.company(1)}' THEN '${uid(981010)}'::uuid ELSE '${uid(981012)}'::uuid END,
      'writedown', 1, e.id, 'تخفيض', '${ID.user(1)}', '${uid(1)}'
    FROM app.journal_entries e WHERE e.company_id IN ('${ID.company(1)}', '${ID.company(2)}') AND e.source_id IN ('${uid(988201)}', '${uid(988202)}')`);
  // R6-3: مسودة قيد بانتظار الموافقة ومسودة افتتاح لكل شركة
  await su.query(`INSERT INTO app.journal_drafts (company_id, id, status, branch_id, doc_date, lines, approval_id, created_by, updated_by) VALUES
      ('${ID.company(1)}', '${uid(981220)}', 'submitted', '${ID.branch(1)}', '2000-01-01', '[]', '${uid(988491)}', '${ID.user(1)}', '${ID.user(1)}'),
      ('${ID.company(2)}', '${uid(981221)}', 'submitted', '${ID.branch(2)}', '2000-01-01', '[]', '${uid(988492)}', '${ID.user(1)}', '${ID.user(1)}');
    INSERT INTO app.opening_drafts (company_id, id, status, branch_id, doc_date, lines, created_by, updated_by) VALUES
      ('${ID.company(1)}', '${uid(981222)}', 'draft', '${ID.branch(1)}', '2000-01-01', '[]', '${ID.user(1)}', '${ID.user(1)}'),
      ('${ID.company(2)}', '${uid(981223)}', 'draft', '${ID.branch(2)}', '2000-01-01', '[]', '${ID.user(1)}', '${ID.user(1)}');`);
  // R6-3C: تسوية مصرف بمطابقة وسطر كشف وسطر دفتر مطابَق لكل شركة
  for (const [n, c] of [[1, ID.company(1)], [2, ID.company(2)]]) {
    await su.query(`INSERT INTO app.bank_reconciliations (company_id, id, treasury_id, status, statement_from, statement_to, opening_balance, closing_balance, created_by, updated_by)
        SELECT $1, $2, (SELECT id FROM app.treasuries WHERE company_id = $1 ORDER BY id LIMIT 1), 'draft', '2026-01-01', '2026-01-31', 0, 0, $5, $5;
      INSERT INTO app.bank_matches (company_id, id, reconciliation_id, amount, created_by) VALUES ($1, $3, $2, 1, $5);
      INSERT INTO app.bank_statement_lines (company_id, id, reconciliation_id, treasury_id, txn_date, amount, source, match_id, created_by)
        SELECT $1, $4, $2, treasury_id, '2026-01-02', 1, 'manual', $3, $5 FROM app.bank_reconciliations WHERE company_id = $1 AND id = $2;
      INSERT INTO app.bank_match_lines (company_id, match_id, journal_line_id, reconciliation_id, amount)
        SELECT $1, $3, (SELECT id FROM app.journal_lines WHERE company_id = $1 ORDER BY id LIMIT 1), $2, 1;`
      .replace(/\$(\d+)/g, (m, d) => `'${[c, uid(981230 + n), uid(981240 + n), uid(981250 + n), ID.user(1)][d - 1]}'`));
  }
  // R6-4A: ملف مورد ومسودة فاتورة شراء بسطر وتفضيلات أعمدة وإعدادات فاتورة للشركة الأولى، ومسودة فاتورة للثانية
  for (const [n, c] of [[1, ID.company(1)], [2, ID.company(2)]]) {
    await su.query(`INSERT INTO app.purchase_invoices (company_id, id, status, branch_id, warehouse_id, doc_date, currency, created_by, updated_by)
      VALUES ($1, $2, 'draft', (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1), (SELECT id FROM app.warehouses WHERE company_id = $1 ORDER BY id LIMIT 1), '2026-01-01', 'LYD', $3, $3)`,
    [c, uid(981260 + n), ID.user(1)]);
  }
  await su.query(`INSERT INTO app.purchase_invoice_lines (company_id, invoice_id, line_no, variant_id, factor, qty, price, net_tx, value_base, warehouse_id)
      SELECT company_id, id, 1, '${uid(981011)}', 1, 1, 1, 1, 1, warehouse_id FROM app.purchase_invoices WHERE company_id = '${ID.company(1)}' AND id = '${uid(981261)}';
    INSERT INTO app.supplier_profiles (company_id, party_id, updated_by) SELECT company_id, id, '${ID.user(1)}' FROM app.parties WHERE company_id = '${ID.company(1)}' ORDER BY id LIMIT 1;
    INSERT INTO app.user_ui_prefs (company_id, user_id, screen, prefs) VALUES ('${ID.company(1)}', '${ID.user(1)}', 'purchases.lines', '{}');
    INSERT INTO app.document_ui_settings (company_id, doc_kind, settings, updated_by) VALUES ('${ID.company(1)}', 'purchase_invoice', '{}', '${ID.user(1)}');
    INSERT INTO app.fx_feed_settings (company_id, enabled, updated_by) VALUES ('${ID.company(1)}', true, '${ID.user(1)}');
    INSERT INTO app.fx_feed_snapshots (id, source, fetched_on, as_of, status, quotes) VALUES ('${uid(690001)}', 'dinarix', '2026-01-01', '2026-01-01', 'ok', 1);
    INSERT INTO app.fx_feed_quotes (snapshot_id, code, kind, sell) VALUES ('${uid(690001)}', 'USD', 'currency', 7);`); // R6-4C
  // R6-4B: أوامر الشراء والاستلام والتكاليف الإضافية والمرتجع للشركتين لفحص كل مفتاح أجنبي عبر الشركات
  for (const [n, c] of [[1, ID.company(1)], [2, ID.company(2)]]) {
    await su.query(`INSERT INTO app.purchase_orders (company_id, id, status, branch_id, warehouse_id, doc_date, currency, created_by, updated_by)
      VALUES ($1, $2, 'draft', (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1), (SELECT id FROM app.warehouses WHERE company_id = $1 ORDER BY id LIMIT 1), '2026-01-01', 'LYD', $3, $3)`,
      [c, uid(981270 + n), ID.user(1)]);
    await su.query(`INSERT INTO app.purchase_receipts (company_id, id, status, branch_id, warehouse_id, doc_date, currency, created_by, updated_by)
      VALUES ($1, $2, 'draft', (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1), (SELECT id FROM app.warehouses WHERE company_id = $1 ORDER BY id LIMIT 1), '2026-01-01', 'LYD', $3, $3)`,
      [c, uid(981280 + n), ID.user(1)]);
    await su.query(`INSERT INTO app.landed_costs (company_id, id, status, branch_id, doc_date, created_by, updated_by)
      VALUES ($1, $2, 'draft', (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1), '2026-01-01', $3, $3)`,
      [c, uid(981290 + n), ID.user(1)]);
    await su.query(`INSERT INTO app.purchase_returns (company_id, id, status, invoice_id, branch_id, warehouse_id, supplier_id, doc_date, currency, rate, created_by, updated_by)
      VALUES ($1, $2, 'draft', $3, (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1), (SELECT id FROM app.warehouses WHERE company_id = $1 ORDER BY id LIMIT 1), (SELECT id FROM app.parties WHERE company_id = $1 ORDER BY id LIMIT 1), '2026-01-01', 'LYD', 1, $4, $4)`,
      [c, uid(981300 + n), uid(981260 + n), ID.user(1)]);
  }
  await su.query(`
    INSERT INTO app.purchase_order_lines (company_id, order_id, line_no, variant_id, factor, qty, price, net_tx)
      VALUES ('${ID.company(1)}', '${uid(981271)}', 1, '${uid(981011)}', 1, 2, 5, 10);
    INSERT INTO app.purchase_receipt_lines (company_id, receipt_id, line_no, variant_id, factor, qty, price, value_base)
      VALUES ('${ID.company(1)}', '${uid(981281)}', 1, '${uid(981011)}', 1, 2, 5, 10);
    INSERT INTO app.landed_cost_types (company_id, code, name, capitalizable)
      VALUES ('${ID.company(1)}', 'customs', 'جمارك', true), ('${ID.company(2)}', 'a_c2_only', 'جمارك ش2', true) ON CONFLICT DO NOTHING;
    INSERT INTO app.landed_cost_invoices (company_id, landed_cost_id, invoice_id)
      VALUES ('${ID.company(1)}', '${uid(981291)}', '${uid(981261)}');
    INSERT INTO app.landed_cost_lines (company_id, landed_cost_id, line_no, cost_type, party_id, settlement, currency, rate, amount_tx, amount_base, method)
      SELECT '${ID.company(1)}', '${uid(981291)}', 1, 'customs', (SELECT id FROM app.parties WHERE company_id = '${ID.company(1)}' ORDER BY id LIMIT 1), 'credit', 'LYD', 1, 10, 10, 'value';
    INSERT INTO app.landed_cost_lines (company_id, landed_cost_id, line_no, cost_type, party_id, settlement, currency, rate, amount_tx, amount_base, method)
      SELECT '${ID.company(1)}', '${uid(981291)}', 2, 'customs', (SELECT id FROM app.parties WHERE company_id = '${ID.company(1)}' ORDER BY id LIMIT 1), 'credit', 'LYD', 1, 10, 10, 'value';
    INSERT INTO app.landed_cost_allocations (company_id, landed_cost_id, cost_line_no, invoice_id, invoice_line_no, variant_id, total_base, inventory_base, cogs_base)
      VALUES ('${ID.company(1)}', '${uid(981291)}', 1, '${uid(981261)}', 1, '${uid(981011)}', 10, 10, 0);
    INSERT INTO app.purchase_return_lines (company_id, return_id, line_no, invoice_id, invoice_line_no, variant_id, factor, qty, price, net_tx, tax_tx, value_base, stock_cost_base, warehouse_id)
      SELECT company_id, id, 1, '${uid(981261)}', 1, '${uid(981011)}', 1, 1, 1, 1, 0, 1, 1, warehouse_id FROM app.purchase_returns WHERE company_id = '${ID.company(1)}' AND id = '${uid(981301)}';
    INSERT INTO app.purchase_invoice_lines (company_id, invoice_id, line_no, variant_id, factor, qty, price, net_tx, value_base, warehouse_id)
      SELECT company_id, id, 1, '${uid(981012)}', 1, 1, 1, 1, 1, warehouse_id FROM app.purchase_invoices WHERE company_id = '${ID.company(2)}' AND id = '${uid(981262)}';
    INSERT INTO app.purchase_order_lines (company_id, order_id, line_no, variant_id, factor, qty, price, net_tx)
      VALUES ('${ID.company(2)}', '${uid(981272)}', 1, '${uid(981012)}', 1, 2, 5, 10);
    INSERT INTO app.purchase_receipt_lines (company_id, receipt_id, line_no, variant_id, factor, qty, price, value_base)
      VALUES ('${ID.company(2)}', '${uid(981282)}', 1, '${uid(981012)}', 1, 2, 5, 10);
    INSERT INTO app.landed_cost_lines (company_id, landed_cost_id, line_no, cost_type, party_id, settlement, currency, rate, amount_tx, amount_base, method)
      SELECT '${ID.company(2)}', '${uid(981292)}', 1, 'a_c2_only', (SELECT id FROM app.parties WHERE company_id = '${ID.company(2)}' ORDER BY id LIMIT 1), 'credit', 'LYD', 1, 10, 10, 'value';`);
  // R6-4 الكتالوج الاحترافي: حقل مخصص لكل شركة، وقيمته وفرق سعر قيمة ومطابقة استيراد للشركة الأولى (قاموس الوحدات يُنسخ لكل شركة بقادح)
  for (const [n, c] of [[1, ID.company(1)], [2, ID.company(2)]]) {
    await su.query(`INSERT INTO app.item_field_definitions (company_id, id, key, name, type) VALUES ($1, $2, 'origin', 'المنشأ', 'text')`, [c, uid(981310 + n)]);
  }
  await su.query(`
    INSERT INTO app.product_field_values (company_id, product_id, field_id, value_text)
      SELECT company_id, product_id, '${uid(981311)}', 'ليبيا' FROM app.product_variants WHERE company_id = '${ID.company(1)}' AND id = '${uid(981011)}';
    INSERT INTO app.product_value_extras (company_id, product_id, definition_id, value_id, price_extra)
      SELECT o.company_id, o.product_id, o.definition_id, v.id, 1 FROM app.product_options o JOIN app.attribute_values v ON v.company_id = o.company_id AND v.definition_id = o.definition_id
      WHERE o.company_id = '${ID.company(1)}' ORDER BY o.product_id, v.id LIMIT 1;
    INSERT INTO app.catalog_import_mappings (company_id, id, mapping) VALUES ('${ID.company(1)}', '${uid(981321)}', '{}');`);
  // R6-5: لكل شركة إعدادات نقطة البيع ومجموعة سريعة بصنف وسياسة إجراء، ووردية مقفلة بفئات وحركة درج ورمز موافقة صادر، وقائمة أسعار بصنف وتعيين فرع؛
  // وتحويل خزائن ثانٍ في الشركة الأولى لنسخ حركة الدرج (مفتاحها التحويل)
  await su.query(`INSERT INTO app.treasury_transfers (company_id, id, from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id)
    SELECT company_id, '${uid(981405)}', from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id FROM app.treasury_transfers WHERE company_id = '${ID.company(1)}' AND id = '${uid(988451)}'`);
  for (const n of [1, 2]) {
    const v = (x) => `'${x}'`;
    const [c, u1, u2, sh, tk, gr, pl, pi, pa] = [ID.company(n), ID.user(1), ID.user(2), uid(981410 + n), uid(981420 + n), uid(981430 + n), uid(981440 + n), uid(981450 + n), uid(981460 + n)].map(v);
    const variant = v(uid(981010 + n));
    await su.query(`INSERT INTO app.pos_settings (company_id) VALUES (${c});
      INSERT INTO app.pos_quick_groups (company_id, id, name) VALUES (${c}, ${gr}, 'سريعة');
      INSERT INTO app.pos_quick_group_items (company_id, group_id, product_id) SELECT ${c}, ${gr}, product_id FROM app.product_variants WHERE company_id = ${c} AND id = ${variant};
      INSERT INTO app.pos_action_policies (company_id, role_id, action, mode, cap) VALUES (${c}, '${ROLE.cashier}', 'cash_move', 'cap', 10);
      INSERT INTO app.pos_shifts (company_id, id, register_id, treasury_id, branch_id, year, no, status, opened_by, opening_book, opening_count, opening_difference,
          opening_reviewed_by, opening_reviewed_at, closed_count, expected, close_difference, counted_by, counted_at, closed_at)
        SELECT ${c}, ${sh}, r.id, (SELECT id FROM app.treasuries WHERE company_id = ${c} ORDER BY id LIMIT 1), r.branch_id, 2026, 1, 'closed', ${u1}, 0, 0, 0,
          ${u1}, now(), 0, 0, 0, ${u1}, now(), now()
        FROM app.pos_registers r WHERE r.company_id = ${c} ORDER BY r.id LIMIT 1;
      INSERT INTO app.pos_shift_counts (company_id, shift_id, phase, denomination, quantity) VALUES (${c}, ${sh}, 'close', 5, 0);
      INSERT INTO app.pos_approval_tokens (company_id, id, register_id, shift_id, action, value, fingerprint, requested_by, code_hash, approved_by, via, issued_at, expires_at)
        SELECT ${c}, ${tk}, register_id, ${sh}, 'cash_move', 1, sha256('t7'), ${u1}, sha256('c7'), ${u2}, 'code', '2026-01-01T00:00:00Z', '2026-01-01T00:02:00Z'
        FROM app.pos_shifts WHERE company_id = ${c} AND id = ${sh};
      INSERT INTO app.pos_shift_moves (company_id, transfer_id, shift_id, kind, amount, approval_id, created_by)
        SELECT ${c}, id, ${sh}, 'drop', 1, ${tk}, ${u1} FROM app.treasury_transfers WHERE company_id = ${c} AND id = '${uid(988450 + n)}';
      INSERT INTO app.price_lists (company_id, id, no, name, currency, created_by) VALUES (${c}, ${pl}, 1, 'قائمة', 'LYD', ${u1});
      INSERT INTO app.price_list_items (company_id, id, list_id, product_id, variant_id, unit, price)
        SELECT ${c}, ${pi}, ${pl}, product_id, id, 'قطعة', 1 FROM app.product_variants WHERE company_id = ${c} AND id = ${variant};
      INSERT INTO app.price_list_assignments (company_id, id, list_id, scope, branch_id, starts_on, created_by)
        SELECT ${c}, ${pa}, ${pl}, 'branch', id, '2026-01-01', ${u1} FROM app.branches WHERE company_id = ${c} ORDER BY id LIMIT 1;`);
  }
  // R6-6: لكل شركة فاتورة بيع مرحّلة من نقطة البيع بكل مفاتيحها (الوردية والزبون والمندوب والمسوّق والحجز والمستند والقيد)، وسطرها بقائمة الأسعار،
  // ودفعتها بخزينة، وتعيين مندوب، وحدث إعادة طباعة بموافقة
  for (const n of [1, 2]) {
    const v = (x) => `'${x}'`;
    const [c, u1, sh, tk, pl, inv, ra, ev] = [ID.company(n), ID.user(1), uid(981410 + n), uid(981420 + n), uid(981440 + n), uid(981510 + n), uid(981520 + n), uid(981530 + n)].map(v);
    const party = (off) => `(SELECT id FROM app.parties WHERE company_id = ${c} ORDER BY id OFFSET ${off} LIMIT 1)`;
    await su.query(`INSERT INTO app.sales_invoices (company_id, id, channel, status, branch_id, warehouse_id, register_id, shift_id, customer_id, sales_rep_id, marketer_id,
        reservation_id, doc_date, year, no, stock_document_id, entry_id, posted_by, posted_at, created_by, updated_by)
      SELECT ${c}, ${inv}, 'pos', 'posted', r.branch_id, r.default_warehouse_id, r.id, ${sh}, ${party(0)}, ${party(1)}, ${party(0)},
        (SELECT id FROM app.reservations WHERE company_id = ${c} ORDER BY id LIMIT 1), '2026-01-01', 2026, 1,
        (SELECT id FROM app.stock_documents WHERE company_id = ${c} ORDER BY id LIMIT 1), (SELECT id FROM app.journal_entries WHERE company_id = ${c} ORDER BY id LIMIT 1),
        ${u1}, now(), ${u1}, ${u1}
      FROM app.pos_shifts s JOIN app.pos_registers r ON r.company_id = s.company_id AND r.id = s.register_id WHERE s.company_id = ${c} AND s.id = ${sh};
      INSERT INTO app.sales_invoice_lines (company_id, invoice_id, line_no, variant_id, unit, factor, qty, base_qty, price, source, list_id, gross, net)
        VALUES (${c}, ${inv}, 1, '${uid(981010 + n)}', 'قطعة', 1, 1, 1, 1, 'list', ${pl}, 1, 1);
      INSERT INTO app.sales_invoice_payments (company_id, invoice_id, method, amount, treasury_id)
        VALUES (${c}, ${inv}, 'cash', 1, (SELECT id FROM app.treasuries WHERE company_id = ${c} ORDER BY id LIMIT 1));
      INSERT INTO app.party_rep_assignments (company_id, id, customer_id, rep_id, valid_from, created_by) VALUES (${c}, ${ra}, ${party(0)}, ${party(1)}, '2026-01-01', ${u1});
      INSERT INTO app.pos_events (company_id, id, shift_id, kind, invoice_id, copy_no, approval_id, created_by) VALUES (${c}, ${ev}, ${sh}, 'reprint', ${inv}, 2, ${tk}, ${u1});`);
  }
  // R6-7: لكل شركة مرتجعان مرحّلان على فاتورة R6-6: مرتجع كاشير بكل مفاتيحه (الفرع والمخزن والفحص والنقطة والوردية والفاتورة والزبون والمندوب والمسوّق والمستند والقيد)
  // بسطر على سطر الفاتورة وفحصه ورجل رد نقدي بخزينة، ومرتجع مكتب ثانٍ بتخفيض الآجل (تُنسخ إليه رجل النقد عند عبور الخزينة كي لا يسبق المفتاحُ الأساسي المفتاحَ الأجنبي)؛ وسياسة المرتجع
  for (const n of [1, 2]) {
    const v = (x) => `'${x}'`;
    const [c, u1, sh, inv, ret, ret2, ins] = [ID.company(n), ID.user(1), uid(981410 + n), uid(981510 + n), uid(981550 + n), uid(981560 + n), uid(981570 + n)].map(v);
    const party = (off) => `(SELECT id FROM app.parties WHERE company_id = ${c} ORDER BY id OFFSET ${off} LIMIT 1)`;
    const one = (t) => `(SELECT id FROM app.${t} WHERE company_id = ${c} ORDER BY id LIMIT 1)`;
    await su.query(`INSERT INTO app.sales_returns (company_id, id, channel, status, branch_id, warehouse_id, quarantine_id, register_id, shift_id, invoice_id, customer_id,
        sales_rep_id, marketer_id, doc_date, year, no, total, cash, stock_document_id, entry_id, posted_by, posted_at, created_by, updated_by)
      SELECT ${c}, ${ret}, 'pos', 'posted', i.branch_id, i.warehouse_id, ${one('warehouses')}, i.register_id, i.shift_id, i.id, ${party(0)}, ${party(1)}, ${party(0)},
        '2026-01-02', 2026, 1, 1, 1, ${one('stock_documents')}, ${one('journal_entries')}, ${u1}, now(), ${u1}, ${u1}
      FROM app.sales_invoices i WHERE i.company_id = ${c} AND i.id = ${inv};
      INSERT INTO app.sales_returns (company_id, id, channel, status, branch_id, warehouse_id, quarantine_id, invoice_id, customer_id, doc_date, year, no, total, credit,
        entry_id, posted_by, posted_at, created_by)
      SELECT ${c}, ${ret2}, 'office', 'posted', i.branch_id, i.warehouse_id, ${one('warehouses')}, i.id, ${party(0)}, '2026-01-02', 2026, 2, 1, 1,
        ${one('journal_entries')}, ${u1}, now(), ${u1}
      FROM app.sales_invoices i WHERE i.company_id = ${c} AND i.id = ${inv};
      INSERT INTO app.sales_return_lines (company_id, return_id, line_no, invoice_id, invoice_line_no, variant_id, unit, factor, qty, base_qty, price, price_source, gross, net, returnable)
        VALUES (${c}, ${ret}, 1, ${inv}, 1, '${uid(981010 + n)}', 'قطعة', 1, 1, 1, 1, 'list', 1, 1, true);
      INSERT INTO app.sales_return_refunds (company_id, return_id, method, amount, treasury_id) VALUES (${c}, ${ret}, 'cash', 1, ${one('treasuries')});
      INSERT INTO app.return_inspections (company_id, id, return_id, line_no, base_qty, decision, warehouse_id, stock_document_id, created_by, operation_id)
        VALUES (${c}, ${ins}, ${ret}, 1, 1, 'sound', ${one('warehouses')}, ${one('stock_documents')}, ${u1}, '${uid(981580 + n)}');
      INSERT INTO app.return_policies (company_id, return_days, exchange_days) VALUES (${c}, 14, 7);`);
  }
  // R6-8: لكل شركة مندوب بملفه ومخزن طريقه (ومندوب احتياطي بمخزن آخر تُنسخ إليه النسخة كي لا يسبق التفردُ المفتاحَ الأجنبي)، وكشف، وشحنتان مغلقتان
  // بكل مفاتيحهما (الحجز والفرع والمخزن والمشغّل والطريق والفحص والكشف والفاتورة والمرتجع والقيدين والمستند)، وسطر شحنة على سطر الحجز، ومحاولة، وحركة عربون، وسياسة الطلبات
  for (const n of [1, 2]) {
    const v = (x) => `'${x}'`;
    const [c, u1, br, sh, inv, ret, cp, cw, sp, sw, mf, s1, s2, at, dp, stw, q3w, bst, bq3] = [ID.company(n), ID.user(1), ID.branch(n), uid(981410 + n), uid(981510 + n), uid(981550 + n),
      uid(981600 + n), uid(981610 + n), uid(981620 + n), uid(981630 + n), uid(981640 + n), uid(981650 + n), uid(981660 + n), uid(981670 + n), uid(981680 + n),
      uid(981720 + n), uid(981730 + n), uid(981740 + n), uid(981750 + n)].map(v);
    const party = (off) => `(SELECT id FROM app.parties WHERE company_id = ${c} ORDER BY id OFFSET ${off} LIMIT 1)`;
    const one = (t) => `(SELECT id FROM app.${t} WHERE company_id = ${c} ORDER BY id LIMIT 1)`;
    await su.query(`INSERT INTO app.parties (company_id, id, kind, name) VALUES (${c}, ${cp}, 'organization', 'شركة 3PL T7'), (${c}, ${sp}, 'organization', 'شركة 3PL احتياطية T7');
      INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES (${c}, ${cp}, 'courier', ${u1}), (${c}, ${sp}, 'courier', ${u1});
      INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES
        (${cw}, ${c}, ${br}, 'CRT${n}', 'طريق المندوب', 'transit'), (${sw}, ${c}, ${br}, 'CRS${n}', 'طريق احتياطي', 'transit'),
        (${stw}, ${c}, ${br}, 'C3S${n}', 'تخزين 3PL', 'sales'), (${q3w}, ${c}, ${br}, 'C3Q${n}', 'فحص 3PL', 'quarantine'),
        (${bst}, ${c}, ${br}, 'B3S${n}', 'تخزين 3PL احتياطي', 'sales'), (${bq3}, ${c}, ${br}, 'B3Q${n}', 'فحص 3PL احتياطي', 'quarantine');
      INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (${c}, ${br}, ${stw}), (${c}, ${br}, ${bst});
      INSERT INTO app.courier_profiles (company_id, party_id, kind, delivery_principal, fulfillment_mode, branch_id, transit_warehouse_id, storage_warehouse_id, quarantine_3pl_id, created_by)
        VALUES (${c}, ${cp}, 'company', 'courier', '3pl', ${br}, ${cw}, ${stw}, ${q3w}, ${u1});
      INSERT INTO app.courier_manifests (company_id, id, branch_id, year, no, courier_id, shipments, stock_document_id, created_by, operation_id)
        VALUES (${c}, ${mf}, ${br}, 2026, 1, ${cp}, 1, ${one('stock_documents')}, ${u1}, '${uid(981690 + n)}');
      INSERT INTO app.shipments (company_id, id, reservation_id, branch_id, year, no, operator_party_id, courier_id, status, result, warehouse_id, transit_warehouse_id, quarantine_id,
          manifest_id, handover_document_id, dispatched_by, invoice_id, return_id, fee_entry_id, loss_entry_id, return_document_id, created_by)
        SELECT ${c}, x.id, ${one('reservations')}, bw.branch_id, 2026, x.no, ${party(0)}, ${cp}, 'closed', 'delivered', bw.warehouse_id, ${cw}, ${one('warehouses')},
          ${mf}, ${one('stock_documents')}, ${u1}, CASE x.no WHEN 1 THEN ${inv}::uuid END, ${ret}, ${one('journal_entries')}, ${one('journal_entries')}, ${one('stock_documents')}, ${u1}
        FROM (SELECT * FROM app.branch_warehouses WHERE company_id = ${c} ORDER BY branch_id, warehouse_id LIMIT 1) bw, (VALUES (${s1}::uuid, 1), (${s2}::uuid, 2)) x (id, no);
      INSERT INTO app.shipment_lines (company_id, shipment_id, line_no, reservation_id, order_line_no, variant_id, qty, unit_price)
        SELECT ${c}, ${s1}, 1, l.reservation_id, l.line_no, l.variant_id, 1, 1 FROM app.reservation_lines l WHERE l.company_id = ${c} ORDER BY l.reservation_id, l.line_no LIMIT 1;
      INSERT INTO app.delivery_attempts (company_id, id, shipment_id, result, created_by, operation_id) VALUES (${c}, ${at}, ${s1}, 'delivered', ${u1}, '${uid(981700 + n)}');
      INSERT INTO app.order_deposits (company_id, id, reservation_id, branch_id, kind, year, no, amount, method, treasury_id, register_id, shift_id, entry_id, group_id, created_by, operation_id)
        SELECT ${c}, ${dp}, ${one('reservations')}, ${br}, 'received', 2026, 1, 1, 'cash', ${one('treasuries')}, s.register_id, s.id, ${one('journal_entries')}, ${dp}, ${u1}, '${uid(981710 + n)}'
        FROM app.pos_shifts s WHERE s.company_id = ${c} AND s.id = ${sh};
      INSERT INTO app.order_policies (company_id) VALUES (${c});
      INSERT INTO app.courier_events (company_id, id, courier_id, event_id, shipment_id, event_type, occurred_at, status, applied_at, created_by, operation_id)
        VALUES (${c}, '${uid(981720 + n)}', ${cp}, 'EV-T7-${n}', ${s1}, 'dispatched', now(), 'applied', now(), ${u1}, '${uid(981725 + n)}');
      INSERT INTO app.courier_remittances (company_id, id, branch_id, year, no, courier_id, treasury_id, remittance_date, source, currency, gross_amount, commission, fees, claim_offset, net_amount, status, entry_id, created_by, settled_by, settled_at, operation_id)
        VALUES (${c}, '${uid(981730 + n)}', ${br}, 2026, 1, ${cp}, ${one('treasuries')}, '2026-01-15', 'manual', 'LYD', 10, 0, 0, 0, 10, 'settled', ${one('journal_entries')}, ${u1}, ${u1}, now(), '${uid(981735 + n)}');
      INSERT INTO app.remittance_lines (company_id, remittance_id, line_no, shipment_id, expected_amount, reported_amount, commission, fees, variance, match_status, settled)
        VALUES (${c}, '${uid(981730 + n)}', 1, ${s1}, 10, 10, 0, 0, 0, 'matched', true), (${c}, '${uid(981730 + n)}', 2, ${s2}, 10, 10, 0, 0, 0, 'matched', false);
      INSERT INTO app.remittance_exceptions (company_id, id, remittance_id, line_no, courier_id, shipment_id, kind, amount, status, resolution, entry_id, resolved_by, resolved_at, created_by)
        VALUES (${c}, '${uid(981740 + n)}', '${uid(981730 + n)}', 1, ${cp}, ${s1}, 'short', 1, 'written_off', 'سبب T7', ${one('journal_entries')}, ${u1}, now(), ${u1});
      INSERT INTO app.ai_settings (company_id, provider, plan_tier, model, daily_token_limit, enabled, updated_by)
        VALUES (${c}, 'gemini', 'free', 'gemini-2.5-flash', 50000, false, ${u1});
      INSERT INTO app.ai_audit_log (company_id, id, user_id, question_masked, status)
        VALUES (${c}, '${uid(981750 + n)}', ${u1}, 'سؤال T7', 'ok');
      INSERT INTO app.ai_draft_proposals (company_id, id, user_id, command_type, payload, preview, status, expires_at)
        VALUES (${c}, '${uid(981760 + n)}', ${u1}, 'parties.create', '{}'::jsonb, '{}'::jsonb, 'pending', now() + interval '30 minutes');`);
  }
  const fks = (await su.query(FKS)).rows;
  assert.equal(fks.length, 707); // AI-1 + AI-2: +6 (ai_settings 2، ai_audit_log 2، ai_draft_proposals 2) // R6-9: +22 (أحداث التوصيل 4، كشوف التوريد 7، سطور التوريد 3، استثناءات التوريد 8) · R6-8B: +3 (تخزين 3PL على ملف المندوب، ومستند الصرف ومن صرفه على الشحنة) · R6-8: +49 (ملف المندوب 7، الكشف 5، الشحنة 15، سطرها 4، المحاولة 3، العربون 9، السياسة 1؛ الحجز 3: المدينة والمندوب والمسوّق؛ الفاتورة 2: الشحنة والمندوب؛ الفحص 1: سطر الشحنة؛ الطرف 1: المدموج فيه) · // R6-7: +27 (المرتجع 14: الشركة، الفرع والمخزن، الفحص، النقطة، الوردية، الفاتورة، الزبون، المندوب، المسوّق، المستند، القيد، المُرحِّل، المنشئ، المعدِّل؛ سطره 4: الشركة، المرتجع، سطر الفاتورة، المتغير؛ رجل الرد 3: الشركة، المرتجع، الخزينة؛ السياسة 1: الشركة؛ الفحص 5: الشركة، سطر المرتجع، المخزن، المستند، المنشئ) // R6-6: +30 (فاتورة البيع: الشركة والفرع والمخزن والنقطة والوردية والزبون والمندوب والمسوّق والحجز والمستند والقيد والمُرحِّل والمنشئ والمعدِّل؛ سطرها: الشركة والفاتورة والمتغير والقائمة؛ دفعتها: الشركة والفاتورة والخزينة؛ تعيين المندوب: الشركة والزبون والمندوب والمنشئ؛ حدث النقطة: الشركة والوردية والفاتورة والموافقة والمنشئ؛ خزينة البطاقة للنقطة) // R6-5: +40 (نقطة البيع: الإعدادات والمجموعات وسياسات الإجراءات ورموز الموافقة والورديات وفئاتها وحركات الدرج؛ وقوائم الأسعار وأصنافها وتعييناتها) // R6-4 الكتالوج: +8 (القاموس والحقول والمطابقة: الشركة؛ أب الوحدة؛ فرق القيمة: الخيار والقيمة؛ قيمة الحقل: الصنف والحقل) // R6-4C: +3 (سطر اللقطة، وإعداد الشركة: الشركة والمعدِّل) // R6-4B: +61 مفتاحاً أجنبياً لأوامر الشراء والاستلام والتكاليف والمرتجع // R6-4A: ‏24 (ملف المورد: الشركة، المورد، المعدِّل؛ فاتورة الشراء: الشركة، الفرع، المخزن، المورد، الخزينة، مستند المخزون، مستند العكس، السند، المُرحِّل، العاكس، المنشئ، المعدِّل؛ سطرها: الشركة، الفاتورة، المتغير، الوحدة، المخزن؛ تفضيلات الأعمدة: الشركة، المستخدم؛ إعدادات الفاتورة: الشركة، المعدِّل) · R6-3C: ‏12 (التسوية: الشركة، الخزينة؛ المطابقة: الشركة، التسوية؛ سطر الكشف: الشركة، التسوية، الخزينة، المطابقة؛ سطر الدفتر المطابَق: الشركة، المطابقة، سطر القيد، التسوية) · R6-3B: ‏39 (عكس السند، سند الحساب العام، سطر التسوية، إقفال التحويل وصرف العملة، حساب المصروف وعكسه، سداد السلف وإلغاء المسير، مسودات السندات) · R6-3: ‏6 (مسودة القيد: الشركة، الفرع، القيد، طلب الموافقة؛ مسودة الافتتاح: الشركة، الفرع) · R6-2B: ‏7 (البراند: الشركة، والصنف ببراند؛ قطع التحويل: الشركة، السطر، القطعة؛ مسودة المناقلة: الوجهة؛ مسودة الطلب: الفرع) · R6-2: ‏3 (مسودة أول المدة: الشركة، المخزن، المستند) · R6-1: ‏4 (العروض 2، العدّاد 1، نوع المستند 1) · R5-7: ‏20 (اللقطة 4، التجميع 3، العلامة 1، الختم 2، القائمة 2، رموز الضريبة 1، أسعارها 2، مجموعاتها 1، قواعدها 2، لقطتها 2) · R5-6: ‏29 (المنصة 1، السياسة 2، الخطوات 3، الطلب 3، القرار 2، المصروف 6، المسير 5، سطره 3، السلفة 4) · R5-5: ‏6 (السياسة 1، الأسعار 4، إعادة التقييم 1) · R5-4: ‏36 (الأدوار 3، الخزائن 4، رصيدها 2، رصيد الطرف 3، سطور القيد 2، البنود 4، التخصيص 4، السند 3، جزؤه 4، التحويل 7) · R5-3: ‏10 (قاعدة ترحيل المخزون 4، حساب نوع المخزن 2، التخفيض 4) · R5-1: ‏35 للمحرك · R3-5: ‏9 للأجهزة وPIN · R4-1: ‏22 للكتالوج · R4-2: ‏11 للمخزون · R4-3: ‏17 للحجوزات
  // قيد CHECK أو trigger يسبق المفتاح الأجنبي (P3 وP24 يفحصان صفوف المجموعة)
  // R6-4 الكتالوج: فرق القيمة يحمل التعريف في مفتاحيه، فتعريف الشركة الأخرى يرفضه مفتاح خيار الصنف قبل مفتاح القيمة
  // R6-6: حارس خزينة البطاقة يبحث عنها في شركة نقطة البيع وفرعها قبل المفتاح
  // R6-5: صنف قائمة الأسعار يحمل الصنف في مفتاحي الصنف والمتغير، فصنف الشركة الأخرى يرفضه مفتاح الصنف قبل مفتاح المتغير
  // R6-8: حارس ملف المندوب يفحص مخزن الطريق في فرعه ودور المندوب في شركة الصف قبل المفاتيح
  const SHADOWED = /^(remittance_exceptions_company_id_remittance_id_line_no|courier_profiles_company_id_(fkey|branch_id|party_id|transit_warehouse_id|quarantine_3pl_id)|courier_profiles_storage_fkey|pos_registers_terminal_fkey|price_list_items_company_id_product_id_variant_id|group_member_permissions_permission_key|product_value_extras_company_id_definition_id_value_id|group_grants_permission_key|sod_rules_permission|role_limits_limit_key|role_limits_role_id|role_permissions_role_id|invitation_grants_company_id_fkey|role_grants_company_id_fkey|invitation_grants_role_id|categories_company_id_parent_id|variant_values_company_id_product_id_definition_id|variant_values_company_id_definition_id_value_id|variant_barcodes_company_id_variant_id_unit_id|stock_movements_company_id_warehouse_id_variant_id|stock_movements_company_id_document_id|stock_claims_company_id_cart_id|stock_claims_transfer_fkey|stock_claims_request_fkey|journal_lines_|treasuries_company_id_(fkey|account_id|register_id)|dimension_set_items_company_id_definition_id_value_id|document_taxes_)/;
  // R4-3: claim الحجز بسلة أيضاً يرفضه قيد المصدر الواحد قبل المفتاح
  // R4-2: الحركة لا تُدرج إلا تالية لرصيدها (الحارس قبل المفتاحين)
  // R4-1: عمق التصنيف يُحسب من أبيه قبل المفتاح، وعمودا المتغير يسبقان الأضيق في جدولي القيم والباركود
  const pick = async (t, n) => {
    const has = (await su.query("SELECT 1 FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'company_id'", [t])).rowCount > 0;
    const key = t === 'app.companies' ? 'id' : has ? 'company_id' : null;
    return (await su.query(`SELECT * FROM ${t} ${key ? `WHERE ${key} = $1` : ''} ORDER BY 1 LIMIT 1`, key ? [ID.company(n)] : [])).rows[0];
  };
  const PLATFORM = ['app.accounting_event_sources', 'app.accounting_event_identities', 'app.template_accounts', 'app.template_role_accounts',
    'app.template_rule_sets', 'app.template_rule_lines', 'app.template_rule_conditions', 'app.stock_posting_rules', 'app.template_kind_accounts',
    'app.default_approval_policies', // R5-6
    'app.fx_feed_quotes']; // R6-4C: أسعار لقطة Dinarix منصة بلا شركة
  let k = 0;
  let crossed = 0;
  for (const fk of fks) {
    k += 1;
    const row = await pick(fk.src, 1);
    const foreign = fk.dst === 'app.company_groups' ? null : await pick(fk.dst, 2);
    for (const c of ['token_hash', 'code_hash', 'confirm_hash', 'cancel_hash']) if (c in row) row[c] = crypto.randomBytes(32);
    if ('id' in row) row.id = uid(700000 + k);
    for (const c of ['subject', 'contact']) if (c in row) row[c] = `x${k}@x.test`;
    if ('code' in row) row.code = ['app.categories', 'app.parties', 'app.products', 'app.treasuries'].includes(fk.src) ? null : `X${k}`; // R6-1: أعمدة الرقم الجديدة من العدّاد
    if ('is_default' in row) row.is_default = false;
    if (fk.src === 'app.permission_limits') row.key = 'zz.limit';
    if (fk.src === 'app.roles') row.key = `k${k}`;
    if (fk.src === 'app.command_types') row.type = 'zz.limit';
    if (fk.src === 'app.audit_changes') row.field = 'other';
    // الفهارس الجزئية للمفتوح والحي: النسخة مغلقة كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (['app.role_grants', 'app.permission_exceptions'].includes(fk.src)) row.revoked_at = new Date();
    if (fk.src === 'app.role_grants') row.role_id = uid(980010);
    if (fk.src === 'app.company_transfers') Object.assign(row, fk.cols[0] === 'accepted_by' ? { status: 'accepted', closed_at: new Date() } : { status: 'cancelled', closed_at: new Date() });
    if (fk.src === 'app.group_grants') row.revoked_at = new Date();
    if (fk.src === 'app.ownership_offers') row.cancelled_at = new Date();
    if (fk.src === 'app.code_counters') { row.last_no = 0; row.entity = 'zz'; } // R6-1: العدّاد يبدأ صفراً
    if (fk.src === 'app.product_options') row.position = 9;
    if (fk.src === 'app.variant_barcodes') row.barcode = `X${k}`;
    if (fk.src === 'app.stock_documents') row.no = 900 + k;
    if (fk.src === 'app.stock_drafts') { row.lines = JSON.stringify(row.lines); if (!fk.cols.includes('document_id')) { row.status = 'draft'; row.document_id = null; } } // R6-2: السطور JSON، والمستند فريد فالنسخة مسودة كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.stock_drafts' && fk.cols.includes('to_warehouse_id')) row.kind = 'transfer'; // R6-2B: الوجهة لمسودة المناقلة وحدها
    if (fk.src === 'app.stock_drafts' && fk.cols.includes('branch_id')) Object.assign(row, { kind: 'request', warehouse_id: null, head: '{}' }); // R6-2B: مسودة الطلب بفرع بلا مخزن
    if (fk.src === 'app.stock_transfer_units') row.state = 'received'; // R6-2B: القطعة المفتوحة فريدة، فالنسخة مستلمة كي لا يسبق التفردُ المفتاحَ الأجنبي
    // R6-3: السطور JSON؛ ومسودة القيد تعبر القيدَ مُرحَّلةً بلا طلب موافقة (قيد الحالة يسبق المفتاح)
    if (['app.journal_drafts', 'app.opening_drafts'].includes(fk.src)) row.lines = JSON.stringify(row.lines);
    if (fk.src === 'app.journal_drafts' && fk.cols.includes('entry_id')) Object.assign(row, { status: 'posted', approval_id: null });
    if (fk.src === 'app.stock_movements') row.seq = 900 + k;
    // R6-3C: سطر الدفتر مفتاح سطر المطابقة، فالنسخة على سطر قيد آخر كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.bank_match_lines') row.journal_line_id = (await su.query('SELECT id FROM app.journal_lines WHERE company_id = $1 ORDER BY id OFFSET 1 LIMIT 1', [row.company_id])).rows[0].id;
    // R6-4A: سطر الفاتورة برقم جديد، والمعدِّل يُعبر بنسخة في الشركة الثانية (المفتاح الأساسي بلا معرّف) كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.purchase_invoice_lines') row.line_no = 200 + (k % 300);
    if (['app.purchase_order_lines', 'app.purchase_receipt_lines', 'app.landed_cost_lines', 'app.purchase_return_lines'].includes(fk.src)) row.line_no = 200 + (k % 300);
    if (fk.src === 'app.landed_cost_types') row.code = `t${k}`;
    if (fk.src === 'app.landed_cost_allocations' && fk.cols.includes('variant_id')) row.cost_line_no = 2;
    if (fk.src === 'app.landed_cost_lines' && fk.cols.includes('treasury_id')) row.settlement = 'cash';
    if (fk.src === 'app.supplier_profiles' && fk.cols[0] === 'updated_by') Object.assign(row, { company_id: ID.company(2), party_id: (await su.query('SELECT id FROM app.parties WHERE company_id = $1 ORDER BY id LIMIT 1', [ID.company(2)])).rows[0].id });
    if (fk.src === 'app.document_ui_settings' && fk.cols[0] === 'updated_by') row.company_id = ID.company(2);
    if (fk.src === 'app.fx_feed_settings' && fk.cols[0] === 'updated_by') row.company_id = ID.company(2); // R6-4C: الإعداد صف واحد للشركة
    if (fk.src === 'app.ai_settings' && fk.cols[0] === 'updated_by') row.company_id = ID.company(3); // AI-1: الإعداد صف واحد للشركة
    if (fk.src === 'app.item_field_definitions') row.options = JSON.stringify(row.options); // R6-4 الكتالوج: الخيارات JSON
    if (fk.src === 'app.catalog_import_mappings') row.mapping = JSON.stringify(row.mapping);
    if (fk.src === 'app.brands') row.name = `B${k}`; // R6-2B: الاسم فريد في الشركة
    if (fk.src === 'app.reservations') row.no = 900 + k;
    if (fk.src === 'app.customers') row.phone = `+21891${String(1000000 + k)}`; // R6-1: بصيغة E.164
    if (fk.src === 'app.reservation_lines') row.line_no = 100 + k;
    if (fk.src === 'app.stock_transfers') row.no = 900 + k;
    if (fk.src === 'app.stock_transfer_lines') { row.line_no = 100 + k; row.variant_id = uid(981011); }
    if (fk.src === 'app.count_sessions') { row.no = 900 + k; row.status = 'cancelled'; row.cancelled_at = new Date(); row.cancel_reason = 'اختبار'; }
    if (fk.src === 'app.count_lines') row.variant_id = uid(981011);
    if (fk.src === 'app.warehouse_freezes') row.warehouse_id = ID.warehouse(1, 2);
    if (fk.src === 'app.lots') row.lot_no = `L${k}`;
    if (fk.src === 'app.substitution_groups') row.name = `G${k}`;
    if (fk.src === 'app.substitution_members' && fk.cols.includes('group_id')) row.product_id = uid(981098);
    if (fk.src === 'app.serial_identifiers') row.value = `SNX${k}`;
    if (fk.src === 'app.branch_availability_settings') row.branch_id = ID.branch(1, 2);
    if (fk.src === 'app.stock_requests') { row.no = 900 + k; if (!fk.cols.includes('transfer_id')) row.transfer_id = null; }
    if (fk.src === 'app.stock_request_lines') { row.line_no = 10 + (k % 10); if (!fk.cols.includes('variant_id')) row.variant_id = uid(981011); }
    // R3-5: المفتوح والحي مغلق، والمفتاح العام جديد، كي لا يسبق التفردُ المفتاحَ الأجنبي
    // R5-1: صف الاشتقاق بتاريخ مختلف كي لا يسبق التفردُ المفتاحَ الأجنبي، وإصدار القاعدة جديد
    if (fk.src === 'app.account_determination') row.valid_from = new Date(Date.UTC(1990, 0, 1 + k));
    if (fk.src === 'app.posting_rule_sets') row.version = 900 + k;
    if (fk.src === 'app.posting_rule_lines') row.line_no = 100 + k;
    if (fk.src === 'app.branch_locks' && !fk.cols.includes('branch_id')) row.branch_id = ID.branch(1, 2);
    if (fk.src === 'app.dimension_sets') row.signature = `fpX${k}`;
    if (fk.src === 'app.journal_entries') { row.no = 900 + k; row.operation_id = uid(750000 + k); if (fk.cols.includes('reverses_id')) { row.kind = 'reversal'; row.reason = 'عكس'; } else row.reverses_id = null; if (fk.cols.includes('rule_set_id')) { row.rule_source = 'company'; row.template_key = null; row.template_version = null; } }
    if (fk.src === 'app.journal_lines') row.line_no = 100 + k;
    // R5-4: رقم السند وسطر جزئه جديدان، ودور الطرف آخر حين لا يُعبر الطرف، كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.payments') row.no = 900 + k;
    // R6-3B: أرقام السند العام وصرف العملة وسداد السلفة جديدة كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (['app.account_vouchers', 'app.treasury_exchanges', 'app.advance_repayments'].includes(fk.src)) row.no = 900 + k;
    if (fk.src === 'app.finance_drafts') row.body = JSON.stringify(row.body);
    if (fk.src === 'app.allocations' && fk.cols.includes('undoes_id')) row.kind = 'unreconcile'; // R6-3B: فكّ التخصيص وحده يشير إلى ما يفكّه
    // R6-3B: أعمدة الإقفال والعكس والتسوية لا تُملأ إلا مع حالتها (قيد الحالة يسبق المفتاح)
    if (fk.src === 'app.payments' && fk.cols.includes('adjustment_entry_id')) Object.assign(row, { adjustment_kind: 'discount', adjustment_amount: 1 });
    if (fk.src === 'app.treasury_transfers' && (fk.cols.includes('closed_by') || fk.cols.includes('close_entry_id'))) Object.assign(row, { status: 'cancelled', closed_by: ID.user(1), close_reason: 'إلغاء', close_entry_id: row.sent_entry_id, closed_at: new Date() });
    if (fk.src === 'app.expenses' && (fk.cols.includes('reversed_by') || fk.cols.includes('reversal_entry_id'))) Object.assign(row, { status: 'reversed', reversed_by: ID.user(1), reversal_reason: 'عكس', reversal_entry_id: row.entry_id, reversed_at: new Date() });
    if (fk.src === 'app.payroll_runs' && fk.cols.includes('cancelled_by')) Object.assign(row, { status: 'cancelled', cancel_reason: 'إلغاء', paid_by: null, treasury_id: null, payment_entry_id: null });
    // R5-7: رقم الختم جديد كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.ledger_seals') row.seq = 900 + k;
    // R5-6: رقم المصروف جديد، والطرف يُعبر بمصروف آجل (قيد التسوية يسبق المفتاح)، والسياسة المنسوخة متقاعدة بإصدار جديد
    if (fk.src === 'app.expenses') { row.no = 900 + k; if (fk.cols.includes('party_id')) { row.settlement = 'credit'; row.treasury_id = null; } }
    if (fk.src === 'app.approval_policies') { row.status = 'retired'; row.version = 900 + k; }
    if (fk.src === 'app.approval_steps' && !fk.cols.includes('policy_id')) row.step_no = 2;
    if (fk.src === 'app.payment_splits') row.line_no = 10 + (k % 10);
    if (fk.src === 'app.party_roles' && !fk.cols.includes('party_id')) row.role = 'supplier';
    if (fk.src === 'app.treasuries' && fk.cols.includes('register_id')) row.kind = 'drawer'; // قادح الخزينة يفحص النقطة وفرعها قبل المفتاح
    if (fk.src === 'app.periods') { row.start_date = new Date(Date.UTC(2035, 0, 1 + k)); row.end_date = new Date(Date.UTC(2035, 0, 2 + k)); }
    if (fk.src === 'app.devices') { row.public_key = crypto.randomBytes(91); row.key_hash = crypto.createHash('sha256').update(row.public_key).digest(); }
    if (fk.src === 'app.device_assignments') Object.assign(row, { ended_at: new Date(), ended_by: uid(1), epoch: 900 + k });
    if (fk.src === 'app.device_sessions') row.revoked_at = new Date();
    if (fk.src === 'app.operator_sessions') Object.assign(row, { ended_at: new Date(), end_reason: 'logout' });
    // R6-5: رقم الوردية وقائمة الأسعار واسمها ووحدة الصنف جديدة، وحركة الدرج على تحويل آخر، وتعيين الزبون بنطاقه، كي لا يسبق التفردُ أو قيدُ النطاق المفتاحَ الأجنبي
    if (fk.src === 'app.pos_shifts') row.no = 900 + k;
    if (fk.src === 'app.price_lists') Object.assign(row, { no: 900 + k, name: `L${k}` });
    if (fk.src === 'app.price_list_items') row.unit = `U${k}`;
    if (fk.src === 'app.pos_shift_moves' && !fk.cols.includes('transfer_id') && row.company_id === ID.company(1)) row.transfer_id = uid(981405);
    if (fk.src === 'app.price_list_assignments' && fk.cols.includes('party_id')) Object.assign(row, { scope: 'customer', branch_id: null });
    // R6-6: رقم الفاتورة وسطرها جديدان، والحجز فريد للفاتورة فلا يُنسخ إلا حين يُعبر، والدفعة بطريقة أخرى، وفترة المندوب قديمة لا تتداخل، كي لا يسبق التفردُ أو حارسُ التداخل المفتاحَ الأجنبي
    if (fk.src === 'app.sales_invoices') { row.no = 900 + k; if (!fk.cols.includes('reservation_id')) row.reservation_id = null; }
    if (fk.src === 'app.sales_invoice_lines') row.line_no = 200 + (k % 300);
    if (fk.src === 'app.sales_invoice_payments') row.method = 'card';
    if (fk.src === 'app.party_rep_assignments') Object.assign(row, { valid_from: new Date(Date.UTC(1990, 0, 1 + k)), valid_to: new Date(Date.UTC(1990, 0, 2 + k)) });
    // R6-7: رقم المرتجع وسطره جديدان، ورجل النقد بخزينة أخرى على المرتجع الثاني، كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.sales_returns') row.no = 900 + k;
    if (fk.src === 'app.sales_return_lines') row.line_no = 200 + (k % 300);
    if (fk.src === 'app.sales_return_refunds' && fk.cols.includes('treasury_id')) row.return_id = uid(981560 + (row.company_id === ID.company(1) ? 1 : 2));
    // R6-8: أرقام الكشف والشحنة والعربون جديدة؛ والنسخة على المندوب الاحتياطي بمخزنه، وسطر الشحنة على الشحنة الثانية، كي لا يسبق التفردُ المفتاحَ الأجنبي؛
    // والحجز طلب توصيل حين يُعبر المندوب، والفاتورة فاتورة توصيل حين تُعبر الشحنة أو المندوب، والفحص من مصدر الشحنة حين يُعبر سطرها، والطرف مدموج حين يُعبر المدموج فيه
    const sib = (base) => uid(base + (row.company_id === ID.company(1) ? 1 : 2));
    if (['app.courier_manifests', 'app.shipments'].includes(fk.src)) row.no = 900 + k;
    if (fk.src === 'app.shipments' && !fk.cols.includes('invoice_id')) row.invoice_id = null; // فاتورة التسليم فريدة للشحنة
    if (fk.src === 'app.order_deposits') { if (fk.cols.includes('invoice_id')) Object.assign(row, { kind: 'applied', method: null, treasury_id: null, no: null, year: null }); else row.no = 900 + k; }
    if (fk.src === 'app.courier_profiles' && !fk.cols.some((x) => ['party_id', 'branch_id', 'transit_warehouse_id', 'storage_warehouse_id', 'quarantine_3pl_id'].includes(x))) Object.assign(row, { party_id: sib(981620), transit_warehouse_id: sib(981630), storage_warehouse_id: sib(981740), quarantine_3pl_id: sib(981750) });
    if (fk.src === 'app.shipment_lines' && !fk.cols.includes('shipment_id')) row.shipment_id = sib(981660);
    if (fk.src === 'app.shipment_lines') Object.assign(row, { serials: JSON.stringify(row.serials), lots: JSON.stringify(row.lots) }); // مصفوفتا JSON
    if (fk.src === 'app.reservations' && fk.cols.includes('courier_id')) row.fulfillment = 'courier';
    if (fk.src === 'app.sales_invoices' && (fk.cols.includes('shipment_id') || fk.cols.includes('courier_id'))) Object.assign(row, { channel: 'delivery', register_id: null, shift_id: null, shipment_id: sib(981660), courier_id: sib(981600) });
    if (fk.src === 'app.return_inspections' && fk.cols.includes('shipment_id')) Object.assign(row, { return_id: null, line_no: null });
    if (fk.src === 'app.parties' && fk.cols.includes('merged_into')) row.merged_at = new Date();
    // R6-9: معرّف الحدث ورقم كشف التوريد وسطره جديدان، والسطر غير مسوّى كي لا يسبق التفردُ المفتاحَ الأجنبي
    if (fk.src === 'app.courier_events') row.event_id = `EV-FK-${k}`;
    if (fk.src === 'app.courier_remittances') row.no = 900 + k;
    if (fk.src === 'app.remittance_lines') { row.line_no = 200 + (k % 300); row.settled = false; }
    if (fk.src === 'app.remittance_exceptions' && !fk.cols.includes('remittance_id')) row.line_no = 2;
    // R5-1: بيانات المنصة (القوالب والأحداث) بلا شركة: لا نسخة لشركة أخرى
    if (PLATFORM.includes(fk.src)) continue;
    if (fk.cols.length === 2 && fk.cols[0] !== 'company_id') {
      assert.match(fk.name, /^(group_grants_(group_id_group_membership_id|live_group_id_company_id)|template_(attributes|applications|tracking)_template_key_version|accounting_profiles_template_key_template_version|posting_rule_lines_event_key_amount_source|posting_conditions_event_key_attribute|journal_entries_template_key_template_version|numbering_schemes_entity_level)_fkey$/);
      continue;
    }
    if (fk.cols.length === 1) {
      assert.ok(['app.companies', 'app.company_groups', 'app.users', 'app.sessions', 'app.roles', 'app.permissions', 'app.permission_limits', 'app.group_memberships', 'app.outbox', 'app.stock_movement_types', 'app.accounting_event_types', 'app.posting_roles', 'app.document_types', 'app.cities'].includes(fk.dst), fk.name); // R6-8: المدن الليبية منصة
      row[fk.cols[0]] = fk.dst === 'app.document_types' ? 'zz_none' : fk.dst === 'app.cities' ? 30000 : uid(799999); // R6-1: نوع المستند نص بقيد شكل؛ R6-8: المدينة رقم صغير
      if (fk.cols[0] === 'used_by') row.used_at = new Date();
    } else {
      assert.equal(fk.cols[0], 'company_id', fk.name);
      assert.equal(fk.refs[0], 'company_id', fk.name);
      fk.cols.forEach((c, i) => { if (i > 0 && c !== 'sellable') row[c] = foreign[fk.refs[i]]; });
      crossed += 1;
    }
    for (const c of ['branch_id', 'warehouse_id', 'register_id']) if (fk.cols.length > 1 && c in row && !fk.cols.includes(c) && /exceptions|grants/.test(fk.src)) row[c] = null;
    const inCtx = fk.src === 'app.payroll_runs'; // R6-3B: رقم المسير من عدّاد الشركة في سياقها
    if (inCtx) { await su.query('BEGIN'); await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), ID.company(1)]); }
    const err = await fails(insertCopy(su, fk.src, row));
    if (inCtx) await su.query('ROLLBACK');
    // R6-4 الكتالوج: قادح السلسلة يبحث عن الأب في متغير الصف وشركته قبل المفتاح، فالأب الغريب يُرفض بحقل factor
    if (fk.name === 'variant_units_parent_fk') { assert.equal(err.code, 'QDVAL', fk.name); continue; }
    if (SHADOWED.test(fk.name)) { assert.ok(['23514', '42501', '23503', 'QDSTA'].includes(err.code), fk.name); continue; }
    if (err.code !== '23503') throw new Error(`${fk.name}: ${err.code} ${err.message}`);
    // R6-3B: عدّاد رقم المسير يُدرج بفرع المسير قبل الصف، فيرفض مفتاحُه الفرعَ الغريب أولاً
    if (fk.name === 'payroll_runs_company_id_branch_id_fkey' && err.constraint === 'document_counters_company_id_branch_id_fkey') continue;
    assert.ok(fks.some((x) => x.name === err.constraint && x.src === fk.src && (fk.cols.length > 1 ? x.name === fk.name : x.cols.includes(fk.cols[0]))), `${fk.name}: ${err.constraint}`);
  }
  assert.equal(crossed, 407); // R6-9: +13 مركّبة (أحداث التوصيل 2، كشوف التوريد 4، سطور التوريد 2، استثناءات التوريد 5) // R6-8B: +2 (storage_warehouse_id, handover_document_id) // R6-8: +36 مركّبة (ملف المندوب 4، الكشف 3، الشحنة 12، سطرها 3، المحاولة 1، العربون 7، الحجز 2، الفاتورة 2، الفحص 1، الطرف 1) // R6-7: +18 مركّبة (المرتجع 10: الفرع والمخزن، الفحص، النقطة، الوردية، الفاتورة، الزبون، المندوب، المسوّق، المستند، القيد؛ سطره 3؛ رجل الرد 2؛ الفحص 3) // R6-6: +20 مركّبة (الفاتورة 9: الفرع والمخزن، النقطة، الوردية، الزبون، المندوب، المسوّق، الحجز، المستند، القيد؛ السطر 3؛ الدفعة 2؛ تعيين المندوب 2؛ حدث النقطة 3؛ خزينة البطاقة 1) // R6-5: +20 مركّبة (نقطة البيع ورمزها ووردياتها وحركاتها، وقوائم الأسعار وأصنافها وتعييناتها) // R6-4 الكتالوج: +5 مركّبة (أب الوحدة، فرق القيمة ×2، قيمة الحقل ×2) // R6-4B: +42 مفتاحاً مركّباً لأوامر الشراء والاستلام والتكاليف والمرتجع // R6-4A: ‏12 مركّبة (مورد الملف؛ فرع الفاتورة ومخزنها ومورّدها وخزينتها ومستندا مخزونها وسندها؛ فاتورة السطر ومتغيره ووحدته ومخزنه) · R6-3C: ‏8 مركّبة (خزينة التسوية، تسوية المطابقة، تسوية سطر الكشف وخزينته ومطابقته، مطابقة سطر الدفتر وسطر قيده وتسويته) · R6-3B: ‏26 مركّبة (الجداول الخمسة الجديدة، وقيد التسوية، وقيد إقفال التحويل، وحساب المصروف ومركز تكلفته وقيد عكسه، وفكّ التخصيص...) · R6-3: ‏4 مركّبة (مسودة القيد: الفرع والقيد وطلب الموافقة؛ مسودة الافتتاح: الفرع) · R6-2B: ‏5 مركّبة (الصنف ببراند، سطر التحويل، القطعة، وجهة المناقلة، فرع الطلب) · R6-2: ‏2 مركّبة (المخزن والمستند) · R5-7: ‏10 مركّبة · R5-6: ‏18 مركّبة · R5-4: ‏24 مركّبة · R5-3: ‏3 للتخفيض · R5-1: ‏9 للمحرك
  // ضابط: النسخة السليمة تُقبل
  const good = await pick('app.warehouses', 1);
  await insertCopy(su, 'app.warehouses', { ...good, id: uid(798000), code: 'OK' });
});

test('T21 لا حذف لمن له تابع، ولا CASCADE، ولكل FK فهرس', async () => {
  const { su } = await database();
  const fks = (await su.query(FKS)).rows;
  assert.ok(fks.every((f) => f.del === 'r' && f.upd === 'r'));
  for (const [t, id] of [['company_groups', uid(1)], ['companies', ID.company(1)], ['branches', ID.branch(1)], ['activities', ID.activity(1)], ['warehouses', ID.warehouse(1)]]) {
    const err = await fails(su.query(`DELETE FROM app.${t} WHERE id = $1`, [id]));
    assert.ok(['23503', '23001'].includes(err.code), err.code);
  }
  await fails(su.query('DELETE FROM app.branch_warehouses WHERE warehouse_id = $1', [ID.warehouse(1)]));
  await su.query('DELETE FROM app.activities WHERE id = $1', [ID.activity(1, 2)]); // بلا تابع: ضابط
  const idx = (await su.query(`SELECT i.indrelid::regclass::text AS t, (SELECT array_agg(a.attname::text ORDER BY k.i)
    FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(n, i) LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n) AS cols
    FROM pg_index i WHERE (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) LIKE '(% IS NOT NULL)') AND i.indrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'app'::regnamespace)`)).rows;
  for (const f of fks) {
    const lead = (cols) => [...cols.slice(0, f.cols.length)].sort().join() === [...f.cols].sort().join();
    assert.ok(idx.some((x) => x.t === f.src && lead(x.cols)), `index for ${f.name}`);
  }
});

test('T22 قيود كل جدول', async () => {
  const { su } = await database();
  const c1 = ID.company(1);
  const branch = (id, o = {}) => {
    const r = { company_id: c1, code: `Z${id}`, name: 'ف', status: 'active', is_default: false, ...o };
    return su.query('INSERT INTO app.branches (id, company_id, code, name, status, is_default) VALUES ($1,$2,$3,$4,$5,$6)', [uid(id), r.company_id, r.code, r.name, r.status, r.is_default]);
  };
  await fails(branch(600001, { is_default: true }), '23505', 'branches_one_default');
  await su.query(BULK); // P12 وP22 يفحصان المالك والفرع الافتراضي
  await fails(branch(600002, { is_default: true, status: 'inactive' }), '23514');
  await fails(branch(600003, { code: 'b1' }), '23505', 'branches_code_key');
  await branch(600004, { code: 'SAME' });
  await branch(600005, { code: 'SAME', company_id: ID.company(2) });
  await fails(branch(600006, { status: 'deleted' }), '23514');
  for (const name of ['', ' x', 'x '.repeat(1), 'ا'.repeat(121)]) await fails(branch(600007, { name }), '23514');
  await fails(branch(600008, { code: 'c'.repeat(33) }), '23514');
  await fails(su.query('INSERT INTO app.branches (company_id, code, name) VALUES ($1, $2, $3)', [c1, 'NOID', 'x']), '23502');

  const company = (o) => {
    const r = { status: 'active', cur: 'LYD', tz: 'Africa/Tripoli', ...o };
    return su.query('INSERT INTO app.companies (id, group_id, name, status, base_currency, timezone) VALUES ($1,$2,$3,$4,$5,$6)', [uid(610000), uid(1), 'ش', r.status, r.cur, r.tz]);
  };
  await fails(company({ status: 'trial' }), '23514');
  await fails(company({ cur: 'lyd' }), '23514');
  for (const tz of ['Africa/Nowhere', 'UTC+3', 'Foo/Bar+3', 'ABC3', '+03', 'Etc/GMT+99', 'Etc/GMT-15', '']) await fails(company({ tz }), '23514');
  await company({});
  for (const tz of ['UTC', 'America/Port-au-Prince', 'America/Argentina/Buenos_Aires', 'Etc/GMT+12', 'Etc/GMT-14']) await su.query('UPDATE app.companies SET timezone = $2 WHERE id = $1', [uid(610000), tz]);
  await fails(su.query("UPDATE app.companies SET timezone = 'x' WHERE id = $1", [uid(610000)]), '23514');

  await fails(su.query("UPDATE app.warehouses SET kind = 'shop' WHERE id = $1", [ID.warehouse(1, 4)]), '23514');
  await fails(su.query("UPDATE app.warehouses SET kind = 'damaged' WHERE id = $1", [ID.warehouse(1, 1)]));
  await fails(su.query('UPDATE app.warehouses SET is_sellable = true WHERE id = $1', [ID.warehouse(1, 4)]), '428C9');
  const serve = (w, sellable = true) => su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id, sellable) VALUES ($1,$2,$3,$4)', [c1, ID.branch(1), w, sellable]);
  await fails(serve(ID.warehouse(1, 4)), '23503');
  await fails(serve(ID.warehouse(1, 4), false), '23514');
  await serve(ID.warehouse(1, 3));
  await fails(su.query('UPDATE app.branch_warehouses SET priority = 1001 WHERE company_id = $1', [c1]), '23514');
  await fails(su.query('UPDATE app.pos_registers SET default_warehouse_id = $2 WHERE id = $1', [ID.register(1), ID.warehouse(1, 2)]), '23503');
  await fails(su.query("UPDATE app.activities SET sector_key = 'Big Shop' WHERE id = $1", [ID.activity(1)]), '23514');

  for (const t of ['activities', 'branches', 'warehouses', 'pos_registers']) {
    await fails(su.query(`UPDATE app.${t} SET company_id = $1 WHERE company_id = $2`, [ID.company(2), c1]), '23514');
    await fails(su.query(`UPDATE app.${t} SET id = gen_random_uuid() WHERE company_id = $1`, [c1]), '23514');
  }
  await fails(su.query('UPDATE app.branch_activities SET activity_id = $1 WHERE company_id = $2', [ID.activity(1, 2), c1]), '23514');
  await fails(su.query("UPDATE app.companies SET created_at = now() - interval '1 year' WHERE id = $1", [c1]), '23514');
  await su.query("UPDATE app.branches SET name = 'جديد', version = 99, updated_at = '2000-01-01' WHERE id = $1", [ID.branch(1)]);
  const v = await su.query("SELECT version, updated_at > now() - interval '1 minute' AS fresh FROM app.branches WHERE id = $1", [ID.branch(1)]);
  assert.deepEqual(v.rows[0], { version: 2, fresh: true });
});

test('T23 سباقان: افتراضيان، وربط مخزن مع تحويل نوعه', async () => {
  const { name, su } = await database();
  const [a, b] = [await connect(name), await connect(name)];
  await su.query(BULK);
  await su.query('UPDATE app.branches SET is_default = false WHERE company_id = $1', [ID.company(1)]);
  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  const race = async (first, second, code) => {
    await first();
    const late = second().then(() => null, (e) => e);
    await new Promise((r) => setTimeout(r, 150));
    await a.query('COMMIT');
    const err = await late;
    assert.ok(err && code.includes(err.code), `${err?.code}`);
    await b.query('ROLLBACK');
  };
  await race(
    () => a.query('UPDATE app.branches SET is_default = true WHERE id = $1', [ID.branch(1, 1)]),
    () => b.query('UPDATE app.branches SET is_default = true WHERE id = $1', [ID.branch(1, 2)]), ['23505']);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.branches WHERE is_default AND company_id = $1', [ID.company(1)])).rows[0].n, 1);

  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  await race(
    () => a.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1,$2,$3)', [ID.company(1), ID.branch(1), ID.warehouse(1, 3)]),
    () => b.query("UPDATE app.warehouses SET kind = 'quarantine' WHERE id = $1", [ID.warehouse(1, 3)]), ['23503', '23001']);
  // الترتيب المعاكس: التحويل أولاً فيُرفض الربط
  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  await race(
    () => a.query("UPDATE app.warehouses SET kind = 'quarantine' WHERE id = $1", [ID.warehouse(2, 3)]),
    () => b.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1,$2,$3)', [ID.company(2), ID.branch(2), ID.warehouse(2, 3)]), ['23503']);
});
