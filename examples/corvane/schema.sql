-- The Corvane Supply Co. order desk: a small schema for the restore drill.
-- Corvane Supply Co. is a fictional distributor; every row is demo data.
-- Amounts are integer cents, so no total is ever rounded.

CREATE TABLE customers (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  credit_limit_cents bigint NOT NULL CHECK (credit_limit_cents >= 0)
);

CREATE TABLE products (
  id bigserial PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents > 0)
);

CREATE TABLE orders (
  id bigserial PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customers (id),
  placed_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'shipped', 'paid'))
);

CREATE TABLE order_lines (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id bigint NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents > 0)
);

CREATE TABLE payments (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders (id),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  paid_at timestamptz NOT NULL,
  method text NOT NULL CHECK (method IN ('bank transfer', 'card', 'cheque'))
);

CREATE INDEX order_lines_order_id ON order_lines (order_id);
CREATE INDEX payments_order_id ON payments (order_id);
