#!/bin/sh
(
set -eu
psql -X --username "${POSTGRES_USER:-postgres}" --dbname postgres --set ON_ERROR_STOP=on \
  --set app_password="$APP_DB_PASSWORD" --set sandbox_password="$SANDBOX_DB_PASSWORD" <<'SQL'
CREATE ROLE agent_app LOGIN PASSWORD :'app_password';
CREATE ROLE collection_app LOGIN PASSWORD :'sandbox_password';
CREATE DATABASE agent_platform OWNER agent_app;
CREATE DATABASE agent_test OWNER agent_app;
CREATE DATABASE collection_sandbox OWNER collection_app;
REVOKE CONNECT ON DATABASE agent_platform FROM PUBLIC;
REVOKE CONNECT ON DATABASE agent_test FROM PUBLIC;
REVOKE CONNECT ON DATABASE collection_sandbox FROM PUBLIC;
\connect agent_platform
CREATE EXTENSION vector;
\connect agent_test
CREATE EXTENSION vector;
SQL
)
