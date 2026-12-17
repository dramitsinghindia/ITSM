-- =============================================================================
-- ITSM Platform: Seed Data
-- Run after schema.sql to populate a demo tenant with sample data
-- =============================================================================

-- Insert a demo tenant
INSERT INTO tenant (id, name, domain, settings) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Acme Corporation', 'acme.example.com', '{}')
ON CONFLICT (id) DO NOTHING;

-- Insert a 24x7 business calendar
INSERT INTO business_calendar (id, tenant_id, name, timezone, week, holidays) VALUES
  ('cal-24x7', '00000000-0000-0000-0000-000000000001', '24x7', 'UTC',
   '{"0": [{"start": "00:00", "end": "24:00"}], "1": [{"start": "00:00", "end": "24:00"}], "2": [{"start": "00:00", "end": "24:00"}], "3": [{"start": "00:00", "end": "24:00"}], "4": [{"start": "00:00", "end": "24:00"}], "5": [{"start": "00:00", "end": "24:00"}], "6": [{"start": "00:00", "end": "24:00"}]}'::jsonb,
   '{}')
ON CONFLICT (id) DO NOTHING;

-- Insert a business hours calendar (Mon-Fri 9-17 UTC)
INSERT INTO business_calendar (id, tenant_id, name, timezone, week, holidays) VALUES
  ('cal-business', '00000000-0000-0000-0000-000000000001', 'Business Hours', 'UTC',
   '{"1": [{"start": "09:00", "end": "17:00"}], "2": [{"start": "09:00", "end": "17:00"}], "3": [{"start": "09:00", "end": "17:00"}], "4": [{"start": "09:00", "end": "17:00"}], "5": [{"start": "09:00", "end": "17:00"}]}'::jsonb,
   '{"2024-12-25", "2025-01-01"}')
ON CONFLICT (id) DO NOTHING;

-- Insert demo users
INSERT INTO app_user (id, tenant_id, email, name, avatar_url, roles, settings) VALUES
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000001', 'admin@acme.com', 'Admin User', NULL, ARRAY['tenant_admin'], '{}'),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000001', 'agent1@acme.com', 'Alice Agent', NULL, ARRAY['agent'], '{}'),
  ('33333333-3333-3333-3333-333333333333', '00000000-0000-0000-0000-000000000001', 'agent2@acme.com', 'Bob Agent', NULL, ARRAY['agent'], '{}'),
  ('44444444-4444-4444-4444-444444444444', '00000000-0000-0000-0000-000000000001', 'manager@acme.com', 'Carol Manager', NULL, ARRAY['group_manager'], '{}'),
  ('55555555-5555-5555-5555-555555555555', '00000000-0000-0000-0000-000000000001', 'user1@acme.com', 'Dave User', NULL, ARRAY['end_user'], '{}'),
  ('66666666-6666-6666-6666-666666666666', '00000000-0000-0000-0000-000000000001', 'user2@acme.com', 'Eve User', NULL, ARRAY['end_user'], '{}')
ON CONFLICT (id) DO NOTHING;

-- Insert assignment groups
INSERT INTO assignment_group (id, tenant_id, name, description, manager_id, settings) VALUES
  ('grp-1', '00000000-0000-0000-0000-000000000001', 'Service Desk', 'First-line support', '44444444-4444-4444-4444-444444444444', '{}'),
  ('grp-2', '00000000-0000-0000-0000-000000000001', 'Infrastructure', 'Servers, network, cloud', '44444444-4444-4444-4444-444444444444', '{}'),
  ('grp-3', '00000000-0000-0000-0000-000000000001', 'Applications', 'Business applications support', '44444444-4444-4444-4444-444444444444', '{}')
ON CONFLICT (id) DO NOTHING;

-- Insert group members
INSERT INTO group_member (tenant_id, group_id, user_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'grp-1', '22222222-2222-2222-2222-222222222222'),
  ('00000000-0000-0000-0000-000000000001', 'grp-1', '33333333-3333-3333-3333-333333333333'),
  ('00000000-0000-0000-0000-000000000001', 'grp-2', '22222222-2222-2222-2222-222222222222'),
  ('00000000-0000-0000-0000-000000000001', 'grp-3', '33333333-3333-3333-3333-333333333333')
ON CONFLICT DO NOTHING;

