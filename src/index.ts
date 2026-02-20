export interface Env {
  DB: D1Database;
  DEVICE_TOKEN: string;
  CLIENT_TOKEN: string;
  EXPO_ACCESS_TOKEN?: string;
}

const ONE_HOUR_MS = 60 * 60 * 1000;
type Range = { min: number; max: number };

const THRESHOLDS: Record<number, { temp?: Range; hum?: Range; ignoreHum?: boolean; specialTemp2?: boolean }> = {
  0: { temp: { min: 21, max: 29 }, hum: { min: 29, max: 61 } },
  1: { temp: { min: 21, max: 29 }, hum: { min: 29, max: 61 } },
  2: { specialTemp2: true, ignoreHum: true }, // eski kodunda Hum2 kısmı comment'liydi
  3: { temp: { min: 18, max: 31 }, hum: { min: 29, max: 71 } },
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

const ZONE_NAMES: Record<number, string> = {
  0: "Üretim",
  1: "Depo",
  2: "Krem Lehim Soğutucu",
  3: "Krem Lehim Makinesi",
};

/* =======================
   Yardımcılar
======================= */

function json(res: any, status = 200) {
  return new Response(JSON.stringify(res), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function unauthorized() {
  return new Response("Unauthorized", { status: 401 });
}

function inRange(v: number, r: Range) {
  return v > r.min && v < r.max; // eski kod: <max and >min (eşitlik yok)
}

function buildAlarmMessage(
  zone: number,
  type: "temp" | "hum",
  value: number,
  range: Range
): string {

  const zoneName = ZONE_NAMES[zone] ?? `Zone ${zone}`;

  if (value <= range.min) {
    return `${zoneName} Düşük ${type === "temp" ? "Sıcaklık" : "Nem"}`;
  }

  if (value >= range.max) {
    return `${zoneName} Yüksek ${type === "temp" ? "Sıcaklık" : "Nem"}`;
  }

  return `${zoneName} Eşik Aşıldı`;
}

async function sendExpoPush(env: Env, expoTokens: string[], title: string, body: string, data?: any) {
  if (expoTokens.length === 0) return;

  const messages = expoTokens.map(t => ({
    to: t,
    title,
    body,
    sound: "default",
    data: data ?? {},
    priority: "high",
  }));

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  // Opsiyonel: Expo access token kullanacaksan
  /*if (env.EXPO_ACCESS_TOKEN && env.EXPO_ACCESS_TOKEN.trim().length > 0) {
    headers["Authorization"] = `Bearer ${env.EXPO_ACCESS_TOKEN}`;
  }*/

  const res = await fetch(EXPO_PUSH_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(messages),
  });

	//const resr = await fetch(EXPO_PUSH_URL, { method:"POST", headers, body: JSON.stringify(messages) });
	//const txt = await resr.text();
	//console.log("EXPO PUSH RES:", resr.status, txt);
  // Debug için:
  // const txt = await res.text();
  // console.log("expo push res:", res.status, txt);
}

async function getEnabledTokens(env: Env, deviceId: string): Promise<string[]> {
  const rows = await env.DB.prepare(`
    SELECT expo_token
    FROM push_tokens
    WHERE device_id = ? AND enabled = 1
  `).bind(deviceId).all();

  return (rows.results ?? []).map((r: any) => r.expo_token).filter(Boolean);
}
/* =======================
   Eşik Kontrolü
   string => ihlal nedeni
   null => ihlal yok
======================= */
function checkThresholds(payload: any): string | null {
  for (const zoneStr of Object.keys(THRESHOLDS)) {
    const zone = Number(zoneStr);
    const cfg = THRESHOLDS[zone];

    const t = payload[`Temp${zone}`];
    const h = payload[`Hum${zone}`];

    const zoneName = ZONE_NAMES[zone] ?? `Zone ${zone}`;

    const isZone2 = zone === 2;

    if (typeof t !== "number" || typeof h !== "number") continue;

    if (!isZone2) {
      if (t === 0 && h === 0) continue;
      if (t === 0) continue;
      if (h === 0) continue;
    }

    /* =========================
       Temperature kontrol
    ========================== */

    if (cfg.specialTemp2) {
      // Temp2: 0 <= t < 11 OK
      if (!(t >= 0 && t < 11)) {
        if (t < 0) {
          return `${zoneName} Düşük Sıcaklık`;
        }
        return `${zoneName} Yüksek Sıcaklık`;
      }
    } else if (cfg.temp) {
      if (t < cfg.temp.min) {
        return `${zoneName} Düşük Sıcaklık`;
      }
      if (t > cfg.temp.max) {
        return `${zoneName} Yüksek Sıcaklık`;
      }
    }

    /* =========================
       Humidity kontrol
    ========================== */

    if (!cfg.ignoreHum && cfg.hum) {
      if (h < cfg.hum.min) {
        return `${zoneName} Düşük Nem`;
      }
      if (h > cfg.hum.max) {
        return `${zoneName} Yüksek Nem`;
      }
    }
  }

  return null;
}

async function muteAlarm(env: Env, deviceId: string, now: number) {
  await env.DB.prepare(`
    UPDATE alarm_state
    SET active = 0,
        threshold_start = NULL,
        last_seen_violation = NULL,
        muted_until = ?
    WHERE device_id = ?
  `).bind(now + ONE_HOUR_MS, deviceId).run();
}

/* =======================
   Alarm State Güncelleme
======================= */
async function processAlarm(
  env: Env,
  deviceId: string,
  violationReason: string | null,
  now: number
) {
  const row = await env.DB
    .prepare(`SELECT * FROM alarm_state WHERE device_id = ?`)
    .bind(deviceId)
    .first<any>();
	
  if (!row) {
    await env.DB.prepare(`
      INSERT INTO alarm_state
      (device_id, active)
      VALUES (?, 0)
    `).bind(deviceId).run();
  }
  
	if (row?.muted_until && now < row.muted_until) {
	  // Alarm susturulmuş, ihlali görmezden gel
	  return;
	}

  if (violationReason) {
    if (!row || !row.threshold_start) {
      await env.DB.prepare(`
        UPDATE alarm_state
        SET threshold_start = ?, last_seen_violation = ?, reason = ?
        WHERE device_id = ?
      `).bind(now, now, violationReason, deviceId).run();
      return;
    }

    const elapsed = now - row.threshold_start;
    if (elapsed >= ONE_HOUR_MS && row.active === 0) {
	  await env.DB.prepare(`
		UPDATE alarm_state
		SET active = 1, reason = ?
		WHERE device_id = ?
	  `).bind(violationReason, deviceId).run();

	  // ✅ Push: sadece 0->1 geçişinde
	  const tokens = await getEnabledTokens(env, deviceId);

	  // Title/body sade tut
	  await sendExpoPush(
		env,
		tokens,
		"🚨 Alarm",
		violationReason ? `Eşik aşıldı: ${violationReason}` : "Eşik aşıldı",
		{ type: "alarm", deviceId, reason: violationReason }
	  );
	  
	  
    } else {
      await env.DB.prepare(`
        UPDATE alarm_state
        SET last_seen_violation = ?, reason = ?
        WHERE device_id = ?
      `).bind(now, violationReason, deviceId).run();
    }
  } else {
    await env.DB.prepare(`
      UPDATE alarm_state
      SET active = 0,
          reason = NULL,
          threshold_start = NULL,
          last_seen_violation = NULL
      WHERE device_id = ?
    `).bind(deviceId).run();
  }
}

/* =======================
   Worker
======================= */
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();

    /* ---------- INGEST ---------- */
    if (req.method === "POST" && url.pathname === "/ingest") {
      if (req.headers.get("Authorization") !== `Bearer ${env.DEVICE_TOKEN}`) {
        return unauthorized();
      }

      const payload = await req.json();
      const deviceId = "raspi-01";

      await env.DB.prepare(`
        INSERT INTO sensor_readings
        (device_id, payload, created_at)
        VALUES (?, ?, ?)
      `).bind(
        deviceId,
        JSON.stringify(payload),
        now
      ).run();

		await env.DB.prepare(`
		  DELETE FROM sensor_readings
		  WHERE id NOT IN (
			SELECT id
			FROM sensor_readings
			ORDER BY created_at DESC
			LIMIT 100
		  )
		`).run();

      const violationReason = checkThresholds(payload);
      await processAlarm(env, deviceId, violationReason, now);

      return json({ ok: true });
    }

	/* ------------ PUSH TEST ------------- */
	if (req.method === "POST" && url.pathname === "/push/test") {
	  if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) return unauthorized();

	  const deviceId = "raspi-01";
	  const tokens = await getEnabledTokens(env, deviceId);
	  await sendExpoPush(env, tokens, "Test Push", "Push çalışıyor ✅", { type: "test" });

	  return json({ ok: true, tokensCount: tokens.length });
	}

	/* ---------- PUSH REGISTER ---------- */
	if (req.method === "POST" && url.pathname === "/push/register") {
	  if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) {
		return unauthorized();
	  }

	  const body = await req.json().catch(() => null) as any;
	  const deviceId = (body?.deviceId ?? "raspi-01") as string;
	  const expoToken = body?.expoToken as string;
	  const platform = body?.platform as string | undefined;

	  if (!expoToken || typeof expoToken !== "string") {
		return json({ ok: false, error: "missing_expoToken" }, 400);
	  }

	  const now2 = Date.now();

	  // D1/SQLite: UNIQUE(expo_token) var → aynı token gelirse güncelleyelim
	  await env.DB.prepare(`
		INSERT INTO push_tokens (device_id, expo_token, platform, enabled, created_at, updated_at)
		VALUES (?, ?, ?, 1, ?, ?)
		ON CONFLICT(expo_token) DO UPDATE SET
		  device_id = excluded.device_id,
		  platform = excluded.platform,
		  enabled = 1,
		  updated_at = excluded.updated_at
	  `).bind(deviceId, expoToken, platform ?? null, now2, now2).run();

	  return json({ ok: true });
	}

    /* ---------- LATEST ---------- */
    if (req.method === "GET" && url.pathname === "/latest") {
      if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) {
        return unauthorized();
      }

      const reading = await env.DB.prepare(`
        SELECT payload, created_at
        FROM sensor_readings
        ORDER BY created_at DESC
        LIMIT 1
      `).first<any>();

		const alarm = await env.DB.prepare(`
		  SELECT active, reason, threshold_start, last_seen_violation, muted_until, acknowledged_at
		  FROM alarm_state
		  WHERE device_id = ?
		`).bind("raspi-01").first<any>();

      return json({
        reading: reading ? {
          data: JSON.parse(reading.payload),
          created_at: reading.created_at
        } : null,
        alarm
      });
    }

    /* ---------- HISTORY ---------- */
    if (req.method === "GET" && url.pathname === "/history") {
      if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) {
        return unauthorized();
      }

      const limit = Math.min(
        Number(url.searchParams.get("limit") ?? 100),
        500
      );

      const rows = await env.DB.prepare(`
        SELECT payload, created_at
        FROM sensor_readings
        ORDER BY created_at DESC
        LIMIT ?
      `).bind(limit).all();

      return json({
        items: rows.results.map(r => ({
          created_at: r.created_at,
          data: JSON.parse(r.payload)
        }))
      });
    }

    /* ---------- ALARM ACK ---------- */
    if (req.method === "POST" && url.pathname === "/alarm/ack") {
      if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) {
        return unauthorized();
      }

      await env.DB.prepare(`
        UPDATE alarm_state
        SET active = 0,
            threshold_start = NULL,
            last_seen_violation = NULL,
            acknowledged_at = ?
        WHERE device_id = ?
      `).bind(now, "raspi-01").run();

      return json({ ok: true });
    }

    /* ---------- ALARM MUTE ---------- */
    if (req.method === "POST" && url.pathname === "/alarm/mute") {
      if (req.headers.get("Authorization") !== `Bearer ${env.CLIENT_TOKEN}`) {
        return unauthorized();
      }
		await muteAlarm(env, "raspi-01", now);

      return json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }
};
