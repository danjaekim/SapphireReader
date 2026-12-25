import { buildApp } from "./app.js";
import { runBackup } from "./backup.js";
import { loadConfig } from "./config.js";
import { applyPendingRestore, confirmRestore, undoRestore } from "./restore.js";
import { Store } from "./store.js";

const config = loadConfig();

async function start() {
  const store = new Store(`${config.dataDir}/sapphire.db`);
  try {
    // Exiting is enough: Docker's restart policy (through launch.mjs) starts it again, and the restore is put in
    // place before the database is opened. Closing first writes everything out.
    const restart = () => {
      store.close();
      process.exit(0);
    };
    const app = await buildApp(config, { store, restart });
    await app.listen({ port: config.port, host: config.host });
    return { app, store };
  } catch (err) {
    store.close();
    throw err;
  }
}

let restored = applyPendingRestore(config.dataDir);
const { app, store } = await start().catch((err: unknown) => {
  if (!restored) throw err;
  restored = false;
  // The restored database is the likely culprit: go back to the one that worked. (Done here rather than left to
  // the launcher, which would take it for a broken update.)
  console.error("Sapphire didn't start with the restored backup; putting the previous library back.", err);
  undoRestore(config.dataDir, "Sapphire couldn't start with that backup, so your library was put back as it was.");
  return start();
});
if (restored) confirmRestore(config.dataDir);

// Look for new chapters in the background and push alerts. First run a couple of minutes
// after start so the engine has time to boot.
if (config.ntfyUrl && config.checkIntervalHours > 0) {
  const run = () => app.runCheck().catch((err: unknown) => app.log.warn(err, "library check failed"));
  setTimeout(run, 2 * 60_000);
  setInterval(run, config.checkIntervalHours * 3_600_000);
}

// A daily copy of the database in data/backups (and BACKUP_DIR_2, if set), newest seven kept.
const backup = () => void runBackup(store, config, (err, what) => app.log.warn(err, what));
setTimeout(backup, 30_000);
setInterval(backup, 24 * 3_600_000);
