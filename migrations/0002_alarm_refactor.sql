-- 1) sensor_readings tablosunu sadeleştir
CREATE TABLE sensor_readings_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- 2) Eski verileri taşı (alarm alanlarını at)
INSERT INTO sensor_readings_new (id, device_id, payload, created_at)
SELECT id, device_id, payload, created_at
FROM sensor_readings;

-- 3) Eski tabloyu sil
DROP TABLE sensor_readings;

-- 4) Yeni tabloyu eski isimle yeniden adlandır
ALTER TABLE sensor_readings_new RENAME TO sensor_readings;

-- 5) Alarm state tablosu (asıl kritik kısım)
CREATE TABLE alarm_state (
  device_id TEXT PRIMARY KEY,

  active INTEGER NOT NULL DEFAULT 0,
  reason TEXT,

  threshold_start INTEGER,
  last_seen_violation INTEGER,

  acknowledged_at INTEGER
);
