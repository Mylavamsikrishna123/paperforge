# Installing & Running PaperForge (< 10 Minutes)

You can run PaperForge either inside **Docker Compose** (fastest, zero native LaTeX/Pandoc setup) or natively on **Windows 10/11**.

---

## Option A: Docker Compose (Recommended — Any OS)

1. Install **Docker Desktop** (macOS/Windows) or Docker Engine + Compose plugin (Linux).
2. Clone and boot:

```bash
git clone <repo-url> paperforge
cd paperforge
docker compose up --build
```

3. Open **`http://127.0.0.1:4311`** in your browser.
   - Your documents are stored in `./workspace`.
   - Tectonic package downloads are cached across restarts in the `tectonic_cache` Docker volume.
   - The container binds port `4311` strictly to `127.0.0.1`.

---

## Option B: Native Windows 10 / 11 Setup

### Prerequisites
- **Node.js 22+ or 24+** (`winget install OpenJS.NodeJS.LTS`)
- **Git for Windows** (`winget install Git.Git`)

### Step 1: Install Tectonic & Pandoc

Run the included setup helper from the repo root in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-windows.ps1
```

Or install manually:
- **Tectonic (`0.15+`):** Download `x86_64-pc-windows-msvc.zip` from [tectonic releases](https://github.com/tectonic-typesetting/tectonic/releases) and extract `tectonic.exe` to `%LOCALAPPDATA%\PaperForge\bin\tectonic.exe` (auto-detected by PaperForge even before restarting your terminal).
- **Pandoc (`3.1+`):** Run `winget install JohnMacFarlane.Pandoc` or extract `pandoc.exe` into `%LOCALAPPDATA%\Pandoc\` or `%LOCALAPPDATA%\PaperForge\bin\`.

Verify in a fresh PowerShell terminal:

```powershell
node --version
git --version
tectonic --version
pandoc --version
```

### Step 2: Install Dependencies, Build, and Start

```powershell
npm install
npm run build
npm start
```

Open **`http://127.0.0.1:4311`** (or run `npm run dev` for Vite hot-reload development on `http://127.0.0.1:5173`).

---

## Troubleshooting on Windows

- **First Tectonic compile downloads TeX packages:** An internet connection is needed the *first* time you compile a new document class (e.g. `IEEEtran` or `llncs`). Tectonic caches bundles in `%LOCALAPPDATA%\Tectonic`, making subsequent compiles offline and fast.
- **Behind a corporate proxy:** If Rust/Tectonic fails downloading packages through an HTTP proxy inside a shell, unset `HTTP_PROXY` / `HTTPS_PROXY` or run via Docker Desktop.
- **Port 4311 already in use:** Set `$env:PORT = "4320"` before `npm start`.
