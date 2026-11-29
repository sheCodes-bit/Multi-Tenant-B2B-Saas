const fs = require('fs');
const path = require('path');
const pool = require('./pool');

/**
 * Initializes the PostgreSQL schema from sql/schema.sql.
 */
async function initDatabase() {
  const schemaPath = path.join(__dirname, '..', '..', 'sql', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(sql);
  console.log('[db:init] Schema initialized successfully.');
}

if (require.main === module) {
  initDatabase()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[db:init] Failed:', err);
      process.exit(1);
    });
}

module.exports = { initDatabase };
