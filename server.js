// server.js — Spark Survey Backend
// Uses MongoDB Node.js Driver (no mongoose) — connects to MongoDB Atlas
//
// Setup:
//   npm install express mongodb cors dotenv
//   node server.js

require("dotenv").config();
const express    = require("express");
const cors       = require("cors");
const path       = require("path");
const { MongoClient, ServerApiVersion } = require("mongodb");

const app  = express();

// ─── CORS ─────────────────────────────────────────────────────────────────
// Allow your Vercel frontend + localhost dev server.
// Set FRONTEND_URL in your backend .env / Render environment variables
// e.g. FRONTEND_URL=https://your-app.vercel.app
const allowedOrigins = [
  process.env.FRONTEND_URL,          // your Vercel URL
  "http://localhost:3000",           // local dev
  "http://localhost:5000",
].filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    // allow requests with no origin (mobile apps, curl, Postman)
    if (!origin) return cb(null, true);
    if (allowedOrigins.includes(origin)) return cb(null, true);
    console.warn(`CORS blocked: ${origin}`);
    cb(new Error(`CORS policy: origin ${origin} not allowed`));
  },
  credentials: true,
}));

app.use(express.json());

// ─── Serve React build at / and /result ───────────────────────────────────
// After you run: npm run build  (in spark-survey folder)
// copy the build/ folder next to server.js, then uncomment:
// app.use(express.static(path.join(__dirname, "build")));
// app.get(/^(?!\/api).*/, (_, res) =>
//   res.sendFile(path.join(__dirname, "build", "index.html"))
// );

// ─── MongoDB Atlas connection ──────────────────────────────────────────────
// Put your Atlas connection string in .env as MONGO_URI
// Format: mongodb+srv://<user>:<password>@<cluster>.mongodb.net/?retryWrites=true&w=majority
const MONGO_URI = process.env.MONGO_URI;
const DB_NAME   = process.env.DB_NAME || "spark_survey";

if (!MONGO_URI) {
  console.error("  MONGO_URI is not set in .env");
  process.exit(1);
}

let db;   // database handle — reused across requests

async function connectDB() {
  const client = new MongoClient(MONGO_URI, {
    serverApi: {
      version: ServerApiVersion.v1,
      strict: true,
      deprecationErrors: true,
    },
  });
  await client.connect();
  await client.db("admin").command({ ping: 1 }); // verify connection
  db = client.db(DB_NAME);
  console.log(`  Connected to MongoDB Atlas — database: "${DB_NAME}"`);
}

// Helpers — collection handles
const col         = () => db.collection("responses");
const contactsCol = () => db.collection("contacts");

