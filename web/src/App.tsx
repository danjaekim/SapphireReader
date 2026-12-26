import { ErrorBoundary } from "./ErrorBoundary";
import { Merges } from "./Merges";
import { useOffline } from "./connection";
import { OfflineHome, fillAdultFlags } from "./offline";
import { knownState, rememberState } from "./offlineLock";
import { Toaster, toast, toastError } from "./toast";
import { Loading } from "./Loading";
import { useEffect, useState, type ReactNode } from "react";
import { AdultIcon, BellIcon, DiscoverIcon, DownloadIcon, HistoryIcon, HomeIcon, LibraryIcon, LinkIcon, MoonIcon, SearchIcon, SettingsIcon, SourcesIcon, SunIcon, ThemeAutoIcon, UpdateIcon } from "./icons";
import { AdultButton, AdultDialog } from "./AdultLock";
import { BackupCard } from "./Backups";
import { adultState, lockAdult, type AdultState } from "./api";
import { CollectionPage } from "./CollectionPage";
import { Discover, forgetForYou } from "./Discover";
import { Downloads } from "./Downloads";
import { Home } from "./Home";
import { History } from "./History";
import { Liked } from "./Liked";
import { savedTheme, setTheme, type Theme } from "./theme";
import { StartupProblem } from "./StartupProblem";
import { EngineUpdateCard, UpdateCard, startUpdate, useUpdate } from "./update";
import { automation, favoriteTags, genreList, hiddenTags, setAutomation, setFavoriteTags, setHiddenTags, type Automation, type GenreScope } from "./api";
import { Library } from "./Library";
import { Reader } from "./Reader";
import { Search } from "./Search";
import { SeriesPage } from "./SeriesPage";
import { Sources } from "./Sources";
import { TrackerSettings } from "./Trackers";
import { Updates } from "./Updates";
import { CountBadge, useUpdatesCount } from "./updatesCount";
import { clearPagedCache } from "./usePaged";
import { resetHiddenCache } from "./shared";
import { navigate, pageHref, useRoute, type PageName } from "./route";

interface Status {
  server: { ok: boolean; version: string };
  engine: { reachable: boolean; version?: string; error?: string };
  alerts?: { enabled: boolean; everyHours: number };
}


const NAV: { page: PageName; label: string; icon: ReactNode; adultOnly?: boolean }[] = [
  { page: "home", label: "Home", icon: <HomeIcon /> },
  { page: "search", label: "Search", icon: <SearchIcon /> },
  { page: "library", label: "Library", icon: <LibraryIcon /> },
  { page: "discover", label: "Discover", icon: <DiscoverIcon /> },
  { page: "discover-18", label: "Discover (18+)", icon: <AdultIcon />, adultOnly: true },
  { page: "downloads", label: "Downloads", icon: <DownloadIcon /> },
  { page: "updates", label: "Updates", icon: <BellIcon /> },
  { page: "history", label: "History", icon: <HistoryIcon /> },
  { page: "liked", label: "Liked", icon: "♥" },
  { page: "merges", label: "Suggested merges", icon: <LinkIcon /> },
  { page: "sources", label: "Sources", icon: <SourcesIcon /> },
  { page: "status", label: "Settings", icon: <SettingsIcon /> },
];

const TITLES: Record<PageName, string> = {
  home: "Home",
  search: "Search",
  library: "Library",
  discover: "Discover",
  "discover-18": "Discover (18+)",
  downloads: "Downloads",
  updates: "Updates",
  history: "History",
  liked: "Liked",
  sources: "Sources",
  status: "Settings",
  merges: "Suggested merges",
};

/** Pages made of a grid use the full width; the rest are centered in a readable column. */
const WIDE: PageName[] = ["home", "search", "library", "discover", "discover-18", "liked"];

/** Under Settings in the menu: shows up when a newer version is out (or while one installs). */
function UpdatePrompt({ onClose }: { onClose: () => void }) {
  const u = useUpdate();
  const busy = u.phase === "starting" || u.phase === "updating";
  if (!busy && u.info?.available !== true) return null;
  return (
    <div className="updatePrompt">
      {busy ? (
        <a className="updateCta busy" href={pageHref("status")} onClick={onClose}>
          <span className="spin" aria-hidden="true" /> Updating…
        </a>
      ) : (
        <button
          type="button"
          className="updateCta"
          onClick={() => {
            onClose();
            navigate(pageHref("status"));
            if (u.info?.enabled) void startUpdate();
          }}
        >
          <UpdateIcon />
          <span className="updateText">
            <strong>Update available</strong>
            <small>{u.info?.enabled ? `Install ${u.info.latest ?? "the new version"}` : "See Settings"}</small>
          </span>
        </button>
      )}
    </div>
  );
}

