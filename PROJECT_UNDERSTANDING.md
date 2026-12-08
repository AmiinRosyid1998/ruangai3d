# Pemahaman Proyek: Ruang · Hermes 3D Virtual Office

> Catatan hasil mempelajari repo ini (versi paket `0.2.0`, API version `12`). Sumber utama: `README.md`, `package.json`, `server/`, `src/`, `bin/ruang.js`, workflow CI.

## 1. Ringkasan

**Ruang** ("ruang" = room/space) adalah **dashboard web lokal yang read-only** untuk memantau "kru" AI agent di satu mesin, yaitu:

- **Hermes Agent** (CLI `hermes` dari Nous Research). Setiap *profile* Hermes dianggap satu agent.
- **OpenCode** (opsional, kalau terpasang).

Fitur khasnya adalah **kantor virtual 3D**: setiap agent tampil sebagai karakter yang duduk di meja saat bekerja, masuk ruang rapat saat membalas chat, dan jalan-jalan (lounge, ruang game, pantry, gerobak bakso, kopi keliling) saat idle. Selain itu ada halaman "mission control" biasa: Task Board (Kanban), Kalender cron, Activity, Memory, Folders, Logs, Token Usage, dan Settings.

Prinsip intinya:
- Semua data dibaca lewat **perintah `hermes` yang tetap (allowlist)**. Input dari browser tidak pernah masuk ke shell.
- **Tidak pernah mengubah apa pun di Hermes.** Satu-satunya yang ditulis adalah file config milik Ruang sendiri (access code dan profile lock).
- Server hanya listen di **`127.0.0.1`** (default port `3001`). Akses jarak jauh lewat SSH tunnel atau Tailscale.

Repo ini adalah fork/salinan (`origin` = `AmiinRosyid1998/ruangai3d`) dari proyek upstream `yugienugraha/ruang`. Lisensi MIT. Sebagian besar commit dibuat dengan Claude.

## 2. Tech stack

| Lapisan | Teknologi |
|---|---|
| Bahasa | TypeScript (ESM, `"type": "module"`) |
| Backend | Node.js ≥ 20, **Express 5** (satu-satunya dependency runtime) |
| Frontend | **React 19** + **Vite 7**, tanpa router library (routing pakai URL hash) |
| 3D | **three.js** lewat **@react-three/fiber**, dimuat lazy (chunk terpisah). Tekstur semuanya prosedural, tanpa file gambar atau model. |
| Test | **Vitest** + jsdom |
| Lint | ESLint 9 + typescript-eslint + plugin react-hooks |
| Dev | `concurrently` (API + Vite), `tsx watch` untuk server |
| Distribusi | Paket npm `ruang` (bin `ruang`), installer `install.sh`, GitHub Release `ruang.tgz` |

## 3. Struktur direktori

```
bin/ruang.js            CLI entry: `ruang [--port]`, `ruang access-code ...`, `ruang profile-lock ...`
install.sh              Installer curl|bash (unduh Node sendiri bila perlu, opsi --service systemd, --uninstall)
index.html              Shell HTML untuk Vite
server/                 Backend Express
  index.ts              Bootstrap app, daftar route /api, serve dist/ (UI hasil build)
  mission-control.ts    Inti: menjalankan perintah hermes, parser output, cache, susun snapshot Office/Dashboard
  folders.ts            Lapisan keamanan baca folder per agent (path confinement, file sensitif, redaksi)
  memory.ts             Baca SOUL.md, MEMORY.md, USER.md, context files, dan limit memory dari config.yaml
  access.ts             Access code opsional (scrypt hash, cookie sesi, throttle brute-force)
  profile-lock.ts       PIN 6 digit untuk mengunci agent tertentu (HTTP 423 kalau terkunci)
  privacy.ts            Fungsi redact*() untuk menyembunyikan data agent yang terkunci
  api-version.ts        API_VERSION untuk mendeteksi server lebih lama dari UI ("Restart needed")
  *.test.ts             Test parser, akses, folder, memory, profile lock
src/                    Frontend React
  main.tsx, App.tsx     Entry dan layout (drawer navigasi, tema, refresh)
  routes.ts             Daftar halaman dan mapping hash (#/task-board, dll.)
  polling.ts, request-state.ts   Polling otomatis, data "stale", refresh manual
  office-state.ts       Logika state stasiun agent di sisi UI
  office3d-layout.ts    Tata letak kantor 3D (meja, ruang rapat, rute jalan, lantai 1/2)
  scene3d/              environment.tsx (gedung, ruangan), props.tsx (furnitur, gerobak, dll.), textures.ts
  pages/                Office, Office3D, Agents, Usage/TokenUsage, Stats, TaskBoard, Calendar,
                        Activity, Memory, Folders, Logs, Settings, ProfileLockSettings
  LockScreen.tsx, ProfileLock.tsx, access.ts, profile-lock.ts   UI untuk access code dan PIN
  cron-calendar.ts      Hitung jadwal run dari ekspresi cron 5 field dan "every ..."
  types.ts, format.ts, ui.tsx, preferences.ts, agents.ts, usage.ts
docs/screenshots/       Gambar README
.github/workflows/      ci.yml (lint, test, build, uji npm pack) dan release.yml (rilis saat tag)
```

