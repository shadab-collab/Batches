const express = require("express");
const router = express.Router();

const { Attendance } = require("../models/Attendance");
const { AttendanceConfig } = require("../models/AttendanceConfig");
const { isMongoReady } = require("../config/db");

function requireMongo(req, res, next) {
  if (!isMongoReady()) {
    return res.status(503).send("MongoDB is not connected");
  }
  next();
}
router.use(requireMongo);

// पुराने records में status ही नहीं है — वो Present माने जाते हैं, इसलिए
// "present" का मतलब हर जगह: status "leave" नहीं है।
const NOT_LEAVE = { $ne: "leave" };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/* =====================================================
   MARK PRESENT
   POST /api/attendance/mark
   body: { studentId, batchId, date }
   {studentId, date} पर unique index है, इसलिए दुबारा Mark करने पर भी
   कुछ नहीं बदलता — Count कभी दो बार नहीं बढ़ता।
===================================================== */
router.post("/mark", async (req, res) => {
  const { studentId, batchId, date } = req.body;
  if (!studentId || !date) {
    return res.status(400).json({ success: false, message: "studentId और date ज़रूरी हैं" });
  }
  try {
    // पहले अवकाश लगा हो तो वो Present में बदल जाता है; पहले से Present हो तो कुछ नहीं बदलता
    await Attendance.findOneAndUpdate(
      { studentId, date },
      { $set: { status: "present" }, $setOnInsert: { batchId: batchId || "" } },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Mark नहीं हो सका" });
  }
});

/* =====================================================
   LEAVE / अवकाश — बच्चे ने बोलकर छुट्टी ली: उस दिन Absent नहीं गिना जाता
   POST /api/attendance/leave
   body: { studentId, batchId, date }
   (पहले Present लगा हो तो वो अवकाश में बदल जाता है; हटाने के लिए /unmark)
===================================================== */
router.post("/leave", async (req, res) => {
  const { studentId, batchId, date } = req.body;
  if (!studentId || !date) {
    return res.status(400).json({ success: false, message: "studentId और date ज़रूरी हैं" });
  }
  try {
    await Attendance.findOneAndUpdate(
      { studentId, date },
      { $set: { status: "leave" }, $setOnInsert: { batchId: batchId || "" } },
      { upsert: true }
    );
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "अवकाश नहीं लग सका" });
  }
});

/* =====================================================
   कई दिन का अवकाश एक साथ (बच्चे ने 7-8 दिन की छुट्टी ली हो)
   POST /api/attendance/leave-range
   body: { studentId, batchId, dates: ["YYYY-MM-DD", ...], action: "add" | "remove" }
   - dates की सूची (Batch की छुट्टी वाले दिन हटाकर) फ्रंटएंड बनाकर भेजता है
   - add: जिन दिनों कुछ दर्ज नहीं, उन पर अवकाश लगता है। जो दिन पहले से
     उपस्थित (Present) हैं उन्हें बदला नहीं जाता — बच्चा आया था तो वही सही।
   - remove: सिर्फ अवकाश वाले दिन हटते हैं, उपस्थित वाले दिन छुए नहीं जाते।
===================================================== */
router.post("/leave-range", async (req, res) => {
  const { studentId, batchId, dates, action } = req.body;
  const validDate = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!studentId || !Array.isArray(dates) || !dates.length || !dates.every(validDate)) {
    return res.status(400).json({ success: false, message: "studentId और सही तारीखें ज़रूरी हैं" });
  }
  if (dates.length > 100) {
    return res.status(400).json({ success: false, message: "एक बार में अधिकतम 100 दिन" });
  }
  try {
    const uniqueDates = [...new Set(dates)];
    if (action === "remove") {
      const result = await Attendance.deleteMany({ studentId, date: { $in: uniqueDates }, status: "leave" });
      return res.json({ success: true, removed: result.deletedCount || 0 });
    }

    const existing = await Attendance.find({ studentId, date: { $in: uniqueDates } }).lean();
    const existingMap = new Map(existing.map(r => [r.date, r.status === "leave" ? "leave" : "present"]));
    const toAdd = uniqueDates.filter(d => !existingMap.has(d));
    const alreadyLeave = uniqueDates.filter(d => existingMap.get(d) === "leave").length;
    const skippedPresent = uniqueDates.filter(d => existingMap.get(d) === "present").length;

    if (toAdd.length) {
      await Attendance.bulkWrite(
        toAdd.map(date => ({
          updateOne: {
            filter: { studentId, date },
            update: { $setOnInsert: { batchId: batchId || "", status: "leave" } },
            upsert: true
          }
        })),
        { ordered: false }
      );
    }
    res.json({ success: true, added: toAdd.length, alreadyLeave, skippedPresent });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "अवकाश नहीं लग सका" });
  }
});