function UpdateDot() {
  const u = useUpdate();
  return u.info?.available === true ? <span className="navBadge on" title="A newer version is available">New</span> : null;
}

function SideNav({
  current,
  adult,
  onAdult,
  open,
  onClose,
  updates,
}: {
  current: PageName | null;
  adult: AdultState;
  onAdult: () => void;
  /** On phones (and in the reader) the menu is a drawer that slides in. */
  open: boolean;
  onClose: () => void;
  updates: number;
}) {
  return (
    <>
      {open && <div className="drawerBackdrop" onClick={onClose} aria-hidden="true" />}
      <aside className={`sidenav ${open ? "open" : ""}`} aria-label="Menu">
        <a className="brand" href={pageHref("home")} onClick={onClose}>
          <img src="/icon.svg" alt="" width={32} height={32} />
          <h1>Sapphire</h1>
        </a>
        <nav aria-label="Main">
          {NAV.filter((n) => !n.adultOnly || adult.unlocked).map((n) => (
            <a key={n.page} className="navItem" href={pageHref(n.page)} onClick={onClose} aria-current={n.page === current ? "page" : undefined} title={n.label}>
              <span className="navIcon" aria-hidden="true">{n.icon}</span>
              <span className="navLabel">{n.label}</span>
              {n.page === "updates" && <CountBadge count={updates} className="navBadge on" />}
              {n.page === "status" && <UpdateDot />}
            </a>
          ))}
        </nav>
        <UpdatePrompt onClose={onClose} />
        <AdultButton state={adult} onOpen={onAdult} />
        <ThemeButton />
      </aside>
    </>
  );
}

/** Phones: a top bar with the menu button, the name of the page, and a search shortcut. */
function TopBar({ title, onMenu }: { title: string; onMenu: () => void }) {
  return (
    <header className="topbar">
      <button type="button" className="iconBtn" onClick={onMenu} aria-label="Open menu">
        <span className="burger" aria-hidden="true"><i /><i /><i /></span>
      </button>
      <a className="topbarBrand" href={pageHref("home")}>
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span>{title}</span>
      </a>
      <a className="iconBtn" href={pageHref("search")} aria-label="Search"><SearchIcon /></a>
    </header>
  );
}

const TABS: PageName[] = ["home", "search", "library", "discover", "updates"];

/** Phones: the main pages one tap away at the bottom; everything else stays in the ☰ menu. */
function TabBar({ current, updates }: { current: PageName | null; updates: number }) {
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map((p) => {
        const n = NAV.find((x) => x.page === p)!;
        return (
          <a key={p} href={pageHref(p)} className={current === p ? "active" : ""} aria-current={current === p ? "page" : undefined}>
            <span className="tabIcon" aria-hidden="true">{n.icon}</span>
            <span>{n.label}</span>
            {p === "updates" && <CountBadge count={updates} className="tabCount" />}
          </a>
        );
      })}
    </nav>
  );
}

const THEMES: { id: Theme; label: string; icon: ReactNode }[] = [
  { id: "system", label: "Auto", icon: <ThemeAutoIcon /> },
  { id: "dark", label: "Dark", icon: <MoonIcon /> },
  { id: "light", label: "Light", icon: <SunIcon /> },
];

/** In the menu: cycles Match device → Dark → Light. */
function ThemeButton() {
  const [theme, set] = useState<Theme>(savedTheme);
  const current = THEMES.find((t) => t.id === theme)!;
  return (
    <button
      type="button"
      className="navItem"
      onClick={() => {
        const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length].id;
        setTheme(next);
        set(next);
      }}
      title="Change the look"
    >
      <span className="navIcon" aria-hidden="true">{current.icon}</span>
      <span className="navLabel">Theme</span>
      <span className="navBadge">{current.label}</span>
    </button>
  );
}

function AppearanceCard() {
  const [theme, set] = useState<Theme>(savedTheme);
  return (
    <section className="card">
      <h3>Appearance</h3>
      <div className="chips" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} className={`chip ${theme === t.id ? "on" : ""}`} onClick={() => { setTheme(t.id); set(t.id); }}>
            {t.icon} {t.label}
          </button>
        ))}
      </div>
      <p className="muted small">Auto follows your device's light or dark setting. Saved on this device; the reader always stays dark.</p>
    </section>
  );
}