-- Insert catalog categories
INSERT INTO catalog_category (id, tenant_id, name, description, icon, parent_id, is_active) VALUES
  ('cat-1', '00000000-0000-0000-0000-000000000001', 'Hardware', 'Laptops, monitors, accessories', '💻', NULL, true),
  ('cat-2', '00000000-0000-0000-0000-000000000001', 'Software', 'Licenses, access, installations', '📦', NULL, true),
  ('cat-3', '00000000-0000-0000-0000-000000000001', 'Access', 'VPN, systems, permissions', '🔐', NULL, true)
ON CONFLICT (id) DO NOTHING;

-- Insert catalog items
INSERT INTO catalog_item (id, tenant_id, category_id, name, description, workflow, sla_policy_id, is_active) VALUES
  ('item-1', '00000000-0000-0000-0000-000000000001', 'cat-1', 'New Laptop Request', 'Request a new laptop for work', 'standard', NULL, true),
  ('item-2', '00000000-0000-0000-0000-000000000001', 'cat-2', 'Software License', 'Request a software license', 'approval', NULL, true),
  ('item-3', '00000000-0000-0000-0000-000000000001', 'cat-3', 'VPN Access', 'Request VPN access', 'standard', NULL, true)
ON CONFLICT (id) DO NOTHING;

-- Insert priority matrix
INSERT INTO priority_matrix (tenant_id, urgency, impact, priority) VALUES
  ('00000000-0000-0000-0000-000000000001', 1, 1, 1),
  ('00000000-0000-0000-0000-000000000001', 1, 2, 2),
  ('00000000-0000-0000-0000-000000000001', 1, 3, 3),
  ('00000000-0000-0000-0000-000000000001', 2, 1, 2),
  ('00000000-0000-0000-0000-000000000001', 2, 2, 3),
  ('00000000-0000-0000-0000-000000000001', 2, 3, 4),
  ('00000000-0000-0000-0000-000000000001', 3, 1, 3),
  ('00000000-0000-0000-0000-000000000001', 3, 2, 4),
  ('00000000-0000-0000-0000-000000000001', 3, 3, 5)
ON CONFLICT (tenant_id, urgency, impact) DO NOTHING;

-- Insert SLA policies
INSERT INTO sla_policy (id, tenant_id, name, calendar_id, metric, target_minutes, warn_thresholds, conditions) VALUES
  ('sla-1', '00000000-0000-0000-0000-000000000001', 'P1 Response - 24x7', 'cal-24x7', 'response', 30, ARRAY[75, 90], '{"priority": 1}'),
  ('sla-2', '00000000-0000-0000-0000-000000000001', 'P1 Resolution - 24x7', 'cal-24x7', 'resolution', 240, ARRAY[75, 90], '{"priority": 1}'),
  ('sla-3', '00000000-0000-0000-0000-000000000001', 'P2 Response - Business', 'cal-business', 'response', 120, ARRAY[75, 90], '{"priority": 2}'),
  ('sla-4', '00000000-0000-0000-0000-000000000001', 'P2 Resolution - Business', 'cal-business', 'resolution', 480, ARRAY[75, 90], '{"priority": 2}'),
  ('sla-5', '00000000-0000-0000-0000-000000000001', 'P3 Response - Business', 'cal-business', 'response', 480, ARRAY[75, 90], '{"priority": 3}'),
  ('sla-6', '00000000-0000-0000-0000-000000000001', 'P3 Resolution - Business', 'cal-business', 'resolution', 1440, ARRAY[75, 90], '{"priority": 3}')
ON CONFLICT (id) DO NOTHING;

-- Insert sample tickets
INSERT INTO ticket (id, tenant_id, number, type, title, description, status, priority, category_id, is_major, child_count, requester_id, assignee_id, assignment_group_id, version) VALUES
  ('tkt-1', '00000000-0000-0000-0000-000000000001', 'INC-000001', 'incident', 'Email server down', 'Users unable to send/receive emails since 09:00', 'in_progress', 1, 'cat-1', false, 0, '55555555-5555-5555-5555-555555555555', '22222222-2222-2222-2222-222222222222', 'grp-2', 1),
  ('tkt-2', '00000000-0000-0000-0000-000000000001', 'INC-000002', 'incident', 'VPN connection fails', 'Cannot connect to corporate VPN from home', 'new', 2, 'cat-3', false, 0, '66666666-6666-6666-6666-666666666666', NULL, NULL, 1),
  ('tkt-3', '00000000-0000-0000-0000-000000000001', 'REQ-000001', 'request', 'New laptop for new hire', 'Need MacBook Pro for John starting Monday', 'assigned', 3, 'cat-1', false, 0, '55555555-5555-5555-5555-555555555555', '33333333-3333-3333-3333-333333333333', 'grp-1', 1),
  ('tkt-4', '00000000-0000-0000-0000-000000000001', 'INC-000003', 'incident', 'Printer not working', 'Floor 3 printer shows error code 0x800', 'pending_customer', 4, 'cat-1', false, 0, '66666666-6666-6666-6666-666666666666', '22222222-2222-2222-2222-222222222222', 'grp-1', 1),
  ('tkt-5', '00000000-0000-0000-0000-000000000001', 'INC-000004', 'incident', 'Application crash', 'CRM app crashes on startup', 'resolved', 3, 'cat-2', false, 0, '55555555-5555-5555-5555-555555555555', '33333333-3333-3333-3333-333333333333', 'grp-3', 2)
