# Local PDF.js runtime

Pinned `pdfjs-dist` **6.5.438**, from the Mozilla PDF.js npm package. Downloaded with `npm pack pdfjs-dist@6.5.438 --ignore-scripts`; the tarball SHA-512 was checked against the published integrity value before installation. `manifest.json` records the source URL, integrity and SHA-256 of each bundled file. All Apache/third-party license files are preserved.

Only the legacy minified main module and worker, CMaps, standard fonts, ICC profiles and WASM assets are needed. Runtime fetches use `/assets/pdfjs/` on the local tool server; no CDN or remote document URL is configured. The server allows only filenames in the manifest. The sandbox/viewer scripts are not included; PDF scripts and links are not executed. Canvas rendering stays on the page with PDF parsing in a worker.

Official references:
- https://mozilla.github.io/pdf.js/examples/
- https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html
- https://github.com/mozilla/pdf.js

When updating, replace the main module and worker together, regenerate the asset manifest, then run PDF browser/ZIP/output checks and server asset-route tests. Keep the version pinned and preserve licenses.