function AutomationCard() {
  const [a, setA] = useState<Automation | null>(null);
  useEffect(() => {
    automation().then(setA, () => {});
  }, []);
  if (!a) return null;
  const change = (patch: Partial<Automation>) => {
    setA({ ...a, ...patch });
    setAutomation(patch).then(setA, () => setA(a));
  };
  return (
    <section className="card">
      <h3>Automatic</h3>
      <label className="settingRow">
        <span>
          <strong>Download ahead</strong>
          <span className="muted small">For library series you're reading, keep the next chapters saved on the NAS.</span>
        </span>
        <select value={a.autoDownload} onChange={(e) => change({ autoDownload: Number(e.target.value) })}>
          <option value={0}>Off</option>
          {[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>Next {n}</option>)}
        </select>
      </label>
      <label className="settingRow">
        <span>
          <strong>Suggest moving to the source that's furthest ahead</strong>
          <span className="muted small">When you're caught up and another source has newer chapters of the same series, you get an alert and a "Move to…?" card in Updates. Nothing moves until you say so; your place and read chapters come along.</span>
        </span>
        <input type="checkbox" checked={a.autoSwitch} onChange={(e) => change({ autoSwitch: e.target.checked })} />
      </label>
      <label className="settingRow">
        <span>
          <strong>Delete downloads after reading</strong>
          <span className="muted small">Once you finish a chapter, its copy on the NAS is removed to save space. Chapters saved on this device aren't touched.</span>
        </span>
        <input type="checkbox" checked={a.autoDelete} onChange={(e) => change({ autoDelete: e.target.checked })} />
      </label>
    </section>
  );
}

