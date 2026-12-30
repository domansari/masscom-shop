CREATE TABLE IF NOT EXISTS expenditures (
  id TEXT PRIMARY KEY,
  spent_on TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL,
  reference TEXT,
  revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  voided_at TEXT,
  void_reason TEXT
);
CREATE INDEX IF NOT EXISTS expenditures_date ON expenditures(spent_on DESC);
