CREATE TABLE receipts (
  app TEXT NOT NULL,
  environment TEXT NOT NULL,
  batchHash TEXT NOT NULL,
  digest TEXT NOT NULL,
  attempt TEXT NOT NULL,
  expiresDay INTEGER NOT NULL,
  PRIMARY KEY (app, environment, batchHash)
);
CREATE INDEX expiry ON receipts (expiresDay);

CREATE TABLE planTotals (
  app TEXT NOT NULL,
  environment TEXT NOT NULL,
  participationWeek TEXT NOT NULL,
  platform TEXT NOT NULL,
  appVersion TEXT NOT NULL,
  planVersion INTEGER NOT NULL,
  key TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (app, environment, participationWeek, platform, appVersion, planVersion, key)
);
