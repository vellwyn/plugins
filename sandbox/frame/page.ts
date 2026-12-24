/** The frame's CSP. `loaderHash` is the base64 SHA-256 of the inlined loader. */
export function frameCsp(loaderHash: string): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${loaderHash}' blob:`,
    "style-src 'unsafe-inline' blob:",
    'img-src data: blob:',
    'font-src data: blob:',
    'media-src blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** Makes loader source safe to put between `<script>` tags. Hash the result, not the input. */
export const inlineScript = (code: string): string => code.replace(/<\/(script)/gi, '<\\/$1');

/** Whatever serves the page reads the CSP back out of this exact `<meta>` form. */
export function renderFramePage(inlinedLoader: string, loaderHash: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${frameCsp(loaderHash)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style>
</head>
<body>
<script>${inlinedLoader}</script>
</body>
</html>
`;
}
