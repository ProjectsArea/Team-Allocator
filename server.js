/**
 * Team Allocation API — persists shared state to MongoDB.
 *
 * Replace MONGODB_URI below (or set the MONGODB_URI env var) with your real Atlas URL.
 * Example: mongodb+srv://USER:PASSWORD@cluster.mongodb.net/team_allocator
 */
const path = require("path");
const express = require("express");
const { MongoClient } = require("mongodb");

// --- CONFIG (replace later; env MONGODB_URI wins if set) ---
const MONGODB_URI =
  process.env.MONGODB_URI ||
  "mongodb+srv://aarthi_db_user:MongoDB2025@team.blevasb.mongodb.net/";
const DB_NAME = process.env.MONGODB_DB || "team_allocator";
const DOC_ID = "shared";
const TEAMS = 10;
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(__dirname));

let col;

function defaultState() {
  return { _id: DOC_ID, size: 5, teams: {} };
}

async function getState() {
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

function bad(res, status, error) {
  return res.status(status).json({ error });
}

app.get("/api/state", async (_req, res) => {
  try {
    res.json(publicState(await getState()));
  } catch (e) {
    console.error(e);
    bad(res, 500, "Could not load state");
  }
});

app.post("/api/size", async (req, res) => {
  try {
    const size = parseInt(req.body && req.body.size, 10);
    if (!(size >= 1 && size <= 10)) return bad(res, 400, "Team size must be 1–10.");

    const doc = await getState();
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
      return bad(res, 409, `Cannot set size below ${largest}; a team already has that many students.`);
    }

    await col.updateOne({ _id: DOC_ID }, { $set: { size } }, { upsert: true });
    res.json(publicState(await getState()));
  } catch (e) {
    console.error(e);
    bad(res, 500, "Could not update size");
  }
});

app.post("/api/assign", async (req, res) => {
  try {
    const sheet = String((req.body && req.body.sheet) || "").trim();
    const team = parseInt(req.body && req.body.team, 10);
    const ids = Array.isArray(req.body && req.body.ids)
      ? [...new Set(req.body.ids.map(String).filter(Boolean))]
      : [];

    if (!sheet) return bad(res, 400, "Missing sheet.");
    if (!(team >= 1 && team <= TEAMS)) return bad(res, 400, "Invalid team.");
    if (!ids.length) return bad(res, 400, "No students selected.");

    const doc = await getState();
    const size = doc.size || 5;
    const teams = { ...(doc.teams || {}) };
    const map = { ...(teams[sheet] || {}) };

    for (const id of ids) {
      if (map[id]) return bad(res, 409, "One or more students are already assigned. Refresh and try again.");
    }

    let count = 0;
    for (const id of Object.keys(map)) {
      if (Number(map[id]) === team) count++;
    }
    if (count + ids.length > size) {
      return bad(res, 409, `Team ${team} does not have enough free spots.`);
    }

    for (const id of ids) map[id] = team;
    teams[sheet] = map;
    await col.updateOne({ _id: DOC_ID }, { $set: { teams } }, { upsert: true });
    res.json(publicState(await getState()));
  } catch (e) {
    console.error(e);
    bad(res, 500, "Could not assign");
  }
});

app.post("/api/remove", async (req, res) => {
  try {
    const sheet = String((req.body && req.body.sheet) || "").trim();
    const ids = Array.isArray(req.body && req.body.ids)
      ? [...new Set(req.body.ids.map(String).filter(Boolean))]
      : [];

    if (!sheet) return bad(res, 400, "Missing sheet.");
    if (!ids.length) return bad(res, 400, "No students to remove.");

    const doc = await getState();
    const teams = { ...(doc.teams || {}) };
    const map = { ...(teams[sheet] || {}) };
    for (const id of ids) delete map[id];
    teams[sheet] = map;
    await col.updateOne({ _id: DOC_ID }, { $set: { teams } }, { upsert: true });
    res.json(publicState(await getState()));
  } catch (e) {
    console.error(e);
    bad(res, 500, "Could not remove");
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

async function start() {
  if (!MONGODB_URI || MONGODB_URI.includes("db_password")) {
    console.warn(
      "\n⚠  Replace the MongoDB URL (MONGODB_URI) with your real Atlas password before using.\n"
    );
  }
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  col = client.db(DB_NAME).collection("allocation");
  await getState();
  app.listen(PORT, () => {
    console.log(`Team allocator running at http://localhost:${PORT}`);
  });
}

start().catch((e) => {
  console.error("Failed to start:", e.message);
  process.exit(1);
});