## 4. Arsitektur dan alur data

```
Browser (React SPA, polling)
   │  GET /api/...  (cookie sesi + cookie unlock PIN)
   ▼
Express (127.0.0.1:3001)
   ├─ installAccess()      → 401 untuk semua /api kecuali /api/health dan unlock, bila access code aktif
   ├─ installProfileLock() → privacyOf(request): agent mana yang disembunyikan
   ├─ getX() di mission-control.ts → cache 10 dtk (insights 60 dtk, logs 5 dtk, activity 15 dtk)
   │       └─ execFile('hermes', [...args tetap]), timeout 8 dtk, NO_COLOR=1, COLUMNS lebar
   │          paralel maksimal 4 profile sekaligus
   ├─ parse*() → data dinormalisasi (bukan output mentah)
   └─ redact*() (privacy.ts) → buang data agent yang terkunci, per request
```

Poin penting:
- Request yang datang bersamaan berbagi satu proses baca yang sedang berjalan (*in-flight dedup*).
- `?fresh=1` (tombol Refresh) melewati cache untuk data yang lebih tua dari 2 detik.
- Sumber yang gagal ditandai **`Not Available`**, field yang tidak dikenali ditandai **`Unknown`**. Data tidak pernah dikarang.
- Log adalah satu-satunya output yang dikirim hampir mentah, tapi melewati dua kali redaksi secret dan path home disingkat jadi `~`.
- Perintah yang dijalankan tercatat di **Command audit** (`/api/command-log`).

### Endpoint API

| Endpoint | Isi |
|---|---|
| `GET /api/health` | `{ ok, apiVersion, startedAt }`, selalu terbuka |
| `/api/runtime` | profile, gateway, versi OpenCode |
| `/api/dashboard`, `/api/office` | snapshot gabungan untuk HUD dan kantor |
| `/api/tasks`, `/api/tasks/:id?board=` | Kanban semua board dan detail task |
| `/api/calendar` | cron job semua profile |
| `/api/activity`, `/api/channels` | 20 sesi terakhir, platform messaging |
| `/api/knowledge` | skill yang aktif |
| `/api/usage?days=1\|7\|30` | token usage (agregasi `hermes insights` per profile) |
| `/api/logs`, `/api/command-log` | tail log dan audit perintah |
| `/api/memory` | memory per agent |
| `/api/folders`, `/api/folders/:profile/list\|file?path=` | browsing folder read-only |
| (route access code dan profile lock) | dipasang oleh `installAccess` dan `installProfileLock` |

## 5. Model state agent di Office

State: `Idle`, `Working`, `Reviewing`, `Collaborating`, `Unknown` (`Offline` dicadangkan, tidak dipakai). Urutan prioritas:

1. Overlay state eksplisit internal yang masih segar.
2. **Live activity** dari `hermes -p <profile> logs agent --since 3m` dan sesi terbaru:
   - baris gateway + loop agent, atau sesi aktif dalam 3 menit → `Collaborating` (ruang rapat, "Replying to a chat")
   - `cron.*`, `tools.*`, `agent`/`run_agent` → `Working` (di meja)
3. Task Kanban yang di-assign ke agent: `running` → `Working`, `review` → `Reviewing`.
4. Sesi aktif yang teratribusi → `Collaborating`.
5. Selain itu **Managed Idle** (ke lounge), tapi hanya kalau semua sumber segar dan tersedia. Kalau tidak, hasilnya `Unknown`.

