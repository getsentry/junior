import { escapeHtml, renderHtmlPage } from "@/api/html";

/** Return true for an `https:` or `http:` URL. */
export function isWebUrl(url: URL): boolean {
  return url.protocol === "https:" || url.protocol === "http:";
}

/**
 * Return the extra CSP `form-action` source of a client redirect. A web
 * callback gets a redirect page, so the consent form only posts to Junior. A
 * custom-scheme callback, such as the iOS app's, still gets a 303, so the
 * form must reach its scheme. Its origin is "null", which matches nothing in
 * CSP.
 */
export function formActionSource(redirectUri: string): string | undefined {
  const url = new URL(redirectUri);
  return isWebUrl(url) ? undefined : url.protocol;
}

/**
 * Read the action and form token of a consent form POST.
 */
export async function readConsentForm(
  request: Request,
): Promise<{ action?: string | undefined; csrf?: string | undefined }> {
  try {
    const form = await request.formData();
    const action = form.get("action");
    const csrf = form.get("csrf");
    return {
      action: typeof action === "string" ? action : undefined,
      csrf: typeof csrf === "string" ? csrf : undefined,
    };
  } catch {
    // Invalid form input is handled as a blocked request.
    return {};
  }
}

/**
 * Render one MCP sign-in page. It loads no resources and sends no referrer to
 * other origins.
 */
export function renderMcpPage(page: {
  /** HTML that follows the message. Callers escape every value in it. */
  bodyHtml?: string;
  /**
   * Extra CSP source, such as a URL scheme, that a form on the page may
   * reach. `form-action` also applies to a redirect after the POST.
   */
  formActionSource?: string;
  message: string;
  status: number;
  title: string;
}): Response {
  const formAction = [
    "'self'",
    ...(page.formActionSource ? [page.formActionSource] : []),
  ];
  const message = `    <p>${escapeHtml(page.message)}</p>`;
  return renderHtmlPage({
    bodyHtml: page.bodyHtml ? `${message}\n${page.bodyHtml}` : message,
    headers: {
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action ${formAction.join(" ")}`,
      // Not `no-referrer`: browsers then send `Origin: null` on the consent
      // POST, which fails the same-origin check. The client redirect is
      // cross-origin, so it still gets no referrer.
      "referrer-policy": "same-origin",
    },
    status: page.status,
    title: page.title,
  });
}
