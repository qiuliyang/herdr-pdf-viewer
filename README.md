# herdr-pdf-viewer

A native GPUI PDF viewer mod for **[Herdr Desktop (`herdr-app`)](https://herdr.dev/)**, supporting continuous multi-page scrolling, zoom with bidirectional scrollbars, LaTeX auto-reload, terminal `Ctrl+click` links, Files sidebar integration, and seamless remote-host (`herdr-core`) PDF viewing across Windows, macOS, and Linux.

## Features

- **Continuous multi-page scrolling** with live page indicator (`current / total`) and viewport-prioritized lazy rendering
- **Zoom & bidirectional scrolling** (`Fit W` / `Fit P` / `50%`–`300%`, `Ctrl + wheel`, draggable vertical & horizontal scrollbars)
- **Local & remote host support**: renders via Poppler (`pdfinfo` + `pdftoppm`) locally or on any connected remote `herdr-core` machine (both Linux/macOS `sh` and remote Windows PowerShell, with automatic JPEG fallback for very large pages > 5.5 MB)
- **Auto-reload on file change**: watches local PDFs via `watchFolder` (ideal for LaTeX workflows) with flicker-free page updates
- **Multiple ways to open**:
  - `Ctrl+click` (or `Cmd+click`) any `.pdf` path in a Herdr terminal
  - Click any `.pdf` in the cloned `files-pdf` sidebar
  - Command palette (`Ctrl+P`): **PDF Viewer: Open PDF in split** / **Open PDF in new tab**
  - Drag & drop a `.pdf` file onto the pane
  - Click the title filename (or press `l`) to paste any local or remote absolute path directly

## Requirements

- [Herdr Desktop (`herdr-app`)](https://herdr.dev/)
- Poppler CLI tools (`pdfinfo` and `pdftoppm`) on `PATH`:
  - **Windows**: included with TeX Live, MiKTeX, or `winget install oschwartz10612.Poppler`
  - **macOS**: `brew install poppler`
  - **Linux**: `sudo apt install poppler-utils` (or distro equivalent)

## Quick Install

### Windows (PowerShell)

```powershell
git clone git@github.com:qiuliyang/herdr-pdf-viewer.git
cd herdr-pdf-viewer
.\install.ps1
```

### macOS / Linux

```bash
git clone git@github.com:qiuliyang/herdr-pdf-viewer.git
cd herdr-pdf-viewer
./install.sh
```

The installer:
1. Copies `mods/pdf-viewer` into `~/.config/herdr-app/mods/pdf-viewer`
2. Clones the shipped `files` mod to `files-pdf` (without modifying read-only shipped files) so clicking `.pdf` files in the Files sidebar opens them in a split pane
3. Clones the shipped `main` layout to `main-pdf` (`Herdr (PDF)`), registers `link_handlers: ["pdf-viewer"]`, and switches to it
4. Runs `herdr-app check` to verify everything loads cleanly

You can switch back to the default `Herdr` layout anytime via `Ctrl+Shift+L` or **Settings → Look**.

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `←` / `→`, `k` / `j`, `PageUp` / `PageDown`, `Space` | Jump to previous / next page |
| `Home` / `g`, `End` / `G` | Jump to first / last page |
| `+` / `=` / `-` or `Ctrl + Wheel` | Zoom in / out |
| `0` or click `Fit W` / `Fit P` | Toggle fit-to-width / fit-to-page |
| `r` | Reload PDF |
| `o` | Open local PDF picker |
| `l` (or click filename) | Edit / paste local or remote PDF path |

## License

MIT
