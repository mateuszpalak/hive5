WITH approver AS (
  SELECT i.id, i.source, coalesce(last_act.actor_id, i.installed_by) AS user_id, i.org_id
  FROM installations i
  LEFT JOIN LATERAL (
    SELECT a.actor_id
    FROM audit_log a
    WHERE a.org_id = i.org_id
      AND a.actor_kind = 'user'
      AND a.target = 'guideline:' || i.slug
      AND a.action IN ('marketplace.install', 'marketplace.update', 'marketplace.enable')
    ORDER BY a.created_at DESC
    LIMIT 1
  ) last_act ON true
  WHERE i.kind = 'guideline' AND i.enabled
),
turned_off AS (
  UPDATE installations i SET enabled = false
  FROM approver p
  LEFT JOIN org_members m ON m.org_id = p.org_id AND m.user_id = p.user_id
  WHERE i.id = p.id
    AND (m.role = 'member' OR (p.source = 'org' AND m.role IS NULL))
  RETURNING i.org_id, i.slug, i.version
)
INSERT INTO audit_log (org_id, actor_kind, action, target, data)
SELECT org_id, 'system', 'marketplace.disable', 'guideline:' || slug,
       jsonb_build_object('version', version, 'reason', 'not_approved_by_admin')
FROM turned_off;
