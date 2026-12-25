import { buildApp, VERSION } from "./app.js";
import { runBackup } from "./backup.js";
import { removeStaleCaches } from "./cachecleanup.js";
import { loadConfig } from "./config.js";
import { applyPendingRestore, confirmRestore, undoRestore } from "./restore.js";
import { scheduleChecks } from "./schedule.js";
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
    // Said whatever the log level, so the container's log shows each start.
    console.log(`Sapphire ${VERSION} is listening on port ${config.port} (log level ${config.logLevel}).`);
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

// Look for new chapters in the background (and push alerts, where ntfy is set up).
scheduleChecks(config.checkIntervalHours, () => void app.runCheck().catch((err: unknown) => app.log.warn(err, "library check failed")));

// A daily copy of the database in data/backups (and BACKUP_DIR_2, if set), newest seven kept.
const backup = () => void runBackup(store, config, (err, what) => app.log.warn(err, what));
setTimeout(backup, 30_000);
setInterval(backup, 24 * 3_600_000);

// Expired MangaBaka and MangaUpdates answers, so they don't pile up in the database.
const tidy = () => {
  try {
    removeStaleCaches(store);
  } catch (err) {
    app.log.warn(err, "couldn't remove old cached answers");
  }
};
tidy();
setInterval(tidy, 24 * 3_600_000);
