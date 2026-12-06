$ErrorActionPreference = "Stop"

$herdrHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $env:USERPROFILE ".config\herdr-app" }
$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$srcMod = Join-Path $repoRoot "mods\pdf-viewer"
$dstMod = Join-Path $herdrHome "mods\pdf-viewer"

Write-Host "Installing pdf-viewer to $dstMod ..."
New-Item -ItemType Directory -Force -Path $dstMod | Out-Null
Copy-Item -Force (Join-Path $srcMod "mod.json") (Join-Path $dstMod "mod.json")
Copy-Item -Force (Join-Path $srcMod "link.js")  (Join-Path $dstMod "link.js")
Copy-Item -Force (Join-Path $srcMod "main.js")  (Join-Path $dstMod "main.js")

$herdrCmd = Get-Command herdr-app -ErrorAction SilentlyContinue
if ($herdrCmd) {
  if (-not (Test-Path (Join-Path $herdrHome "mods\files-pdf"))) {
    herdr-app do mod.clone '{\"name\":\"files\",\"as\":\"files-pdf\"}' 2>&1 | Out-String | Write-Host
  }
  if (-not (Test-Path (Join-Path $herdrHome "layouts\main-pdf.json"))) {
    herdr-app do layout.clone '{\"name\":\"main\",\"as\":\"main-pdf\"}' 2>&1 | Out-String | Write-Host
  }
  Start-Sleep -Milliseconds 600

  $filesPdfMain = Join-Path $herdrHome "mods\files-pdf\main.js"
  if (Test-Path $filesPdfMain) {
    $txt = [IO.File]::ReadAllText($filesPdfMain, [Text.Encoding]::UTF8)
    if ($txt -notmatch 'pdf-viewer') {
      $txt = $txt.Replace(
        'import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props } from "herdr";',
        'import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, run } from "herdr";'
      )
      $oldShow = "  show(path, cx) {`r`n    this.code?.release(); this.code = null; this.file = path; this.fileError = null;"
      if (-not $txt.Contains($oldShow)) {
        $oldShow = "  show(path, cx) {`n    this.code?.release(); this.code = null; this.file = path; this.fileError = null;"
      }
      $newShow = @'
  show(path, cx) {
    if (path && /\.pdf$/i.test(path) && this.root) {
      const fullPath = this.root.includes("\\")
        ? `${this.root.replace(/[\\/]+$/, "")}\\${path.replace(/\//g, "\\")}`
        : under(this.root, path);
      const f = focused();
      const modProps = { file: fullPath, machine: this.on ?? null, page: 1 };
      if (f?.pane) {
        run("pane.split", { pane: f.pane, direction: "right", mod: "pdf-viewer", props: modProps });
      } else {
        run("tab.new", { mod: "pdf-viewer", props: modProps });
      }
      return;
    }
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
'@
      if ($txt.Contains($oldShow)) {
        $txt = $txt.Replace($oldShow, $newShow)
        [IO.File]::WriteAllText($filesPdfMain, $txt, [Text.UTF8Encoding]::new($false))
        Write-Host "Patched files-pdf/main.js"
      }
    }
  }

  $layoutPath = Join-Path $herdrHome "layouts\main-pdf.json"
  if (Test-Path $layoutPath) {
    $lobj = ([IO.File]::ReadAllText($layoutPath, [Text.Encoding]::UTF8)) | ConvertFrom-Json
    $lobj | Add-Member -NotePropertyName "title" -NotePropertyValue "Herdr (PDF)" -Force
    if (-not $lobj.PSObject.Properties["link_handlers"]) {
      $lobj | Add-Member -NotePropertyName "link_handlers" -NotePropertyValue @("pdf-viewer") -Force
    } elseif ($lobj.link_handlers -notcontains "pdf-viewer") {
      $lobj.link_handlers = @($lobj.link_handlers) + @("pdf-viewer")
    }
    $ljson = ($lobj | ConvertTo-Json -Depth 100).Replace('"mod":  "files"', '"mod":  "files-pdf"').Replace('"mod": "files"', '"mod": "files-pdf"')
    [IO.File]::WriteAllText($layoutPath, $ljson, [Text.UTF8Encoding]::new($false))
    Write-Host "Updated layouts/main-pdf.json"
  }

  herdr-app check $dstMod 2>&1 | Out-String | Write-Host
} else {
  Write-Warning "herdr-app not found on PATH; copied mods/pdf-viewer only."
}

Write-Host "Done!"
