/**
 * Team Allocation API — persists shared state to MongoDB.
 *
 * Set MONGODB_URI in the environment (local .env / Netlify env vars). Never commit the URI.
 */
require("dotenv").config();
const path = require("path");
const express = require("express");
const { MongoClient } = require("mongodb");

const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.MONGODB_DB || "team_allocator";
const DOC_ID = "shared";
const TEAMS = 10;
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(__dirname));

let col;

function defaultState() {
  return { _id: DOC_ID, size: 5, teams: {}, projects: {} };
}

async function getState() {
  const doc = await col.findOne({ _id: DOC_ID });
  if (!doc) {
    const fresh = defaultState();
    await col.insertOne(fresh);
    return fresh;
  }
  if (!doc.projects) doc.projects = {};
  return doc;
}

function publicState(doc) {
  return {
    size: doc.size,
    teams: doc.teams || {},
    projects: doc.projects || {},
  };
}

function bad(res, status, error) {
  return res.status(status).json({ error });
}

function teamKey(team) {
  return String(team);
}

function countOnTeam(map, team) {
  let n = 0;
  for (const id of Object.keys(map)) {
    if (Number(map[id]) === team) n++;
  }
  return n;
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
    const project = String((req.body && req.body.project) || "").trim();
    const ids = Array.isArray(req.body && req.body.ids)
      ? [...new Set(req.body.ids.map(String).filter(Boolean))]
      : [];

    if (!sheet) return bad(res, 400, "Missing sheet.");
    if (!(team >= 1 && team <= TEAMS)) return bad(res, 400, "Invalid team.");
    if (!ids.length) return bad(res, 400, "No students selected.");
    if (!project) return bad(res, 400, "Project title is required.");

    const doc = await getState();
    const size = doc.size || 5;
    const teams = { ...(doc.teams || {}) };
    const projects = { ...(doc.projects || {}) };
    const map = { ...(teams[sheet] || {}) };
    const sheetProjects = { ...(projects[sheet] || {}) };

    for (const id of ids) {
      if (map[id]) return bad(res, 409, "One or more students are already assigned. Refresh and try again.");
    }

    if (countOnTeam(map, team) + ids.length > size) {
      return bad(res, 409, `Team ${team} does not have enough free spots.`);
    }

    for (const id of ids) map[id] = team;
    teams[sheet] = map;
    sheetProjects[teamKey(team)] = project;
    projects[sheet] = sheetProjects;

    await col.updateOne(
      { _id: DOC_ID },
      { $set: { teams, projects } },
      { upsert: true }
    );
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
    const projects = { ...(doc.projects || {}) };
    const map = { ...(teams[sheet] || {}) };
    const sheetProjects = { ...(projects[sheet] || {}) };
    const touched = new Set();

    for (const id of ids) {
      const t = Number(map[id]);
      if (t) touched.add(t);
      delete map[id];
    }
    teams[sheet] = map;

    for (const t of touched) {
      if (countOnTeam(map, t) === 0) delete sheetProjects[teamKey(t)];
    }
    projects[sheet] = sheetProjects;

    await col.updateOne(
      { _id: DOC_ID },
      { $set: { teams, projects } },
      { upsert: true }
    );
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
  if (!MONGODB_URI) {
    console.error("\nMissing MONGODB_URI. Set it in the environment, then restart.\n");
    process.exit(1);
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
