/**
 * The app's line icons: one stroke, drawn in the text's colour so they follow the theme and the active tab.
 * Always decoration; the button or link around them carries the name.
 */
import type { ReactNode } from "react";

const icon = (shapes: ReactNode) =>
  function Icon() {
    return (
      <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {shapes}
      </svg>
    );
  };

export const HomeIcon = icon(<path d="M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5" />);
export const SearchIcon = icon(<><circle cx="11" cy="11" r="7" /><path d="M16.5 16.5L21 21" /></>);
export const LibraryIcon = icon(<path d="M4 4v16M9 4v16M13 5l3-1 5 15-3 1z" />);
export const DiscoverIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></>);
export const AdultIcon = icon(<><circle cx="12" cy="12" r="9.5" /><path d="M7 10l2-1.5V16" /><circle cx="14.5" cy="10.2" r="1.7" /><circle cx="14.5" cy="14" r="2" /></>);
export const DownloadIcon = icon(<path d="M12 3v12M7 10l5 5 5-5M4 20h16" />);
export const BellIcon = icon(<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />);
export const HistoryIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>);
export const LinkIcon = icon(<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.6-5.6l-1.4 1.4M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.6 5.6l1.4-1.4" />);
export const SourcesIcon = icon(<path d="M9 5a2 2 0 0 1 4 0h5v5a2 2 0 0 1 0 4v5h-5a2 2 0 0 0-4 0H4v-5a2 2 0 0 0 0-4V5z" />);
export const SettingsIcon = icon(<><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="7" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" /></>);
export const UpdateIcon = icon(<path d="M12 20V6M6 12l6-6 6 6M5 3h14" />);
export const ThemeAutoIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" /></>);
export const MoonIcon = icon(<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />);
export const SunIcon = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" /></>);
export const TrashIcon = icon(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />);
export const PhoneIcon = icon(<><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M11 18h2" /></>);
export const LockIcon = icon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const UnlockIcon = icon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.8-1.3" /></>);