/** A list of tags you edit in Settings: add from the genres your sources know, remove with ×. */
function TagListCard({
  title,
  blurb,
  scope,
  load,
  store,
  onSaved,
  verb,
  removeLabel,
  placeholder,
}: {
  title: string;
  blurb: string;
  scope?: GenreScope;
  load: () => Promise<{ tags: string[] }>;
  store: (tags: string[]) => Promise<{ tags: string[] }>;
  onSaved?: () => void;
  verb: string;
  removeLabel: string;
  placeholder: string;
}) {
  const [tags, setTags] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const listId = `tagOptions-${title.replace(/\W+/g, "")}`;
  useEffect(() => {
    load().then((r) => setTags(r.tags), () => setTags([]));
    genreList(scope).then((r) => setKnown(r.genres.map((g) => g.name)), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  if (!tags) return null;
  const save = (next: string[]) => {
    const before = tags;
    setTags(next);
    setError(null);
    store(next).then(
      (r) => {
        setTags(r.tags);
        onSaved?.();
      },
      () => {
        setTags(before);
        setError("Couldn't save. Try again.");
      },
    );
  };
  const add = () => {
    const t = draft.trim();
    if (!t) return;
    setDraft("");
    if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) save([...tags, t]);
  };
  const lower = new Set(tags.map((t) => t.toLowerCase()));
  return (
    <section className="card">
      <h3>{title}</h3>
      <p className="muted small">{blurb}</p>
      {tags.length > 0 && (
        <ul className="chips hiddenTags">
          {tags.map((t) => (
            <li key={t} className="chip on">
              {t}
              <button type="button" className="chipX" aria-label={`${removeLabel} ${t}`} title={removeLabel} onClick={() => save(tags.filter((x) => x !== t))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <form className="hiddenTagForm" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input list={listId} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
        <datalist id={listId}>
          {known.filter((k) => !lower.has(k.toLowerCase())).map((k) => <option key={k} value={k} />)}
        </datalist>
        <button type="submit" className="button small" disabled={!draft.trim()}>{verb}</button>
      </form>
      {error && <p className="bad small">{error}</p>}
    </section>
  );
}

/** Tags you never want to see: series with any of them are left out of search, Discover and Similar. */
function HiddenTagsCard() {
  return (
    <TagListCard
      title="Hidden tags"
      blurb="Series with any of these tags are left out of search, Discover and Similar, whether 18+ mode is on or off. Your library isn't affected."
      load={hiddenTags}
      store={setHiddenTags}
      onSaved={resetHiddenCache}
      verb="Hide"
      removeLabel="Stop hiding"
      placeholder="Add a tag, e.g. Boys' Love"
    />
  );
}

/** Tags you love: they count strongly toward For you. The 18+ page keeps its own list. */
function FavoriteTagsCard({ adult }: { adult: boolean }) {
  return (
    <TagListCard
      title={adult ? "Favorite tags (18+)" : "Favorite tags"}
      blurb={
        adult
          ? "These count strongly toward For you on Discover (18+), even before you've liked anything there. Kept apart from your regular favorites."
          : "These count strongly toward For you on Discover, as much as a few series you like. You can also star tags on any series page."
      }
      scope={adult ? "adult" : "safe"}
      load={() => favoriteTags(adult)}
      store={(t) => setFavoriteTags(t, adult)}
      onSaved={forgetForYou}
      verb="Add"
      removeLabel="Remove favorite"
      placeholder="Add a tag, e.g. Murim"
    />
  );
}

function StatusCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  async function sendTest() {
    setTestResult("Sending…");
    const res = await fetch("/api/notify/test", { method: "POST" }).catch(() => null);
    const body = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {};
    setTestResult(null);
    if (res?.ok) toast("Test notification sent. Check your phone.");
    else toastError(body.error ?? "Couldn't reach the Sapphire server.");
  }

  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setFailed(true));
  }, []);

  return (
    <section className="card">
      <h3>System status</h3>
      {failed && <p className="bad">Can't reach the Sapphire server.</p>}
      {!status && !failed && <Loading label="Checking…" size="sm" />}
      {status && (
        <ul className="statusList">
          <li>
            <span className="dot good" />
            <span>Server, version {status.server.version}</span>
          </li>
          <li>
            <span className={`dot ${status.engine.reachable ? "good" : "bad"}`} />
            <span>
              {status.engine.reachable
                ? `Source engine${status.engine.version ? `, version ${status.engine.version}` : ""}`
                : `Source engine unreachable${status.engine.error ? `: ${status.engine.error}` : ""}`}
            </span>
          </li>
          {status.alerts && (
            <li>
              <span className={`dot ${status.alerts.enabled ? "good" : "bad"}`} />
              <span>
                {status.alerts.enabled
                  ? `New-chapter alerts on, checking every ${status.alerts.everyHours} hours`
                  : `New-chapter alerts off (NTFY_URL isn't set)${status.alerts.everyHours > 0 ? `; still checking every ${status.alerts.everyHours} hours` : ""}`}
                {status.alerts.enabled && (
                  <>
                    {" "}
                    <button type="button" className="linkish" onClick={sendTest}>
                      Send test alert
                    </button>
                  </>
                )}
                {testResult && <span className="muted"> {testResult}</span>}
              </span>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

export function App() {
  const [adult, setAdult] = useState<AdultState>({ pinSet: false, unlocked: false });
  useEffect(() => {
    // On a phone or tablet, closing the app and opening it again starts locked. A reload inside the
    // same session (an update, a refresh) keeps the unlock, because the session marker survives it.
    let fresh = false;
    try {
      if (window.matchMedia("(pointer: coarse)").matches && !sessionStorage.getItem("sapphire.session")) fresh = true;
      sessionStorage.setItem("sapphire.session", "1");
    } catch {
      // No session storage: never lock on every load.
    }
    // With no NAS, the lock still knows whether a PIN and Face ID exist (from the last time it could ask).
    (fresh ? lockAdult().catch(() => undefined) : Promise.resolve()).then(() =>
      adultState().then(
        (a) => {
          rememberState(a);
          setAdult(a);
        },
        () => setAdult(knownState()),
      ),
    );
  }, []);
  const route = useRoute();
  const offline = useOffline();
  const updates = useUpdatesCount(adult.unlocked, offline);
  // Chapters saved on this device before offline mode don't say whether they're 18+; fill that in once.
  useEffect(() => {
    if (!offline) void fillAdultFlags().catch(() => undefined);
    // Back online: the NAS's own lock decides again (an offline unlock only covered this phone).
    if (!offline) adultState().then((a) => {
      rememberState(a);
      setAdult((cur) => (cur.offline || cur.pinSet !== a.pinSet || cur.passkey !== a.passkey ? a : cur));
    }, () => {});
  }, [offline]);

  // Locking or unlocking changes what searches return, so remembered results are dropped.
  function onAdult(next: AdultState) {
    if (!next.offline) rememberState(next);
    clearPagedCache();
    resetHiddenCache();
    setAdult(next);
    if (!next.unlocked && route.name === "page" && route.page === "discover-18") navigate(pageHref("home"));
  }

  // 18+ page without the lock open: back to home.
  const page: PageName | null = route.name === "page" ? (route.page === "discover-18" && !adult.unlocked ? "home" : route.page) : null;

  useEffect(() => {
    document.title = route.name === "page" ? (page === "home" ? "Sapphire" : `${TITLES[page!]} · Sapphire`) : "Sapphire";
    // Series pages start at the top; remembered result lists restore their own position.
    if (route.name === "series" || route.name === "collection") window.scrollTo(0, 0);
  }, [route.name, page, route.name === "series" ? route.mangaId : route.name === "collection" ? route.id : 0]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [adultOpen, setAdultOpen] = useState(false);
  // Any navigation closes the menu.
  useEffect(() => {
    setMenuOpen(false);
    setAdultOpen(false);
  }, [window.location.hash]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const reading = route.name === "read";
  const nav = (
    <>
      <SideNav
        current={reading ? null : page}
        adult={adult}
        onAdult={() => { setMenuOpen(false); setAdultOpen(true); }}
        open={menuOpen}
        updates={updates}
        onClose={() => setMenuOpen(false)}
      />
      {adultOpen && <AdultDialog state={adult} onChange={onAdult} onClose={() => setAdultOpen(false)} />}
    </>
  );

  if (route.name === "read") {
    return (
      <div className="reading">
        <div className="readerMenu">{nav}</div>
        <ErrorBoundary resetKey={window.location.hash}>
          <Reader key={route.mangaId} mangaId={route.mangaId} chapterId={route.chapterId} startPage={route.page} onMenu={() => setMenuOpen(true)} />
        </ErrorBoundary>
        <Toaster />
      </div>
    );
  }

  const wide = route.name !== "page" ? true : WIDE.includes(page!);
  const scopeTag = String(adult.unlocked);

  return (
    <div className="shell">
      <Toaster />
      <TopBar title={route.name !== "page" ? "Sapphire" : page === "home" ? "Sapphire" : TITLES[page!]} onMenu={() => setMenuOpen(true)} />
      {nav}
      {!offline && <StartupProblem />}
      {offline && (
        <div className="offlineBar" role="status">
          Offline: the NAS can't be reached. Showing what's saved on this device.
        </div>
      )}
      <main className={`content ${wide && (!offline || route.name === "series") ? "" : "narrow"} ${route.name === "series" ? "withBackdrop" : ""}`}>
        <ErrorBoundary resetKey={window.location.hash}>
        {route.name === "series" ? (
          // Offline too: the same series page, from the copy saved with its chapters (on-device chapters only).
          <SeriesPage mangaId={route.mangaId} adultUnlocked={adult.unlocked} />
        ) : route.name === "collection" && !offline ? (
          <CollectionPage key={`${route.id}-${scopeTag}`} id={route.id} editing={route.edit} />
        ) : route.name === "collection" || (offline && page !== "downloads") ? (
          <>
            <h2>On this device</h2>
            <OfflineHome adult={adult.unlocked} />
          </>
        ) : (
          <>
            {page !== "home" && <h2>{TITLES[page!]}</h2>}
            {page === "home" && <Home key={scopeTag} />}
            {page === "search" && <Search params={route.params} scopeTag={scopeTag} />}
            {page === "discover" && <Discover params={route.params} scopeTag={scopeTag} />}
            {page === "discover-18" && <Discover adult params={route.params} scopeTag={scopeTag} />}
            {page === "library" && <Library key={scopeTag} params={route.params} />}
            {page === "downloads" && <Downloads key={scopeTag} adultOn={adult.unlocked} />}
            {page === "updates" && <Updates key={scopeTag} />}
            {page === "history" && <History key={scopeTag} />}
            {page === "liked" && <Liked key={scopeTag} adultOn={adult.unlocked} />}
            {page === "sources" && <Sources key={scopeTag} adultOn={adult.unlocked} />}
            {page === "merges" && <Merges key={scopeTag} />}
            {page === "status" && (
              <>
                <StatusCard />
                <UpdateCard />
                <EngineUpdateCard />
                <AppearanceCard />
                <AutomationCard />
                <FavoriteTagsCard adult={false} />
                {adult.unlocked && <FavoriteTagsCard adult />}
                <HiddenTagsCard />
                <TrackerSettings />
                <BackupCard key={`backups-${scopeTag}`} />
              </>
            )}
          </>
        )}
        </ErrorBoundary>
      </main>
      <TabBar current={route.name === "page" ? page : null} updates={updates} />
    </div>
  );
}
