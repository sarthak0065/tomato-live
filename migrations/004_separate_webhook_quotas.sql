ALTER TABLE api_rate_limits DROP CONSTRAINT api_rate_limits_scope_check;
ALTER TABLE api_rate_limits ADD CONSTRAINT api_rate_limits_scope_check
  CHECK (scope IN ('actor', 'auth_failure', 'webhook', 'webhook_invalid'));

-- Legacy webhook counters mixed verified and unverified attempts. Conservatively
-- retain them in the invalid-attempt scope so verified payments start unpoisoned.
UPDATE api_rate_limits SET scope = 'webhook_invalid' WHERE scope = 'webhook';
