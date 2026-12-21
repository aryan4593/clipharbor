import "dotenv/config";
import { spawnSync } from "node:child_process";

if (!process.env.TERABOX_CLI) {
  console.error("Set TERABOX_CLI in server/.env first.");
  process.exitCode = 1;
} else {
  const result = spawnSync(process.env.TERABOX_CLI, ["login", "--no-check-update"], { stdio: "inherit" });
  if (result.error) console.error("Could not launch the TeraBox CLI. Check TERABOX_CLI in server/.env.");
  process.exitCode = result.status ?? 1;
}