ON CONFLICT (id) DO NOTHING;

-- Insert SLA instances for tickets
INSERT INTO sla_instance (id, tenant_id, ticket_id, policy_id, metric, calendar_id, state, target_ms, elapsed_ms, segment_started_at, due_at, breached, warned_thresholds, generation) VALUES
  ('sla-1', '00000000-0000-0000-0000-000000000001', 'tkt-1', 'sla-1', 'response', 'cal-24x7', 'running', 1800000, 0, extract(epoch from now()) * 1000, extract(epoch from (now() + interval '30 minutes')) * 1000, false, '{}', 1),
  ('sla-2', '00000000-0000-0000-0000-000000000001', 'tkt-1', 'sla-2', 'resolution', 'cal-24x7', 'running', 14400000, 0, extract(epoch from now()) * 1000, extract(epoch from (now() + interval '4 hours')) * 1000, false, '{}', 1),
  ('sla-3', '00000000-0000-0000-0000-000000000001', 'tkt-2', 'sla-3', 'response', 'cal-business', 'running', 7200000, 0, extract(epoch from now()) * 1000, extract(epoch from (now() + interval '2 hours')) * 1000, false, '{}', 1),
  ('sla-4', '00000000-0000-0000-0000-000000000001', 'tkt-3', 'sla-5', 'response', 'cal-business', 'running', 28800000, 0, extract(epoch from now()) * 1000, extract(epoch from (now() + interval '8 hours')) * 1000, false, '{}', 1)
ON CONFLICT (id) DO NOTHING;

-- Insert ticket comments
INSERT INTO ticket_comment (id, tenant_id, ticket_id, author_id, body, is_internal) VALUES
  ('cmt-1', '00000000-0000-0000-0000-000000000001', 'tkt-1', '55555555-5555-5555-5555-555555555555', 'Email has been down since 9am. Multiple users affected.', false),
  ('cmt-2', '00000000-0000-0000-0000-000000000001', 'tkt-1', '22222222-2222-2222-2222-222222222222', 'Investigating the mail server. Found disk space issue.', true),
  ('cmt-3', '00000000-0000-0000-0000-000000000001', 'tkt-2', '66666666-6666-6666-6666-666666666666', 'Getting "connection timeout" error when trying to connect to VPN.', false),
  ('cmt-4', '00000000-0000-0000-0000-000000000001', 'tkt-3', '55555555-5555-5555-5555-555555555555', 'New hire John starts Monday. Need laptop ready by Friday.', false),
  ('cmt-5', '00000000-0000-0000-0000-000000000001', 'tkt-4', '66666666-6666-6666-6666-666666666666', 'Printer on floor 3 showing error. Cannot print.', false),
  ('cmt-6', '00000000-0000-0000-0000-000000000001', 'tkt-4', '22222222-2222-2222-2222-222222222222', 'Need user to check paper tray and toner levels.', true),
  ('cmt-7', '00000000-0000-0000-0000-000000000001', 'tkt-5', '55555555-5555-5555-5555-555555555555', 'CRM app crashes immediately on launch.', false),
  ('cmt-8', '00000000-0000-0000-0000-000000000001', 'tkt-5', '33333333-3333-3333-3333-333333333333', 'Reinstalled CRM client. Issue resolved.', false)
ON CONFLICT (id) DO NOTHING;

-- Insert KB articles
INSERT INTO kb_article (id, tenant_id, title, status, visibility, category_id, owner_id, current_version) VALUES
  ('kb-1', '00000000-0000-0000-0000-000000000001', 'How to connect to VPN', 'published', 'internal', 'cat-3', '22222222-2222-2222-2222-222222222222', 1),
  ('kb-2', '00000000-0000-0000-0000-000000000001', 'Requesting a new laptop', 'published', 'public', 'cat-1', '33333333-3333-3333-3333-333333333333', 1),
  ('kb-3', '00000000-0000-0000-0000-000000000001', 'Troubleshooting printer issues', 'published', 'internal', 'cat-1', '22222222-2222-2222-2222-222222222222', 1)
