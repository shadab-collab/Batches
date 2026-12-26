const express = require("express");
const path = require("path");
const { connectMongo } = require("./config/db");
const batchesRouter = require("./routes/batches");
const feesRouter = require("./routes/fees");
const receiptsRouter = require("./routes/receipts");
const dashboardRouter = require("./routes/dashboard");
const assessmentRouter = require("./routes/assessment");
const backupRouter = require("./routes/backup");
const attendanceRouter = require("./routes/attendance");
const app = express();
const PORT = process.env.PORT || 3000;
// Attendance Sheet की फोटो (base64) बड़ी होती हैं — इसलिए सिर्फ इसी route को बड़ी limit,
// और यह line सामान्य (1mb) parser से पहले ही रहनी चाहिए।
app.use("/api/attendance/sheet-scan", express.json({ limit: "15mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));
/* =====================================================
   HOME
===================================================== */
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});
/* =====================================================
   API ROUTES
   (add new feature routers here as the project grows —
    e.g. routes/receipts.js)
===================================================== */
app.use("/api", batchesRouter);
app.use("/api/fees", feesRouter);
app.use("/api/receipts", receiptsRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/assessment", assessmentRouter);
app.use("/api/backup", backupRouter);
app.use("/api/attendance", attendanceRouter);
/* =====================================================
   START SERVER
===================================================== */
connectMongo().then(() => {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Batch Manager running on port ${ PORT }`);
  });
});