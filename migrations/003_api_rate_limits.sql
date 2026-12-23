CREATE TABLE api_rate_limits (
  scope text NOT NULL CHECK (scope IN ('actor', 'auth_failure', 'webhook')),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 128),
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (scope, subject)
);

CREATE INDEX api_rate_limits_window_idx ON api_rate_limits (window_start);
