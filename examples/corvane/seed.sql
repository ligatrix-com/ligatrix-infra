-- Demo rows for the Corvane Supply Co. order desk. Customer names are
-- labelled as demo customers; quotes and accents are there on purpose, so the
-- drill shows they survive a backup and a restore byte for byte.

INSERT INTO customers (name, city, credit_limit_cents) VALUES
  ('Demo customer 01, grocer', 'Lyon', 500000),
  ('Demo customer 02, café « Été »', 'Montréal', 250000),
  ('Demo customer 03, l''atelier hardware', 'Québec', 750000),
  ('Demo customer 04, bakery', 'Århus', 300000),
  ('Demo customer 05, florist', 'Porto', 150000),
  ('Demo customer 06, "corner" pharmacy', 'Seville', 400000),
  ('Demo customer 07, bookshop', 'Zürich', 200000),
  ('Demo customer 08, deli', 'Kraków', 350000),
  ('Demo customer 09, garden centre', 'Bristol', 600000),
  ('Demo customer 10, print shop', 'Gdańsk', 180000),
  ('Demo customer 11, tea room', 'Málaga', 120000),
  ('Demo customer 12, ironmonger', 'Ghent', 900000);

INSERT INTO products (sku, name, unit_price_cents) VALUES
  ('PAL-1200', 'Wooden pallet, 1200 x 800', 1850),
  ('JCK-2500', 'Pallet jack, 2500 kg', 42900),
  ('FLM-0500', 'Stretch film, 500 mm roll', 1295),
  ('BOX-4030', 'Corrugated box, 40 x 30 x 30, pack of 25', 2450),
  ('TPE-0048', 'Packing tape, 48 mm, pack of 6', 1180),
  ('LBL-0100', 'Shipping labels, 100 x 150, roll of 500', 1640),
  ('GLV-0009', 'Work gloves, size 9, pack of 12', 2275),
  ('VST-HIVS', 'High-visibility vest', 695),
  ('SHL-1800', 'Steel shelving unit, 1800 mm', 18900),
  ('CRT-0060', 'Stacking crate, 60 l', 1525),
  ('BUB-1000', 'Bubble wrap, 1000 mm roll', 3390),
  ('STR-0012', 'Strapping set, 12 mm', 8650),
  ('BMP-0450', 'Dock bumper, 450 mm', 6400),
  ('TIE-0300', 'Cable ties, 300 mm, bag of 100', 545),
  ('FMT-0050', 'Floor marking tape, 50 mm', 1490),
  ('LDR-0005', 'Step ladder, 5 steps', 7990);

-- 48 orders across the 12 customers, one every 13 hours from 1 October 2026.
INSERT INTO orders (customer_id, placed_at, status)
SELECT ((n - 1) % 12) + 1,
       timestamptz '2026-10-01 08:00:00+00' + n * interval '13 hours',
       CASE WHEN n % 2 = 0 THEN 'paid' WHEN n % 3 = 0 THEN 'shipped' ELSE 'open' END
FROM generate_series(1, 48) AS n;

-- Three lines per order, at the product's price.
INSERT INTO order_lines (order_id, product_id, quantity, unit_price_cents)
SELECT o.id, p.id, 1 + ((o.id + k) % 5), p.unit_price_cents
FROM orders AS o
CROSS JOIN generate_series(0, 2) AS k
JOIN products AS p ON p.id = ((o.id * 3 + k * 5) % 16) + 1;

-- Every paid order has one payment for its exact total.
INSERT INTO payments (order_id, amount_cents, paid_at, method)
SELECT o.id,
       sum(l.quantity * l.unit_price_cents),
       o.placed_at + interval '2 days',
       (ARRAY['bank transfer', 'card', 'cheque'])[1 + (o.id % 3)]
FROM orders AS o
JOIN order_lines AS l ON l.order_id = o.id
WHERE o.status = 'paid'
GROUP BY o.id, o.placed_at;
