# OpenScan2EBook

[中文](README.md) | **English**

Turn a paper book into a tidy, readable PDF with nothing but a browser — a phone to shoot the pages, a desktop to clean them up. Self-hosted on your LAN, so the pages never leave your own machines.

## What it is for

- Phone scanning apps want an account and a subscription, and they upload your book to someone else's server first.
- Generic scanner sites are a one-shot workspace in a browser tab: refresh and it is gone, and processing hundreds of pages on one device is painful.
- What was missing is a workflow where **the book lives on the server and any device can pick it up**: the phone shoots (fast), the desktop cleans up (big screen, precise corner dragging), and the PDF is exported on the desktop.

## Who does what

| Device | Job |
| --- | --- |
| Phone / tablet | Create a book → shoot inside the frame → auto upload → keep shooting → Done |
| Desktop | Open the book → confirm page by page → export PDF |

The same book can be shot on the phone and edited on the desktop, or the other way round. It is not two systems: one URL, one copy of the data.

| Capture (phone) | Edit (desktop) |
| --- | --- |
| ![Capture](docs/screenshots/capture.png) | ![Editor](docs/screenshots/editor.png) |

## Design notes

**Two phases that do not block each other**

- Capture: LAN only. The capture page loads nothing from the internet, so you can keep shooting even when the uplink is down.
- Edit: all local compute (WebAssembly). Edge detection, rectification, filters and PDF building run in the browser — no internet, no third-party requests.

**Frame first, then shoot**: drag the corners to resize the frame, drag inside it to move it, and the shutter keeps only what is inside the frame — what gets uploaded *is* the page, not a photo with a desk around it. For a two-page spread, pick "Spread" and one shutter press is split into two pages.

**AI edge detection, with manual fallback**: DocAligner (LCNet100, Apache-2.0) runs in the browser as ONNX, fully offline. On the capture page, tap "AI frame" to snap the frame onto the page in view. On the edit page, "AI edges" tries the original image, then the shadow-removed image, then classic edge detection, using whichever succeeds first; the hint under the buttons shows which attempt is running. **A page that has never been adjusted is detected automatically the first time you open it**, so you do not press it on every page. It never polls in the background, so it will not fight your manual frame.

**Your adjustments are remembered**: corners, filter, brightness and rotation are stored on the server, so reopening a page shows exactly what you left.

**Consistent page size**: the aspect is locked by the book format plus the capture frame ratio, and the export lays out pages on a canvas of that aspect, so the whole book comes out uniform.

**Two images per page**: raw and processed. A processed page can always be rebuilt from its raw image, so nothing is lost by experimenting.

## Features

- Book list, create a book (title defaults to the current time, pick a format and default filter), rename, delete
- Adjustable capture frame on the phone: drag corners to resize, drag inside to move, size remembered locally; aspect presets (3:4 / A4 / 2:3 / 1:1)
- Single-page and two-page-spread shooting: a spread is split into left/right pages in one press
- The shutter crops to the frame at native pixel resolution, so nothing is softened
- "AI frame": one tap snaps the frame onto the page in view (local ONNX inference, offline, no background polling)
- Shutter uploads immediately, shots queue up, failed uploads can be retried, a filmstrip shows what has been shot
- Keeps the screen awake; the camera recovers after switching apps
- Import photos from the album on the desktop, or use its webcam
- Edit page: AI edges (original → shadow removed → classic edges, with a hint showing the attempt and result), corner dragging, rotation, filter (original / enhance / B&W), shadow-removal strength, live preview with estimated output size
- Tap the preview to see it full screen, tap again (or Esc / Enter / Space) to close
- Adjustments (corners / filter / brightness / rotation) are saved to the server automatically
- "Retake": re-shoot a blurred page straight from the edit page; the new shot replaces the raw image and drops you back on the page
- Split a two-page spread into two pages in one click
- Page grid: status badges, drag to reorder, delete a single page
- Export PDF: uniform A4 or original size per page, three quality levels, streamed page by page, with progress and cancel
- Optional invisible text layer: local PaddleOCR (PP-OCRv5 mobile) recognizes each page and the PDF gets an invisible text layer — Ctrl+F searches it, text can be selected and copied, layout unchanged (about 8–10 s per 1600×2200 page)
- Recognize a whole book: "Recognize all" on the book page runs page by page in the background, saves each page, can be stopped and resumed, and recognized pages get a "T" badge
- In-book search: search a keyword → hits per page with snippets → tap a hit to see that page enlarged with the hit highlighted
- Export reuses recognized text: a book that has already been recognized exports with a text layer almost instantly
- LAN access code (cookie for 30 days), so a neighbour on the same Wi-Fi still cannot open your books
- Bilingual UI (Chinese / English): switch it in Settings, or open the app with `?lang=en` (`?lang=zh` for Chinese); the choice is remembered on the device, and server-side error messages follow it too

## Quick start

Requires Python 3.9+, no third-party packages.

```bash
python server/bookserver.py              # https://0.0.0.0:8443
python server/bookserver.py --plain      # http://0.0.0.0:8765, local debugging only
python server/bookserver.py --port 9443
```

On Windows, double-click `启动OpenScan2EBook.bat`. The console window prints the URL and the access code (generated once and stored in `books/.access`).

A phone has to trust the self-signed certificate once (browsers only allow the camera over HTTPS). Use "download the certificate" at the bottom of the login page; details in [docs/部署说明.md](docs/部署说明.md) (Chinese).

## Layout

```
app/      front-end site (native ES modules, no build step)
  vendor/docscan/  Rust → WebAssembly image core (detect / rectify / filter / PDF)
  vendor/edge/     DocAligner LCNet100 ONNX model (AI edges, Apache-2.0)
  vendor/ocr/      PaddleOCR PP-OCRv5 mobile detection + recognition (text layer, Apache-2.0)
  vendor/ort/      onnxruntime-web wasm runtime (MIT)
  src/             capture, edit, OCR, export, API
server/   backend (Python standard library, zero dependencies)
books/    book data (gitignored)
docs/     requirements and deployment notes (Chinese)
tools/    certificate scripts
_test/    end-to-end smoke scripts (need Chrome)
```

The repo ships ~37 MB of models and runtimes (edges 4.8 MB + OCR 21.5 MB + wasm runtime), so a clone works offline with no extra downloads. Third-party sources and licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Docs

- [Requirements](docs/需求说明.md) (Chinese)
- [Deployment](docs/部署说明.md) (Chinese)

## Data boundary

- Book images are written only to the local `books/` directory, never uploaded anywhere.
- The front end references no CDN, analytics or web fonts.
- API keys, certificate private keys and book data are gitignored.

## Roadmap

Done in 2.0: OCR text layer (searchable PDF), in-book search, resumable background recognition. Next: export to TXT/Markdown, finger removal, dewarping curved pages, smarter spread splitting on the gutter, multi-device concurrency hints, EPUB.

## License

MIT