ON CONFLICT (id) DO NOTHING;

-- Insert KB article versions
INSERT INTO kb_article_version (id, article_id, version, body_md, body_html, editor_id, change_note) VALUES
  ('kbv-1', 'kb-1', 1, '# VPN Connection Guide\n\n1. Open VPN client\n2. Enter credentials\n3. Click Connect', '<h1>VPN Connection Guide</h1><ol><li>Open VPN client</li><li>Enter credentials</li><li>Click Connect</li></ol>', '22222222-2222-2222-2222-222222222222', 'Initial version'),
  ('kbv-2', 'kb-2', 1, '# New Laptop Request\n\n1. Go to catalog\n2. Select "New Laptop Request"\n3. Fill form and submit', '<h1>New Laptop Request</h1><ol><li>Go to catalog</li><li>Select "New Laptop Request"</li><li>Fill form and submit</li></ol>', '33333333-3333-3333-3333-333333333333', 'Initial version'),
  ('kbv-3', 'kb-3', 1, '# Printer Troubleshooting\n\n1. Check paper tray\n2. Check toner\n3. Restart printer', '<h1>Printer Troubleshooting</h1><ol><li>Check paper tray</li><li>Check toner</li><li>Restart printer</li></ol>', '22222222-2222-2222-2222-222222222222', 'Initial version')
ON CONFLICT (id) DO NOTHING;

-- Insert CI classes
INSERT INTO ci_class (id, tenant_id, name, description, icon, parent_id) VALUES
  ('cic-1', '00000000-0000-0000-0000-000000000001', 'Server', 'Physical or virtual server', '🖥️', NULL),
  ('cic-2', '00000000-0000-0000-0000-000000000001', 'Application', 'Business application', '📱', NULL),
  ('cic-3', '00000000-0000-0000-0000-000000000001', 'Database', 'Database instance', '🗄️', NULL),
  ('cic-4', '00000000-0000-0000-0000-000000000001', 'Network Device', 'Switch, router, firewall', '🔌', NULL)
ON CONFLICT (id) DO NOTHING;

-- Insert CIs
INSERT INTO config_item (id, tenant_id, class_id, name, serial_number, status, environment, attributes, owner_group_id) VALUES
  ('ci-1', '00000000-0000-0000-0000-000000000001', 'cic-1', 'MAIL-SRV-01', 'SRV-001', 'active', 'production', '{"os": "Linux", "cpu": "8 cores", "ram": "32GB"}', 'grp-2'),
  ('ci-2', '00000000-0000-0000-0000-000000000001', 'cic-2', 'Email Service', NULL, 'active', 'production', '{"version": "2.4.1", "language": "Go"}', 'grp-2'),
  ('ci-3', '00000000-0000-0000-0000-000000000001', 'cic-1', 'VPN-GW-01', 'SRV-002', 'active', 'production', '{"os": "Linux", "cpu": "4 cores", "ram": "16GB"}', 'grp-2'),
  ('ci-4', '00000000-0000-0000-0000-000000000001', 'cic-2', 'CRM Application', NULL, 'active', 'production', '{"version": "5.2.0", "vendor": "Salesforce"}', 'grp-3')
ON CONFLICT (id) DO NOTHING;

-- Insert CI relationships
INSERT INTO ci_relationship (tenant_id, source_id, target_id, type) VALUES
  ('00000000-0000-0000-0000-000000000001', 'ci-2', 'ci-1', 'runs_on'),
  ('00000000-0000-0000-0000-000000000001', 'ci-4', 'ci-1', 'runs_on')
ON CONFLICT DO NOTHING;

-- Link tickets to CIs
INSERT INTO ticket_ci (tenant_id, ticket_id, ci_id, relation) VALUES
  ('00000000-0000-0000-0000-000000000001', 'tkt-1', 'ci-1', 'affects'),
  ('00000000-0000-0000-0000-000000000001', 'tkt-1', 'ci-2', 'affects'),
  ('00000000-0000-0000-0000-000000000001', 'tkt-2', 'ci-3', 'affects'),
  ('00000000-0000-0000-0000-000000000001', 'tkt-5', 'ci-4', 'affects')
ON CONFLICT DO NOTHING;
