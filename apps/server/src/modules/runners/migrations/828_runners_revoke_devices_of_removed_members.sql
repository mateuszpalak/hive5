UPDATE runner_devices d SET revoked_at = now()
WHERE d.revoked_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = d.org_id AND m.user_id = d.owner_id);
