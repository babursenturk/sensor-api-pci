CREATE TABLE sensor_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  alarm_active INTEGER NOT NULL,
  alarm_reason TEXT,
  created_at INTEGER NOT NULL
);
