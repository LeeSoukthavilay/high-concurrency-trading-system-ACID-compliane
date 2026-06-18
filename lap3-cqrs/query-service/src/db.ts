import postgres from "postgres";

const sql = postgres({
  host: process.env.DB_HOST ?? "localhost",
  port: Number(process.env.DB_PORT ?? 5433),
  database: "trading_read",
  username: "trader",
  password: "trading123",
  max: 10,
});

export default sql;
