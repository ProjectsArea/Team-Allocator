/**
 * Netlify Function — same API as server.js (/api/state|assign|size|remove)
 * Set MONGODB_URI in Netlify → Site settings → Environment variables
 */
const { MongoClient } = require("mongodb");

const DOC_ID = "shared";
const TEAMS = 10;
const DB_NAME = process.env.MONGODB_DB || "team_allocator";

let cached = { client: null, col: null };

async function collection() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI env var is not set");
  if (cached.col) return cached.col;
  const client = new MongoClient(uri);
  await client.connect();
  cached.client = client;
  cached.col = client.db(DB_NAME).collection("allocation");
  return cached.col;
}

function defaultState() {
  return { _id: DOC_ID, size: 5, teams: {} };
}

async function getState(col) {
  const doc = await col.findOne({ _id: DOC_ID });
  if (!doc) {
    const fresh = defaultState();
    await col.insertOne(fresh);
    return fresh;
  }
  return doc;
}

function publicState(doc) {
  return { size: doc.size, teams: doc.teams || {} };
}

function json(status, body) {
  return {
    statusCode: status,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function routeName(event) {
  const raw = event.path || "";
  const parts = raw.split("/").filter(Boolean);
  // /.netlify/functions/api/state  OR  /api/state
  const i = parts.lastIndexOf("api");
  if (i >= 0 && parts[i + 1]) return parts[i + 1];
  return parts[parts.length - 1] || "";
}

function parseBody(event) {
  if (!event.body) return {};
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

exports.handler = async (event) => {
  try {
    const name = routeName(event);
    const method = (event.httpMethod || "GET").toUpperCase();
    const col = await collection();

    if (name === "state" && method === "GET") {
      return json(200, publicState(await getState(col)));
    }

    if (name === "size" && method === "POST") {
      const body = parseBody(event);
      const size = parseInt(body.size, 10);
      if (!(size >= 1 && size <= 10)) return json(400, { error: "Team size must be 1–10." });

      const doc = await getState(col);
      const teams = doc.teams || {};
      let largest = 0;
      for (const sheet of Object.keys(teams)) {
        const counts = {};
        for (const id of Object.keys(teams[sheet])) {
          const t = Number(teams[sheet][id]);
          if (t) counts[t] = (counts[t] || 0) + 1;
        }
        largest = Math.max(largest, ...Object.values(counts), 0);
      }
      if (size < largest) {
        return json(409, {
          error: `Cannot set size below ${largest}; a team already has that many students.`,
        });
      }
      await col.updateOne({ _id: DOC_ID }, { $set: { size } }, { upsert: true });
      return json(200, publicState(await getState(col)));
    }

    if (name === "assign" && method === "POST") {
      const body = parseBody(event);
      const sheet = String(body.sheet || "").trim();
      const team = parseInt(body.team, 10);
      const ids = Array.isArray(body.ids)
        ? [...new Set(body.ids.map(String).filter(Boolean))]
        : [];

      if (!sheet) return json(400, { error: "Missing sheet." });
      if (!(team >= 1 && team <= TEAMS)) return json(400, { error: "Invalid team." });
      if (!ids.length) return json(400, { error: "No students selected." });

      const doc = await getState(col);
      const size = doc.size || 5;
      const teams = { ...(doc.teams || {}) };
      const map = { ...(teams[sheet] || {}) };

      for (const id of ids) {
        if (map[id]) {
          return json(409, {
            error: "One or more students are already assigned. Refresh and try again.",
          });
        }
      }

      let count = 0;
      for (const id of Object.keys(map)) {
        if (Number(map[id]) === team) count++;
      }
      if (count + ids.length > size) {
        return json(409, { error: `Team ${team} does not have enough free spots.` });
      }

      for (const id of ids) map[id] = team;
      teams[sheet] = map;
      await col.updateOne({ _id: DOC_ID }, { $set: { teams } }, { upsert: true });
      return json(200, publicState(await getState(col)));
    }

    if (name === "remove" && method === "POST") {
      const body = parseBody(event);
      const sheet = String(body.sheet || "").trim();
      const ids = Array.isArray(body.ids)
        ? [...new Set(body.ids.map(String).filter(Boolean))]
        : [];

      if (!sheet) return json(400, { error: "Missing sheet." });
      if (!ids.length) return json(400, { error: "No students to remove." });

      const doc = await getState(col);
      const teams = { ...(doc.teams || {}) };
      const map = { ...(teams[sheet] || {}) };
      for (const id of ids) delete map[id];
      teams[sheet] = map;
      await col.updateOne({ _id: DOC_ID }, { $set: { teams } }, { upsert: true });
      return json(200, publicState(await getState(col)));
    }

    return json(404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    return json(500, { error: e.message || "Server error" });
  }
};
