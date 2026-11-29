import { useState } from "react";

/**
 * A "Download CSV" button for a list page. The file is fetched rather than linked: inside the
 * Shopify admin, App Bridge adds the session token to the app's own fetch requests, which a
 * plain link navigation would not carry. The response becomes a file the browser saves.
 */
export function CsvDownload({
  href,
  label = "Download CSV",
}: {
  href: string;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(href);
      if (!response.ok) {
        setError(
          (await response.text()) || "The file could not be made. Try again.",
        );
        return;
      }
      const name =
        /filename="([^"]+)"/.exec(
          response.headers.get("Content-Disposition") ?? "",
        )?.[1] ?? "download.csv";
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError(
        "The file could not be downloaded. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <s-stack gap="small-200">
      <s-button onClick={download} loading={busy}>
        {label}
      </s-button>
      {error ? <s-text tone="critical">{error}</s-text> : null}
    </s-stack>
  );
}
