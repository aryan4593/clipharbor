import { execFile } from "node:child_process";
import { lstat, readdir, rename } from "node:fs/promises";
import { join, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// Only use a local account for the specific share configured by its owner.
export function usesTeraBoxCli(url) {
  return Boolean(process.env.TERABOX_CLI && url === process.env.TERABOX_CLI_SHARE_URL);
}

export async function cliSignedIn() {
  try {
    const { stdout } = await run(process.env.TERABOX_CLI, ["whoami", "--json", "--no-check-update"],
      { windowsHide: true, timeout: 15000 });
    return JSON.parse(stdout).logged_in === true;
  } catch {
    throw Object.assign(new Error("Could not check TeraBox CLI sign-in. Check TERABOX_CLI in server/.env."), { status: 503 });
  }
}

export async function downloadTeraBoxFile({ url, fileId, staging, outputPath, sizeBytes }, execute = run) {
  if (!usesTeraBoxCli(url) || !/^\d+$/.test(fileId)) throw new Error("Invalid TeraBox selection.");
  try {
    await execute(process.env.TERABOX_CLI, [
      "share-download", url, staging + sep, "--fsid", fileId, "--no-check-update", "--json"
    ], { windowsHide: true, timeout: 60 * 60 * 1000 });
  } catch (error) {
    // The raw CLI output may contain private account or link details.
    if (/download failed:\s*HTTP 403\b/i.test(error.stderr)) {
      throw new Error("TeraBox refused the file transfer (HTTP 403). Try opening the share in TeraBox for PC.");
    }
    if (/wsarecv|connection reset|timed? ?out|unexpected EOF/i.test(error.stderr) || error.killed) {
      throw new Error("The connection to TeraBox was interrupted. Try downloading again.");
    }
    throw new Error("The TeraBox CLI could not download this video. Check the share in TeraBox.");
  }
  const entries = await readdir(staging, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isFile()) throw new Error("TeraBox did not return a single video file.");
  const source = join(staging, entries[0].name);
  const info = await lstat(source);
  if (!info.size || (sizeBytes && info.size !== sizeBytes)) throw new Error("The TeraBox download was incomplete.");
  await rename(source, outputPath);
}
