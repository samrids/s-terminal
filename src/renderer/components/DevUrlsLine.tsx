import { useDevUrls } from '../store/dev-urls-store';

interface Props {
  tabId: string;
}

/** Under a terminal in the sidebar while its command serves something: links to open it. */
export function DevUrlsLine({ tabId }: Props) {
  const urls = useDevUrls((s) => s.byTab[tabId]);
  if (!urls || urls.length === 0) {
    return null;
  }
  return (
    <div className="side-tab-urls">
      {urls.map((url) => (
        <button
          key={url}
          className="side-tab-url"
          title={`Open ${url} in the browser`}
          onClick={(e) => {
            e.stopPropagation();
            // Main's new-window handler opens it in the default browser (like terminal links).
            window.open(url, '_blank');
          }}
        >
          {url.replace(/^http:\/\//, '')}
        </button>
      ))}
    </div>
  );
}
