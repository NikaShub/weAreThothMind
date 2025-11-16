// This is your new file: db.js
import pg from 'pg';

const { Pool } = pg;

// This pool uses the DATABASE_URL you set in Render
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Render connections
  }
});

// A helper function to query the database
export const query = (text, params) => pool.query(text, params);