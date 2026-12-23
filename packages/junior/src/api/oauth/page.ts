import { escapeHtml, renderHtmlPage } from "@/html-page";

export function renderOAuthPage(page: {
  bodyHtml?: string;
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
      "referrer-policy": "same-origin",
    },
    status: page.status,
    title: page.title,
  });
}
