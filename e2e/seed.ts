// Fills a new database with a small made-up library. Run by app.mjs: tsx seed.ts <database file>
import { Store } from "../server/src/store.js";
import { CHAPTERS, chapterId, genresOf, SOURCES, sourceOf, titleOf } from "./engine.mjs";

const store = new Store(process.argv[2]);
/** 1000 to 1007 are behind, 1008 to 1011 are caught up, 1012 to 1023 haven't been started. */
for (let id = 1000; id < 1024; id++) {
  const title = titleOf(id);
  store.addToLibrary({ mangaId: id, sourceId: String(sourceOf(id)), sourceName: SOURCES[sourceOf(id) - 1], title });
  store.setChapterNumbers(id, Array.from({ length: CHAPTERS }, (_, i) => i + 1));
  store.setGenres(id, genresOf(id));
  store.recordSeriesMeta(id, title, SOURCES[sourceOf(id) - 1], false);
  if (id >= 1012) continue;
  const at = id >= 1008 ? CHAPTERS : 10;
  const read = Array.from({ length: at }, (_, i) => i + 1);
  store.setChaptersRead(id, read.map((n) => chapterId(id, n)), true);
  store.recordReadNumbers(id, read, true);
  store.saveProgress(id, { chapterId: chapterId(id, at), chapterNumber: at, chapterName: `Chapter ${at}`, pageIndex: 7, pageOffset: 0.5, finished: true });
  // A moment apart, so "Recently updated" has an order to show.
  if (id < 1008) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  if (id < 1008) store.addUpdate({ mangaId: id, title, sourceName: SOURCES[sourceOf(id) - 1], adult: false, latestNumber: CHAPTERS, newCount: 1, caughtUp: true });
}
