CREATE TABLE IF NOT EXISTS collection_customer (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE IF NOT EXISTS collection_agent (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE IF NOT EXISTS collection_payment (
  id text PRIMARY KEY,
  date date NOT NULL,
  customer text NOT NULL REFERENCES collection_customer,
  agent text NOT NULL REFERENCES collection_agent,
  reference text NOT NULL,
  status text NOT NULL CHECK (status IN ('POSTED','PENDING','FAILED')),
  amount_minor integer NOT NULL CHECK (amount_minor >= 0)
);
CREATE INDEX IF NOT EXISTS collection_payment_date_idx ON collection_payment(date);
CREATE TABLE IF NOT EXISTS collection_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date date NOT NULL,
  event text NOT NULL,
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collection_log_date_idx ON collection_log(date, id DESC);