Gateway yang berhenti **tidak** membuat agent offline. Animasi agent yang idle berkeliling (ganti tujuan tiap 32 detik, tombol 💤 Tidur) hanya dekorasi berbasis jam, bukan data.

## 6. Keamanan dan privasi

- **Allowlist perintah**: hanya perintah `hermes ...` tertentu (lihat README bagian *Data and safety*). Nama profile, slug board, dan ID task divalidasi dengan regex (`PROFILE_NAME`, `BOARD_SLUG`, `TASK_ID`).
- **Folders**: path di-resolve (termasuk symlink) dan harus tetap di dalam folder agent. `.git`, venv, cache, dan instalasi `hermes-agent` disembunyikan. File kredensial dan database (`.env*`, `auth.json`, key, `*.db`, nama berisi token/secret/password) hanya ditampilkan namanya, isinya tidak dibaca. Preview dibatasi 256 KB dan ikut diredaksi. Folder `profiles/` tidak bisa dibaca lewat agent `default`.
- **Access code** (opsional): disimpan sebagai scrypt hash di `~/.config/ruang/access.json` (mode 0600). Cookie `HttpOnly` dan `SameSite=Strict`. Perubahan wajib membawa header same-page. Sesi 12 jam, atau 7 hari kalau "remember". Ada backoff setelah 5 kali salah. Pemulihan lewat `ruang access-code off|new|status`.
- **Profile lock** (opsional): PIN 6 digit. Data agent yang dikunci disembunyikan di server per request (HTTP 423, "🔒 Private task/job"). Unlock berlaku 15 menit per agent per browser. File lock yang rusak membuat semua agent tetap terkunci (fail-closed).

## 7. Menjalankan dan mengembangkan

```bash
npm install
npm run dev     # API di 127.0.0.1:3001 + Vite di http://localhost:5173 (proxy /api)
npm run build   # tsc -b + vite build → dist/, server → build/server/
npm start       # node bin/ruang.js, satu proses yang serve UI + API
npm run lint
npm test
```

- Env: `RUANG_PORT` (atau `--port`), `RUANG_CONFIG_DIR`/`XDG_CONFIG_HOME`, `RUANG_HERMES_ROOT`/`HERMES_HOME`, `RUANG_OPENCODE_DIR`. Nama lama `MISSION_CONTROL_*` masih didukung.
- Butuh `hermes` di PATH. Tanpa itu, semua sumber tampil `Not Available`.
- **Catatan untuk mesin ini (Windows)**: README menyebut dukungan macOS, Linux, dan **Windows lewat WSL2**. Server membaca `~/.hermes` dan memanggil `hermes`, jadi sebaiknya dijalankan di dalam WSL tempat Hermes terpasang. Lint, test, dan build tetap bisa jalan di Windows biasa.
- Setelah `git pull`, jalankan `npm install && npm run build` lalu restart. UI akan menampilkan banner *Restart needed* kalau `API_VERSION` server lebih lama.

## 8. CI dan rilis

- `ci.yml`: di setiap push ke `main` dan setiap PR, jalankan `npm ci`, lint, test, build, `npm pack`, install global, `ruang --version`, dan `bash -n install.sh`.
- `release.yml`: saat tag versi di-push (`npm version x.y.z && git push --follow-tags`), lint, test, dan build, lalu lampirkan `ruang.tgz` ke GitHub Release. Publish ke npm hanya kalau secret `NPM_TOKEN` ada.

## 9. Konvensi yang terlihat di kode

- Semua fungsi `collect*` menerima parameter `run` yang bisa di-inject, jadi parser dan collector bisa dites tanpa Hermes sungguhan (lihat `server/hermes-formats.test.ts`, `mission-control.test.ts`).
- Pola `Source<T>`: data selalu dibungkus status ketersediaan dan waktu fetch.
- Fitur baru yang menyentuh data per agent perlu fungsi `redact*` di `privacy.ts` supaya profile lock tetap berlaku.
- Fitur yang mengubah bentuk API perlu menaikkan `API_VERSION` (di `server/api-version.ts` dan `src/api-version.ts`).
- Prinsip produk: read-only, tidak mengarang state, label jujur (`Not Available`/`Unknown`), dan nuansa Indonesia di kantor 3D (galon, bakso, kopi keliling, karambol, Merah Putih, "Lantai 1/2", "Geser", "Tidur").
