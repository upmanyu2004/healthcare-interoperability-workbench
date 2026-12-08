// Vercel detects this root entrypoint as an Express application. Keep the
// Express import and app construction here, then mount the shared workbench
// routes used by the local dashboard server.
const express = require("express");
const app = express();
app.use(require("./dashboard-server").app);

module.exports = app;
