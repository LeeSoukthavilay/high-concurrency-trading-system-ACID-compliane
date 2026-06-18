import postgres from "postgres";

const sql = postgres({
  host: process.env.DB_HOST ?? "localhost",
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? "trading",
  username: process.env.DB_USER ?? "trader",
  password: process.env.DB_PASS ?? "trading123",
  max: 10, // connection pool size
});

export default sql;
