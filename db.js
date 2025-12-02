import pg from 'pg';
import dotenv from 'dotenv';

// Load env vars (if a file exists)
dotenv.config(); 

const { Pool } = pg;

// --- DEBUGGING BLOCK ---
console.log("------------------------------------------------");
console.log("🔍 DATABASE DEBUGGER");
console.log("1. Environment Variable Status:", process.env.DATABASE_URL ? "✅ FOUND" : "❌ MISSING (Undefined)");
if (process.env.DATABASE_URL) {
    console.log("2. Value starts with:", process.env.DATABASE_URL.substring(0, 15) + "...");
    // If it says 'postgres://loc...', that's the problem!
}
console.log("------------------------------------------------");
// -----------------------

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost') 
       ? false 
       : { rejectUnauthorized: false } 
});

export const query = (text, params) => pool.query(text, params);