/* =====================================================
   UNMARK (गलती से लग गई Attendance हटाना)
   POST /api/attendance/unmark
   body: { studentId, date }
===================================================== */
router.post("/unmark", async (req, res) => {
  const { studentId, date } = req.body;
  if (!studentId || !date) {
    return res.status(400).json({ success: false, message: "studentId और date ज़रूरी हैं" });
  }
  try {
    await Attendance.deleteOne({ studentId, date });
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "हटाया नहीं जा सका" });
  }
});

/* =====================================================
   TODAY की सभी Attendance (Attendance पेज खोलते वक़्त — किसको आज
   पहले ही Present मार्क किया जा चुका है, वो दिखाने के लिए)
   GET /api/attendance/on/:date
===================================================== */
router.get("/on/:date", async (req, res) => {
  try {
    const rows = await Attendance.find({ date: req.params.date }).lean();
    res.json({
      success: true,
      studentIds: rows.filter(r => r.status !== "leave").map(r => r.studentId),
      leaveIds: rows.filter(r => r.status === "leave").map(r => r.studentId)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Load नहीं हो सका" });
  }
});

/* =====================================================
   इस महीने हर student की Present-count (Attendance पेज के counter
   badge के लिए — एक ही बार में सबका count)
   GET /api/attendance/month-counts/:yearMonth   (yearMonth जैसे "2026-10")
===================================================== */
router.get("/month-counts/:yearMonth", async (req, res) => {
  try {
    const { yearMonth } = req.params;
    const rows = await Attendance.find({ date: { $regex: `^${ yearMonth }` }, status: NOT_LEAVE }).lean();
    const counts = {};
    rows.forEach(r => {
      counts[r.studentId] = (counts[r.studentId] || 0) + 1;
    });
    res.json({ success: true, counts });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Load नहीं हो सका" });
  }
});

/* =====================================================
   एक student का पूरा Attendance history-सार (Away / Inactive बच्चों की
   profile में पुराना record दिखाने के लिए): कुल उपस्थित दिन, पहली और
   आख़िरी उपस्थिति की तारीख, और आख़िरी बार वो किस Batch में Present लगा था।
   GET /api/attendance/student/:studentId/info
   (यह route नीचे वाली :yearMonth वाली route से पहले ही रहना चाहिए)
===================================================== */
router.get("/student/:studentId/info", async (req, res) => {
  try {
    const { studentId } = req.params;
    const [first, last, total] = await Promise.all([
      Attendance.findOne({ studentId, status: NOT_LEAVE }).sort({ date: 1 }).lean(),
      Attendance.findOne({ studentId, status: NOT_LEAVE }).sort({ date: -1 }).lean(),
      Attendance.countDocuments({ studentId, status: NOT_LEAVE })
    ]);
    res.json({
      success: true,
      total,
      firstDate: first ? first.date : null,
      lastDate: last ? last.date : null,
      lastBatchId: last ? (last.batchId || "") : ""
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Load नहीं हो सका" });
  }
});

/* =====================================================
   एक student की एक महीने की पूरी तारीख-दर-तारीख List (Profile वाले
   Summary और आगे Monthly Calendar के लिए)
   GET /api/attendance/student/:studentId/:yearMonth
===================================================== */
router.get("/student/:studentId/:yearMonth", async (req, res) => {
  try {
    const { studentId, yearMonth } = req.params;
    const rows = await Attendance.find({ studentId, date: { $regex: `^${ yearMonth }` } }).lean();
    res.json({
      success: true,
      dates: rows.filter(r => r.status !== "leave").map(r => r.date).sort(),
      leaveDates: rows.filter(r => r.status === "leave").map(r => r.date).sort()
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Load नहीं हो सका" });
  }
});

/* =====================================================
   किसी Batch के सभी बच्चों को एक साथ Present (फिर जो नहीं आए उन्हें
   अलग से हटाया जाता है) — पहले से Present वालों पर कुछ असर नहीं
   POST /api/attendance/mark-many
   body: { date, items: [{ studentId, batchId }] }
===================================================== */
router.post("/mark-many", async (req, res) => {
  const { date, items } = req.body;
  if (!date || !Array.isArray(items)) {
    return res.status(400).json({ success: false, message: "date और items ज़रूरी हैं" });
  }
  try {
    const ops = items
      .filter(item => item && item.studentId)
      .map(item => ({
        updateOne: {
          filter: { studentId: item.studentId, date },
          update: { $setOnInsert: { batchId: item.batchId || "", status: "present" } },
          upsert: true
        }
      }));
    if (ops.length) {
      await Attendance.bulkWrite(ops, { ordered: false });
    }
    res.json({ success: true, count: ops.length });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Mark नहीं हो सका" });
  }
});

/* =====================================================
   ATTENDANCE SHEET — काग़ज़ की Sheet की फोटो से Attendance
   ---------------------------------------------------
   GET  /api/attendance/sheet-scan/status   → Gemini key लगी है या नहीं
   POST /api/attendance/sheet-scan          → फोटो पढ़कर हर बच्चे का P / A / L लौटाता है
   POST /api/attendance/sheet-apply         → जाँचे हुए नतीजे Save करता है

   Render के Environment में चाहिए:
     GEMINI_API_KEY  (Google AI Studio से मुफ़्त key)
     GEMINI_MODEL    (वैकल्पिक — ना दें तो नीचे वाला default चलेगा)
   पढ़ने का काम सिर्फ़ "सुझाव" है — Save से पहले स्क्रीन पर आप जाँचकर
   ठीक करते हैं, इसलिए सीधे कुछ भी अपने-आप Save नहीं होता।
===================================================== */
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash";
const SCAN_MARKS = ["P", "A", "L", "B", "?"];

router.get("/sheet-scan/status", (req, res) => {
  res.json({ success: true, configured: !!process.env.GEMINI_API_KEY, model: GEMINI_MODEL });
});

function buildSheetPrompt({ date, monthLabel, batchName, students }) {
  const day = Number(date.slice(8, 10));
  const list = students.map(s => `${ s.n }. ${ s.name }`).join("\n");
  return [
    "You are reading photographs of a printed school/coaching attendance sheet that a teacher filled in by hand.",
    `Batch: ${ batchName || "-" }. Sheet month: ${ monthLabel }. The photos are the pages of ONE sheet, in order.`,
    "Each page is a table: first column = serial number, second = student name, then one column per day of the month, headed by the day number (1 to 31) with a small weekday letter below it. Shaded columns are holidays.",
    `Read ONLY the column headed ${ day } (day ${ day } of the month) and nothing else.`,
    "In that column each student's cell contains a handwritten letter: P = present, A = absent, L = leave (informed absence).",
    "A tick mark means P and a cross means A. Report each cell as exactly one of: P, A, L, B (cell is blank / nothing written), ? (something is written but you cannot read it with confidence).",
    "Never guess: if unsure, use ?.",
    "Expected students (serial. name), exactly as printed on the sheet:",
    list,
    "For every expected serial number return one row with the serial number n, the name you actually see printed in that row (nameOnSheet), and the mark.",
    `Set columnFound=false if you cannot find the column for day ${ day }. Set monthMatches=false if the month printed on the sheet is not ${ monthLabel }.`
  ].join("\n");
}

router.post("/sheet-scan", async (req, res) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(503).json({ success: false, code: "NO_KEY", message: "Gemini key सेट नहीं है (Render में GEMINI_API_KEY डालें)।" });
  }
  const { date, monthLabel, batchName, students, images } = req.body || {};
  const okDate = typeof date === "string" && ISO_DATE.test(date);
  const okStudents = Array.isArray(students) && students.length > 0 && students.length <= 80 &&
    students.every(s => s && Number.isInteger(s.n) && typeof s.name === "string");
  const okImages = Array.isArray(images) && images.length > 0 && images.length <= 6 &&
    images.every(i => i && /^image\/(jpeg|png|webp)$/.test(i.mime) && typeof i.data === "string" && i.data.length > 100);
  if (!okDate || !okStudents || !okImages) {
    return res.status(400).json({ success: false, message: "तारीख, बच्चों की सूची और 1 से 6 फोटो ज़रूरी हैं।" });
  }

  const prompt = buildSheetPrompt({
    date,
    monthLabel: String(monthLabel || date.slice(0, 7)).slice(0, 40),
    batchName: String(batchName || "").slice(0, 80),
    students: students.map(s => ({ n: s.n, name: s.name.slice(0, 80) }))
  });

  const body = {
    contents: [{
      role: "user",
      parts: [
        { text: prompt },
        ...images.map(i => ({ inline_data: { mime_type: i.mime, data: i.data } }))
      ]
    }],
    generationConfig: {
      temperature: 0,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          columnFound: { type: "BOOLEAN" },
          monthMatches: { type: "BOOLEAN" },
          rows: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                n: { type: "INTEGER" },
                nameOnSheet: { type: "STRING" },
                mark: { type: "STRING", enum: SCAN_MARKS }
              },
              required: ["n", "mark"]
            }
          }
        },
        required: ["columnFound", "rows"]
      }
    }
  };

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${ encodeURIComponent(GEMINI_MODEL) }:generateContent`;
    const apiRes = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(110000)
    });
    if (!apiRes.ok) {
      const detail = await apiRes.text().catch(() => "");
      console.error("Gemini error", apiRes.status, detail.slice(0, 400));
      let message = `Gemini से जवाब नहीं मिला (कोड ${ apiRes.status })।`;
      if (apiRes.status === 429) {
        message = "Gemini की मुफ़्त सीमा अभी पूरी हो गई है — थोड़ी देर बाद कोशिश करें।";
      } else if (apiRes.status === 400 || apiRes.status === 403) {
        message = "Gemini ने request नहीं मानी — GEMINI_API_KEY और GEMINI_MODEL जाँचें।";
      } else if (apiRes.status === 404) {
        message = "यह Gemini model नहीं मिला — Render में GEMINI_MODEL बदलकर नया model नाम डालें।";
      }
      return res.status(502).json({ success: false, message });
    }
    const data = await apiRes.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.map(p => p.text || "").join("").replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(text);
    const rows = (Array.isArray(parsed.rows) ? parsed.rows : [])
      .filter(r => r && Number.isInteger(r.n))
      .map(r => ({
        n: r.n,
        nameOnSheet: typeof r.nameOnSheet === "string" ? r.nameOnSheet : "",
        mark: SCAN_MARKS.includes(r.mark) ? r.mark : "?"
      }));
    res.json({
      success: true,
      columnFound: parsed.columnFound !== false,
      monthMatches: parsed.monthMatches !== false,
      rows,
      model: GEMINI_MODEL
    });
  } catch (error) {
    console.error(error);
    const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
    res.status(500).json({ success: false, message: timedOut ? "Gemini ने बहुत देर लगाई — दोबारा कोशिश करें।" : "फोटो पढ़ी नहीं जा सकी — साफ़ फोटो के साथ दोबारा कोशिश करें।" });
  }
});

/* जाँचे हुए नतीजे Save: present / leave = दर्ज, absent = उस दिन की row हटाना
   (Absent की अलग row नहीं बनती — पूरे app में बिना row का दिन = Absent) */
router.post("/sheet-apply", async (req, res) => {
  const { date, batchId, items } = req.body || {};
  const okItems = Array.isArray(items) && items.length > 0 && items.length <= 300 &&
    items.every(i => i && typeof i.studentId === "string" && i.studentId && ["present", "leave", "absent"].includes(i.status));
  if (typeof date !== "string" || !ISO_DATE.test(date) || !okItems) {
    return res.status(400).json({ success: false, message: "date और items सही नहीं हैं" });
  }
  try {
    const ops = items.map(item => {
      if (item.status === "absent") {
        return { deleteOne: { filter: { studentId: item.studentId, date } } };
      }
      return {
        updateOne: {
          filter: { studentId: item.studentId, date },
          update: { $set: { status: item.status }, $setOnInsert: { batchId: batchId || "" } },
          upsert: true
        }
      };
    });
    await Attendance.bulkWrite(ops, { ordered: false });
    res.json({
      success: true,
      present: items.filter(i => i.status === "present").length,
      leave: items.filter(i => i.status === "leave").length,
      absent: items.filter(i => i.status === "absent").length
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Save नहीं हो सका" });
  }
});

/* =====================================================
   छुट्टियों की सेटिंग
   GET  /api/attendance/config
   POST /api/attendance/config/weekly-holiday   { batchId, day | null }
   POST /api/attendance/config/festival         { date, label, batchIds }  (batchIds खाली = सभी Batch)
   POST /api/attendance/config/festival/remove  { date }
===================================================== */

router.get("/config", async (req, res) => {
  try {
    const cfg = await AttendanceConfig.findOne({ key: "main" }).lean();
    res.json({
      success: true,
      weekly: (cfg && cfg.weekly) || [],
      holidays: (cfg && cfg.holidays) || []
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Load नहीं हो सका" });
  }
});

router.post("/config/weekly-holiday", async (req, res) => {
  const { batchId } = req.body;
  const rawDay = req.body.day;
  if (!batchId) {
    return res.status(400).json({ success: false, message: "batchId ज़रूरी है" });
  }
  const day = (rawDay === null || rawDay === undefined || rawDay === "") ? null : Number(rawDay);
  if (day !== null && !(Number.isInteger(day) && day >= 0 && day <= 6)) {
    return res.status(400).json({ success: false, message: "day 0 से 6 के बीच होना चाहिए" });
  }
  try {
    await AttendanceConfig.updateOne({ key: "main" }, { $pull: { weekly: { batchId } } }, { upsert: true });
    if (day !== null) {
      await AttendanceConfig.updateOne({ key: "main" }, { $push: { weekly: { batchId, day } } });
    }
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Save नहीं हो सका" });
  }
});

router.post("/config/festival", async (req, res) => {
  const { date } = req.body;
  const label = String(req.body.label || "").trim().slice(0, 60);
  // batchIds खाली = सभी Batch; वरना सिर्फ वही Batch जिनकी list आई है
  const batchIds = Array.isArray(req.body.batchIds)
    ? Array.from(new Set(req.body.batchIds.map(id => String(id)).filter(Boolean))).sort()
    : [];
  if (!ISO_DATE.test(String(date || ""))) {
    return res.status(400).json({ success: false, message: "सही तारीख चुनें" });
  }
  try {
    // एक तारीख की एक ही entry रहती है — दुबारा जोड़ने पर वो नई सेटिंग से बदल जाती है
    await AttendanceConfig.updateOne({ key: "main" }, { $pull: { holidays: { date } } }, { upsert: true });
    await AttendanceConfig.updateOne({ key: "main" }, { $push: { holidays: { date, label, batchIds } } });
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "Save नहीं हो सका" });
  }
});

router.post("/config/festival/remove", async (req, res) => {
  const { date } = req.body;
  if (!date) {
    return res.status(400).json({ success: false, message: "date ज़रूरी है" });
  }
  try {
    await AttendanceConfig.updateOne({ key: "main" }, { $pull: { holidays: { date } } });
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: "हटाया नहीं जा सका" });
  }
});

module.exports = router;