// ─── POST /api/submit-section ──────────────────────────────────────────────
// Called once per section when the user completes it.
// Body: { username, section, sectionTitle, responses: [{questionId, questionText, answer}] }
//
// Stored document shape:
// {
//   username:     "Jane Doe",
//   section:      1,
//   sectionTitle: "About You",
//   responses: [
//     { questionId: 1, questionText: "How did you hear…", answer: "Social media" },
//     ...
//   ],
//   submittedAt: ISODate(...)
// }
app.post("/api/submit-section", async (req, res) => {
  try {
    const { username, section, sectionTitle, responses } = req.body;

    if (
  !username ||
  section === undefined ||
  section === null ||
  !sectionTitle ||
  !Array.isArray(responses)
) {
  return res.status(400).json({ error: "Missing required fields" });
}

    const doc = {
      username:     username.trim(),
      section,
      sectionTitle,
      responses,
      submittedAt:  new Date(),
    };

    const result = await col().insertOne(doc);
    console.log(` Section ${section} saved for "${username}" — id: ${result.insertedId}`);
    res.status(201).json({ success: true, id: result.insertedId });

  } catch (err) {
    console.error("submit-section error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── POST /api/submit-contact ──────────────────────────────────────────────
// Called from the Thank You screen — only if the user voluntarily provides
// their name and/or email so Spark can follow up with them.
// Both fields are optional; at least one must be present.
//
// Body: { alias, contactName?, contactEmail?, submittedAt }
//
// Stored document shape:
// {
//   alias:        "Goldfish42",        // survey alias (always present)
//   contactName:  "Maria Korhonen",    // optional
//   contactEmail: "maria@example.com", // optional
//   submittedAt:  ISODate(...)
// }
app.post("/api/submit-contact", async (req, res) => {
  try {
    const { alias, contactName, contactEmail } = req.body;

    const name  = (contactName  || "").trim();
    const email = (contactEmail || "").trim();

    // Require at least one of name or email
    if (!name && !email) {
      return res.status(400).json({ error: "Please provide at least a name or email address." });
    }

    // Basic email format check if an email was provided
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Invalid email address format." });
    }

    const doc = {
      alias:        (alias || "").trim() || "anonymous",
      ...(name  && { contactName:  name  }),
      ...(email && { contactEmail: email }),
      submittedAt: new Date(),
    };

    const result = await contactsCol().insertOne(doc);
    console.log(` Contact saved for alias "${doc.alias}" — id: ${result.insertedId}`);
    res.status(201).json({ success: true, id: result.insertedId });

  } catch (err) {
    console.error("submit-contact error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /api/contacts ─────────────────────────────────────────────────────
// Returns all contact opt-ins, sorted newest first.
// Returns: { total, contacts: [...] }
app.get("/api/contacts", async (req, res) => {
  try {
    const contacts = await contactsCol()
      .find({})
      .sort({ submittedAt: -1 })
      .toArray();
    res.json({ total: contacts.length, contacts });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /api/responses ────────────────────────────────────────────────────
// All documents, sorted by username + section.
// Returns: { total, docs: [...] }
app.get("/api/responses", async (req, res) => {
  try {
    const docs = await col()
      .find({})
      .sort({ username: 1, section: 1 })
      .toArray();
    res.json({ total: docs.length, docs });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /api/responses/:username ─────────────────────────────────────────
app.get("/api/responses/:username", async (req, res) => {
  try {
    const docs = await col()
      .find({ username: req.params.username })
      .sort({ section: 1 })
      .toArray();
    if (!docs.length) return res.status(404).json({ error: "User not found" });
    res.json({ username: req.params.username, sections: docs });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── GET /api/stats ────────────────────────────────────────────────────────
// Used by the /result dashboard — returns aggregated statistics.
app.get("/api/stats", async (req, res) => {
  try {
    const all  = await col().find({}).toArray();
    const users = [...new Set(all.map(d => d.username))];

    // Submissions per day (last 14 days)
    const dayMap = {};
    all.forEach(doc => {
      const day = new Date(doc.submittedAt).toISOString().slice(0, 10);
      dayMap[day] = (dayMap[day] || 0) + 1;
    });
    const submissionsPerDay = Object.entries(dayMap)
      .sort(([a],[b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, count]) => ({ date, count }));

    // Section completion counts — covers all 7 sections
    const sectionMap = { 1:0, 2:0, 3:0, 4:0, 5:0, 6:0, 7:0 };
    all.forEach(doc => { sectionMap[doc.section] = (sectionMap[doc.section] || 0) + 1; });
    const sectionCounts = Object.entries(sectionMap).map(([s, count]) => ({
      section: `Section ${s}`,
      count,
    }));

    // Answers for every question — for bar charts (top choices)
    const questionMap = {};
    all.forEach(doc => {
      doc.responses.forEach(r => {
        const key = `Q${r.questionId}`;
        if (!questionMap[key]) {
          questionMap[key] = { questionId: r.questionId, questionText: r.questionText, answers: {} };
        }
        const ans = Array.isArray(r.answer)
          ? r.answer.join(", ")
          : String(r.answer ?? "No answer");
        questionMap[key].answers[ans] = (questionMap[key].answers[ans] || 0) + 1;
      });
    });

    // Convert to array sorted by questionId, with answers as [{label, count}]
    const questions = Object.values(questionMap)
      .sort((a,b) => a.questionId - b.questionId)
      .map(q => ({
        ...q,
        answers: Object.entries(q.answers)
          .map(([label, count]) => ({ label, count }))
          .sort((a,b) => b.count - a.count),
      }));

    res.json({
      totalResponses: all.length,
      totalUsers:     users.length,
      sectionsData:   sectionCounts,
      submissionsPerDay,
      questions,
    });

  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Start ─────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
connectDB()
  .then(() => {
    // Keep-alive ping every 4 minutes — prevents Atlas free tier from sleeping
    setInterval(async () => {
      try {
        await db.command({ ping: 1 });
        console.log("🏓 Atlas keep-alive ping OK");
      } catch (e) {
        console.warn("Keep-alive ping failed:", e.message);
      }
    }, 4 * 60 * 1000);

    app.listen(PORT, () =>
      console.log(`🚀 Server on http://localhost:${PORT}`)
    );
  })
  .catch(err => {
    console.error("Failed to connect to MongoDB:", err);
    process.exit(1);
  });
