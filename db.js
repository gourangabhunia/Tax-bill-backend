
const mysql = require("mysql2/promise");
const fs = require("fs");
const path = require("path");

const caFile = process.env.DB_CA_PATH;

if (!caFile) {
  throw new Error("DB_CA_PATH environment variable is missing");
}

const caPath = path.resolve(__dirname, caFile);

if (!fs.existsSync(caPath)) {
  throw new Error(`TiDB CA certificate not found: ${caPath}`);
}

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "tanusri_gst",
  port: Number(process.env.DB_PORT || 4000),

  ssl: {
    ca: fs.readFileSync(caPath),
    rejectUnauthorized: true,
  },

  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  dateStrings: true,
});

module.exports = pool;
